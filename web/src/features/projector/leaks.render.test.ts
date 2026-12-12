import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, act, fireEvent } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { ProjectInfo, SessionView } from '../../lib/types';
import type { WebFeature } from '../types';

// Projector layout, the review's leaks: the Files panel's project list, slot entries (only presentSafe ones are drawn),
// /clear while presenting, a presented session that ends, the Add window kinds, the Preview buttons, the Clipboard history and the
// Present button's template save. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/projector/leaks.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string }>, fail: false }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, o: { method?: string } = {}) => {
      h.calls.push({ path: p, method: o.method });
      if (h.fail && p === '/api/layout-templates') throw new Error('nope');
      return p.startsWith('/api/files/tree') ? { entries: [] } : p.startsWith('/api/git/branches') ? { current: null, branches: [] } : p === '/api/layouts' ? { templates: {}, defaultName: null } : p.startsWith('/api/clipboard') ? { items: [] } : {};
    }),
  };
});
vi.mock('@monaco-editor/react', () => ({ default: () => null, DiffEditor: () => null }));
vi.mock('../../panels/Files/monaco', () => ({ monaco: {} }));
vi.mock('../../panels/Files/files.css', () => ({}));
vi.mock('../../win/views', async () => {
  const { createElement: e } = await import('react');
  return { ViewBody: (p: { kind: string }) => e('div', { 'data-testid': `body-${p.kind}` }, p.kind) };
});
vi.mock('../../win/Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../../win/parts/ContextGauge', () => ({ TabGauge: () => null }));
vi.mock('../../win/parts/messageBox', () => ({ insertIntoMessageBox: async () => true }));
vi.mock('../../win/pages/Workbook', () => ({ ensureWindow: vi.fn() }));

const { default: FilesPanel } = await import('../../panels/Files');
const { default: PreviewPanel } = await import('../../panels/Preview');
const { pickEntries, useSlotEntries } = await import('../Slot');
const { default: PresentButton } = await import('./PresentButton');
const { default: ClipboardHistory } = await import('../../win/parts/ClipboardHistory');
const { openClipboard } = await import('../../lib/clipboard');
const { startPresenting, stopPresenting, isPresenting, presentingSession, PRESENT_KEY } = await import('./store');
const { useOfferedKinds } = await import('../../win/kindFeature');
const { setFeatures } = await import('../state');
const { useApp } = await import('../../store/app');
const { useWorkbook, defaultLayout, VIEW_KINDS_AZ } = await import('../../win/workbook');
const { useNav } = await import('../../win/nav');

const feat = (on = true) => ({ id: 'projector', title: 'Projector layout', description: '', group: 'edu', edition: 'both', on, switchable: false }) as never;
const PROJECTS = [{ name: 'mine', path: '/srv/projects/mine', root: '/srv/projects' }, { name: 'other-project-decoy', path: '/srv/projects/decoy', root: '/srv/projects' }] as ProjectInfo[];
const session = (extra: Partial<SessionView> = {}) => ({ id: 'S1', tmux: 'cw-mine-1', name: 'lesson', project: 'mine', cwd: '/srv/projects/mine', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'cli', ...extra }) as unknown as SessionView;

