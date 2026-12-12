import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectInfo, SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Board/BoardPanel.send.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// Every request is recorded; `reply` answers it.
const calls: Array<{ path: string; body?: unknown }> = [];
let templates: Array<{ id: string; name: string; description: string; category?: string }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => {
      calls.push({ path: p, ...opts });
      if (p.startsWith('/api/boards?project=')) return { boards: [{ name: 'Plan', mtime: 1, size: 1, hasPng: false }] };
      if (p === '/api/boards/templates') return { templates };
      return {};
    }),
  };
});

// Excalidraw and the board's tools are heavy: stand-ins. The editor stand-in answers the toolbar's flush and PNG export.
vi.mock('./BoardEditor', async () => {
  const { createElement: el, forwardRef, useImperativeHandle } = await import('react');
  return {
    default: forwardRef(function Editor(_p: unknown, ref) {
      useImperativeHandle(ref, () => ({ flush: async () => true, exportPng: async () => 'data:image/png;base64,AAAA' }));
      return el('div', { 'data-testid': 'editor-stub' });
    }),
  };
});
vi.mock('./BoardHistory', () => ({ default: () => null }));
vi.mock('./BoardBrowser', () => ({ default: () => null }));
vi.mock('./FramesPanel', () => ({ default: () => null }));
vi.mock('./Presenter', () => ({ default: () => null }));
vi.mock('./StylePanel', () => ({ default: () => null }));
vi.mock('./InsertImage', () => ({ default: () => null }));
vi.mock('./ClaudeTools', () => ({ default: () => null }));
vi.mock('./ImportPage', () => ({ default: () => null }));

const { default: BoardPanel } = await import('./index');
const { useApp } = await import('../../store/app');

const PROJECT = '/srv/www/test';
const project = { name: 'test', path: PROJECT, root: '/srv/www' } as ProjectInfo;
const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;

const show = () => render(createElement(BoardPanel, { params: { project: PROJECT, name: 'Plan' } }));
const sendButton = () => screen.getByRole('button', { name: 'Send to Claude' }) as HTMLButtonElement;
const inputCalls = () => calls.filter((c) => c.path === '/api/sessions/cw-test-1/input');

/** Opens the Send dialog from the toolbar (the PNG is saved first) and returns it. */
async function openSendDialog() {
  show();
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  return screen.findByRole('dialog', { name: 'Send to Claude' });
}

beforeEach(() => {
  calls.length = 0;
  templates = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [project], sessions: [], activeTmux: null, fileVersions: {}, settings: null, loadProjects: async () => undefined });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('the Design board\'s Send to Claude button', () => {
  it('is disabled and says to start or open a Claude session first when the project has no live session, and is enabled once one exists', async () => {
    show();
    await screen.findByTestId('editor-stub');
    expect(sendButton().disabled).toBe(true);
    expect(sendButton().getAttribute('title')).toBe('Start or open a Claude session in this project first');

    // A session that has ended, or one in another project, does not count. (act flushes the store update, so the check
    // below sees the board after it re-rendered with these sessions, not the render from before.)
    await act(async () => { useApp.setState({ sessions: [{ ...session, status: 'done' }, { ...session, id: 'S2', tmux: 'cw-other-1', cwd: '/srv/www/other' } as SessionView] }); });
    expect(sendButton().disabled).toBe(true);

    useApp.setState({ sessions: [session] });
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(sendButton().getAttribute('title')).toBe('Save a PNG of this board and send Claude a prompt that points at it');
  });
});

// Sessions on other boxes: a box session's folder is a path on the box, even when it reads
// the same as a this server project's. Invented stand-ins only.
describe('Design boards and sessions on other boxes', () => {
  const onBox = { ...session, id: 'B1', tmux: 'cw-lamp2-test-1', project: 'lamp2:test', host: 'lamp2' } as SessionView;
  const other = { name: 'other', path: '/srv/www/other', root: '/srv/www' } as ProjectInfo;

  it("a box session at the same path is never a board's send target", async () => {
    const { liveSessionsFor } = await import('./index');
    expect(liveSessionsFor([onBox, session], PROJECT).map((x) => x.id)).toEqual(['S1']);
    expect(liveSessionsFor([onBox], PROJECT)).toEqual([]);
  });

  it("the default project ignores an active box session; a this server one still picks its project", async () => {
    const { defaultBoardProject } = await import('./index');
    expect(defaultBoardProject([other, project], { ...onBox, cwd: PROJECT })).toBe('/srv/www/other');
    expect(defaultBoardProject([other, project], session)).toBe(PROJECT);
    expect(defaultBoardProject([other, project], undefined)).toBe('/srv/www/other');
  });

  it.skipIf(!reactDevBuild)("opened without a project while a box session is active, it opens the first project, not this server's at that path", async () => {
    useApp.setState({ projects: [other, project], sessions: [onBox], activeTmux: 'cw-lamp2-test-1' });
    render(createElement(BoardPanel, { params: {} }));
    await waitFor(() => expect(calls.some((c) => c.path === `/api/boards?project=${encodeURIComponent('/srv/www/other')}`)).toBe(true));
    expect(calls.some((c) => c.path === `/api/boards?project=${encodeURIComponent(PROJECT)}`)).toBe(false);
  });

  it.skipIf(!reactDevBuild)('Send to Claude stays disabled when the only live session at that path is on a box', async () => {
    useApp.setState({ sessions: [onBox], activeTmux: 'cw-lamp2-test-1' });
    show();
    await screen.findByTestId('editor-stub');
    expect(sendButton().disabled).toBe(true);
  });
});

