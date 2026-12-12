import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../lib/types';
import type { Layout, Sheet } from './workbook';

// "Send to" beside a code block's Copy button in the Conversation window (the feature "Send a code block straight to
// another session"). Sessions and projects here are invented stand-ins.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/views.sendTo.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
const BLOCK = 'npm run build\nnpm test';
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => {
      calls.push({ path: p, ...opts });
      if (p.startsWith('/api/history/')) return { messages: [{ role: 'assistant', text: `Paste this in the other session:\n\`\`\`\n${BLOCK}\n\`\`\`\nThat's all.`, ts: 1, tools: [] }] };
      return {};
    }),
  };
});
const opened: string[] = [];
vi.mock('../layout/dock', () => ({ openTerminal: (tmux: string) => { opened.push(tmux); }, openPanel: () => undefined }));
vi.mock('./parts/MicButton', () => ({ default: () => null }));

const { ConversationView, RichText } = await import('./views');
const { useApp } = await import('../store/app');
const { useWorkbook } = await import('./workbook');

const S = (id: string, project: string, extra: Partial<SessionView> = {}) => ({
  id, name: id, tmux: `cw-${id}`, project, cwd: `/srv/www/${project}`, status: 'idle', since: 0, activity: '', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const HERE = S('here', 'test');
const L: Layout = { cols: [{ id: 'c0', size: 100, windows: [{ id: 'w1', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (x: SessionView): Sheet => ({ sessionId: x.id, tmux: x.tmux, cwd: x.cwd, layout: L });
const fluent = (child: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, child));
const sentToClaude = () => calls.filter((c) => c.path.includes('/input'));

beforeEach(() => {
  calls.length = 0; opened.length = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const other = S('other', 'test');
  const asking = S('asking', 'alpha', { status: 'needs_input' });
  useApp.setState({ projects: [], sessions: [HERE, other, asking, S('ended', 'test', { status: 'done' })], events: [], activeTmux: null, loadProjects: async () => undefined });
  useWorkbook.setState({ sheets: [sheet(HERE), sheet(other), sheet(asking)], active: 'here' });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

async function openMenu() {
  fluent(createElement(ConversationView, { session: HERE }));
  fireEvent.click(await screen.findByTestId('send-to-button'));
  return screen.findByTestId('send-to-menu');
}

describe.skipIf(!reactDevBuild)('Send to on a code block in the Conversation window', () => {
  it('sits beside the block\'s Copy button and lists the other running sessions, by project (this one first)', async () => {
    const menu = await openMenu();
    const items = within(menu).getAllByTestId('send-to-item');
    expect(items.map((x) => x.textContent)).toEqual(['other', 'askingwaiting for you']);
    expect(menu.textContent).toMatch(/^test.*alpha/); // project headers, this session's project first
    expect(menu.textContent).not.toContain('here');
    expect(menu.textContent).not.toContain('ended');
  });

  it('picking a session puts the block in its message box, unsent, and switches to it', async () => {
    const menu = await openMenu();
    fireEvent.click(within(menu).getAllByTestId('send-to-item')[0]);
    expect((await screen.findByTestId('send-to-note')).textContent).toBe("In other's message box, not sent. Read it there and press Send.");
    expect(localStorage.getItem('cw-draft:other')).toBe(BLOCK);
    expect(localStorage.getItem('cw-draft:here')).toBeNull();
    expect(opened).toEqual(['cw-other']);
    expect(sentToClaude()).toEqual([]);
  });

  it('a session waiting on a question: it says so and leaves the text alone', async () => {
    const menu = await openMenu();
    fireEvent.click(within(menu).getAllByTestId('send-to-item')[1]);
    expect((await screen.findByTestId('send-to-note')).textContent).toBe('asking is waiting for your answer. Answer it first, then send this.');
    expect(localStorage.getItem('cw-draft:asking')).toBeNull();
    expect(opened).toEqual([]);
    expect(sentToClaude()).toEqual([]);
  });

  it('nothing else running: the menu says so', async () => {
    useApp.setState({ sessions: [HERE] });
    const menu = await openMenu();
    expect(within(menu).queryAllByTestId('send-to-item')).toEqual([]);
    expect(menu.textContent).toBe('No other session is running in CodeWorks');
  });

  it('code blocks outside the Conversation window (Future ideas, Ask Claude) keep just their Copy button', () => {
    fluent(createElement(RichText, { text: '```\nls\n```' }));
    expect(screen.getByTestId('copy-button')).toBeTruthy();
    expect(screen.queryByTestId('send-to-button')).toBeNull();
  });
});