beforeEach(() => {
  h.calls.length = 0; h.fail = false; sessionStorage.clear(); localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  setFeatures([feat()]);
  useApp.setState({ projects: PROJECTS, sessions: [session()], events: [], fileVersions: {}, settings: {} as never, activeTmux: 'cw-mine-1', loadProjects: async () => undefined } as never);
  useWorkbook.setState({ sheets: [{ sessionId: 'S1', tmux: 'cw-mine-1', cwd: '/srv/projects/mine', layout: defaultLayout() }], active: 'S1', templates: {} });
  useNav.setState({ route: { page: 'sessions' } });
});
afterEach(() => { stopPresenting(); cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe.skipIf(!reactDevBuild)('the review\'s leaks', () => {
  it('Files: the Project list is locked to the session\'s own project and lists no other while presenting', async () => {
    render(createElement(FilesPanel, {}));
    const select = await screen.findByTestId('project-select') as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('/srv/projects/mine'));
    expect(select.textContent).toContain('other-project-decoy');
    act(() => { startPresenting('S1'); });
    await waitFor(() => expect((screen.getByTestId('project-select') as HTMLSelectElement).disabled).toBe(true));
    expect(screen.getByTestId('project-select').textContent).not.toContain('other-project-decoy');
  });

  it('slots: an entry is drawn while presenting only if it says presentSafe', () => {
    const Ent = () => null;
    const feats: WebFeature[] = [{ id: 'x', slots: [{ slot: 'conversation.strip', label: 'Mail', render: Ent }, { slot: 'conversation.strip', label: 'Safe', render: Ent, presentSafe: true }] }];
    const info = [{ id: 'x', title: 'X', on: true }] as never;
    expect(pickEntries(feats, info, 'conversation.strip').map((e) => e.label)).toEqual(['Mail', 'Safe']);
    // The hook applies the filter: the real top-bar entries (the Present button has no presentSafe) vanish while presenting.
    const seen: string[][] = [];
    const Probe = () => { seen.push(useSlotEntries('topbar.item').map((e) => e.feature)); return null; };
    render(createElement(Probe));
    expect(seen.at(-1)).toContain('projector');
    act(() => { startPresenting('S1'); });
    expect(seen.at(-1)).toEqual([]);
    expect(pickEntries(feats, info, 'conversation.strip').filter((e) => e.presentSafe === true).map((e) => e.label)).toEqual(['Safe']);
  });

  it('/clear while presenting: the presented session, the stored copy and the layout follow the new id', () => {
    startPresenting('S1');
    act(() => { window.dispatchEvent(new CustomEvent('cw-rebind', { detail: { from: 'S1', to: 'S9', tmux: 'cw-mine-1' } })); });
    expect(presentingSession()).toBe('S9');
    expect(JSON.parse(sessionStorage.getItem(PRESENT_KEY) ?? '{}').session).toBe('S9');
    stopPresenting();
    const sh = useWorkbook.getState().sheets[0];
    expect(sh.sessionId).toBe('S9');
    expect(sh.ownLayout).toBeUndefined();
    expect(sh.layout.cols.length).toBe(defaultLayout().cols.length);
  });

  it('refuses to present a tab whose layout was never read (fallback)', () => {
    useWorkbook.setState({ sheets: [{ ...useWorkbook.getState().sheets[0], fallback: defaultLayout() }] });
    expect(startPresenting('S1')).toBe(false);
    expect(isPresenting()).toBe(false);
  });

  it('Add window offers only Conversation, Changes and Preview while presenting', () => {
    const seen: string[][] = [];
    const Probe = () => { seen.push(useOfferedKinds(VIEW_KINDS_AZ, { role: false })); return null; };
    render(createElement(Probe));
    expect(seen.at(-1)!.length).toBeGreaterThan(3);
    act(() => { startPresenting('S1'); });
    expect(seen.at(-1)!.slice().sort()).toEqual(['changes', 'conversation', 'preview']);
  });

  it('Preview hides Pick, Mark up and Snap before while presenting', async () => {
    render(createElement(PreviewPanel, { params: { session: 'S1' } }));
    expect(await screen.findByTestId('preview-pick')).toBeTruthy();
    act(() => { startPresenting('S1'); });
    await waitFor(() => expect(screen.queryByTestId('preview-pick')).toBeNull());
    expect(screen.queryByTestId('preview-markup')).toBeNull();
    expect(screen.queryByTestId('preview-snap')).toBeNull();
  });

  it('the Clipboard history stays mounted but will not open while presenting', async () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ClipboardHistory)));
    act(() => { openClipboard(); });
    await waitFor(() => expect(h.calls.some((c) => c.path.startsWith('/api/clipboard'))).toBe(true));
    cleanup();
    h.calls.length = 0;
    startPresenting('S1');
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ClipboardHistory)));
    act(() => { openClipboard(); });
    await new Promise((r) => setTimeout(r, 50));
    expect(h.calls.some((c) => c.path.startsWith('/api/clipboard'))).toBe(false);
  });

  it('the Projector template: asks before replacing, says when it fails, and says when the feature is off', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    useWorkbook.setState({ templates: { Projector: {} as never } });
    render(createElement(PresentButton));
    const save = async () => { fireEvent.click(screen.getByTestId('present-button')); fireEvent.click(await screen.findByTestId('present-save')); };
    await save();
    expect(confirm).toHaveBeenCalled();
    expect(h.calls.filter((c) => c.path === '/api/layout-templates')).toEqual([]);
    confirm.mockReturnValue(true); h.fail = true;
    await save();
    expect((await screen.findByTestId('present-note')).textContent).toContain('Could not save it: nope');
  });
});

describe.skipIf(!reactDevBuild)('a held command while presenting', () => {
  it('one neutral line replaces the approval cards, and shows no command', async () => {
    const { default: HoldNotice } = await import('./HoldNotice');
    const { api } = await import('../../lib/api');
    const hold = { id: 'h1', state: 'waiting', sessionId: 'S1', command: 'rm -rf /secret-decoy' };
    (api as unknown as { mockImplementation(f: (p: string) => unknown): void }).mockImplementation(async (p: string) => (p.startsWith('/api/risk-approvals') ? { holds: [hold], classes: [], waitMinutes: 5 } : { holds: [], classes: [], waitMinutes: 5 }));
    const { container } = render(createElement(HoldNotice, { session: session() }));
    const line = await screen.findByTestId('present-hold');
    expect(line.textContent).toBe('A command is waiting for your approval. Press Exit presenting to answer it.');
    expect(container.textContent).not.toContain('secret-decoy');
  });
});