describe.skipIf(!reactDevBuild)('the Send to Claude dialog', () => {
  beforeEach(() => { useApp.setState({ sessions: [session], activeTmux: 'cw-test-1' }); });

  it('saves the board PNG first, then opens with "Send now (press Enter)" ticked; Send types the prompt and presses Enter (submit true)', async () => {
    const dialog = await openSendDialog();
    expect(calls.some((c) => c.path === '/api/boards/png' && (c.body as { name: string }).name === 'Plan')).toBe(true);
    const tick = within(dialog).getByRole('checkbox', { name: 'Send now (press Enter)' });
    expect((tick as HTMLInputElement).checked).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Message'), { target: { value: 'turn it into a page' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(inputCalls()).toHaveLength(1));
    expect((inputCalls()[0].body as { submit: boolean }).submit).toBe(true);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Send to Claude' })).toBeNull());
  });

  it('with "Send now" unticked the button reads Insert and only types the prompt (submit false)', async () => {
    const dialog = await openSendDialog();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Send now (press Enter)' }));
    expect(within(dialog).queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Insert' }));
    await waitFor(() => expect(inputCalls()).toHaveLength(1));
    expect((inputCalls()[0].body as { submit: boolean }).submit).toBe(false);
  });

  it('sends the full prompt: look at the board PNG and the matching .excalidraw file, then the owner\'s message', async () => {
    const dialog = await openSendDialog();
    expect(within(dialog).getByText('Look at docs/design/Plan.png and the matching docs/design/Plan.excalidraw file and', { exact: false })).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Message'), { target: { value: '  turn it into a working page.  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(inputCalls()).toHaveLength(1));
    expect((inputCalls()[0].body as { text: string }).text)
      .toBe('Look at docs/design/Plan.png and the matching docs/design/Plan.excalidraw file and turn it into a working page.');
  });
});

describe.skipIf(!reactDevBuild)('the New board dialog', () => {
  it('shows one template button for every template the server returns, however many there are', async () => {
    templates = [
      { id: 'blank', name: 'Blank', description: 'Empty canvas' },
      { id: 'wire', name: 'Wireframe', description: 'A page', category: 'Wireframes' },
      { id: 'login', name: 'Login page', description: 'A sign-in form', category: 'Wireframes' },
      { id: 'flow', name: 'Flow', description: 'A flowchart', category: 'Diagrams' },
      { id: 'kanban', name: 'Kanban', description: 'Columns', category: 'Planning' },
      { id: 'odd', name: 'Odd one', description: 'A category of its own', category: 'Extras' },
    ];
    show();
    fireEvent.click(await screen.findByRole('button', { name: '+ New board' }));
    const dialog = await screen.findByRole('dialog', { name: 'New board' });
    await waitFor(() => expect(dialog.querySelectorAll('[data-template]')).toHaveLength(6));
    expect([...dialog.querySelectorAll('[data-template]')].map((b) => b.getAttribute('data-template')).sort()).toEqual(['blank', 'flow', 'kanban', 'login', 'odd', 'wire']);
    expect(calls.some((c) => c.path === '/api/boards/templates')).toBe(true);
  });

  it('shows a different number when the server returns a different list', async () => {
    templates = [{ id: 'blank', name: 'Blank', description: 'Empty canvas' }, { id: 'blank2', name: 'Blank 2', description: 'Empty canvas' }];
    show();
    fireEvent.click(await screen.findByRole('button', { name: '+ New board' }));
    const dialog = await screen.findByRole('dialog', { name: 'New board' });
    await waitFor(() => expect(dialog.querySelectorAll('[data-template]')).toHaveLength(2));
  });
});
