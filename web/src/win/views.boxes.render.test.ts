import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { ProjectInfo, SessionView } from '../lib/types';

// The windows of a session on another box (step 12's checkpoint part): those that read the
// session's folder on this server say they aren't available instead, even when this server has a project at the very same
// path. All boxes, paths and names here are invented stand-ins.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/views.boxes.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return handler(p); }) };
});
// Every window that would read the folder: a stand-in that says it opened (each is tested on its own elsewhere).
const { standIn } = vi.hoisted(() => ({
  standIn: (id: string) => async () => { const { createElement: h } = await import('react'); return { default: () => h('div', { 'data-testid': id }, id) }; },
}));
vi.mock('./parts/Notepad', standIn('opened-notepad'));
vi.mock('./parts/StyleGuide', standIn('opened-style'));
vi.mock('./parts/RulesMemory', standIn('opened-rules'));
vi.mock('./parts/FutureIdeas', standIn('opened-ideas'));
vi.mock('./parts/BrowserView', standIn('opened-browser'));
vi.mock('../panels/Board', standIn('opened-design'));
vi.mock('../panels/Files', standIn('opened-files'));
vi.mock('../panels/Preview', standIn('opened-preview'));
vi.mock('../panels/Terminal', standIn('opened-terminal'));
vi.mock('./parts/MicButton', () => ({ default: () => null }));

const { ViewBody, TodoView, ConversationView } = await import('./views');
const { default: Composer } = await import('./parts/Composer');
const { SentFiles } = await import('./parts/SentFiles');
const { useApp } = await import('../store/app');

// This server has a project at ~/projects/test; the box session's folder is the same path on the box.
const PROJECTS = [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }] as ProjectInfo[];
const BOXES = [{ id: 'lamp2', label: 'Lamp two' }];
const session = (host?: string, extra: Partial<SessionView> = {}) => ({
  id: 'S1', tmux: host ? `cw-${host}-test-1` : 'cw-test-1', project: host ? `${host}:test` : 'test', cwd: '/srv/www/test', status: 'idle', since: 0,
  activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', ...(host ? { host } : {}), ...extra,
}) as unknown as SessionView;
const fluent = (child: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, child));
const view = (kind: string, s: SessionView) => fluent(createElement(ViewBody, { kind: kind as never, session: s, scale: 1, winId: 'w1' }));
const FOLDER_ROUTES = /^\/api\/(notes|style|projects\/rules|boards|files|git|tokens|ideas|preview)\b/;

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  handler = (p) => {
    if (p.startsWith('/api/tokens')) return { project: { input: 1, cacheWrite: 0, cacheRead: 0, output: 2, total: 3, messages: 1 }, last24h: 3, sessions: 1, firstAt: 0, computedAt: 0 };
    if (p.startsWith('/api/history/')) return { messages: [] };
    return {};
  };
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: PROJECTS, sessions: [], events: [], activeTmux: null, loadProjects: async () => undefined, settings: { boxes: BOXES } as never });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('windows of a session on another box', () => {
  it.each(['files', 'changes', 'notepad', 'ideas', 'style', 'design', 'rules', 'preview', 'browser'])(
    '%s says it is not available on that box, opens nothing and asks no folder route', async (kind) => {
      view(kind, session('lamp2'));
      expect((await screen.findByTestId('not-on-box')).textContent).toBe('Not available for sessions on Lamp two yet');
      expect(screen.queryByTestId(`opened-${kind === 'changes' ? 'files' : kind}`)).toBeNull();
      expect(calls.filter((c) => FOLDER_ROUTES.test(c.path))).toEqual([]);
    });

  it('the Terminal window says the live terminal comes next and points to the Conversation window', async () => {
    view('terminal', session('lamp2'));
    expect((await screen.findByTestId('not-on-box')).textContent).toBe('The live terminal for sessions on other boxes comes in the next part. The Conversation window shows what Claude says, and you can answer and send from there.');
    expect(screen.queryByTestId('opened-terminal')).toBeNull();
  });

  it('a box taken off the list still blocks them, named by its id', async () => {
    useApp.setState({ settings: { boxes: [] } as never });
    view('notepad', session('lamp2'));
    expect((await screen.findByTestId('not-on-box')).textContent).toBe('Not available for sessions on lamp2 yet');
  });

  it.each(['files', 'notepad', 'terminal', 'browser'])('%s on this server at the same path opens as before', async (kind) => {
    view(kind, session());
    expect(await screen.findByTestId(`opened-${kind}`)).toBeTruthy();
    expect(screen.queryByTestId('not-on-box')).toBeNull();
  });

  it("To-do & plan shows a box session's tokens, asked with its own id (the server counts them from that box), like the top bar", async () => {
    const id = '11111111-2222-3333-4444-555555555555';
    fluent(createElement(TodoView, { session: session('lamp2', { id }) }));
    expect((await screen.findByTestId('token-summary')).textContent).toContain('Tokens used on test');
    expect(screen.queryByTestId('not-a-project')).toBeNull();
    expect(calls.filter((c) => c.path.startsWith('/api/tokens')).map((c) => c.path)).toEqual([`/api/tokens?project=${encodeURIComponent('/srv/www/test')}&session=${id}`]);
    cleanup();
    fluent(createElement(TodoView, { session: session() }));
    expect(await screen.findByTestId('token-summary')).toBeTruthy();
  });

  it("To-do & plan asks nothing for a box session without a real session id (the server couldn't tell its box)", async () => {
    fluent(createElement(TodoView, { session: session('lamp2') }));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId('token-summary')).toBeNull();
    expect(calls.filter((c) => c.path.startsWith('/api/tokens'))).toEqual([]);
  });
});

describe.skipIf(!reactDevBuild)('files Claude sent from a session on another box', () => {
  const FILES = [{ tool: 't1', index: 0, name: 'shot.png', path: '/home/dev/work/shot.png', caption: 'The page' }];
  it('says they are not available yet and fetches nothing', () => {
    fluent(createElement(SentFiles, { sessionId: 'S1', files: FILES, box: true }));
    expect(screen.getByTestId('sent-file-box').textContent).toBe('shot.png: Not available for sessions on other boxes yet.');
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('a')).toBeNull();
    expect(screen.queryByText(/no longer on this server/)).toBeNull();
  });
  it('on this server they show as before', () => {
    fluent(createElement(SentFiles, { sessionId: 'S1', files: FILES }));
    expect(screen.getByTestId('sent-file')).toBeTruthy();
    expect(document.querySelector('img')).toBeTruthy();
  });
  it('the Conversation window passes the box on', async () => {
    handler = (p) => (p.startsWith('/api/history/') ? { messages: [{ role: 'assistant', text: 'Here it is', ts: 1, tools: [], files: FILES }] } : {});
    fluent(createElement(ConversationView, { session: session('lamp2') }));
    expect(await screen.findByTestId('sent-file-box')).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('Ask Claude on a session on another box', () => {
  it("says it isn't available there yet when the server says other-box", async () => {
    handler = (p) => (p.includes('ask-claude') || p.includes('askclaude') ? { list: null, connected: false, reason: 'other-box' } : {});
    view('askclaude', session('lamp2'));
    const note = await screen.findByTestId('ask-claude-other-box');
    expect(note.textContent).toContain("Ask AI isn't available for sessions on Lamp two yet");
    expect(screen.queryByTestId('ask-claude-unavailable')).toBeNull();
  });
  it('a session started outside CodeWorks on this server keeps its own message', async () => {
    handler = (p) => (p.includes('ask-claude') || p.includes('askclaude') ? { list: null, connected: false, reason: 'not-codeworks' } : {});
    view('askclaude', session());
    expect(await screen.findByTestId('ask-claude-unavailable')).toBeTruthy();
    expect(screen.queryByTestId('ask-claude-other-box')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)("files pasted or uploaded into a box session's message box", () => {
  const paste = (box: HTMLElement) => {
    const file = new File(['x'], 'shot.png', { type: 'image/png' });
    fireEvent.paste(box, { clipboardData: { files: [file], getData: () => '' } });
  };
  it('a pasted file says it is not available yet and is never uploaded', async () => {
    fluent(createElement(Composer, { session: session('lamp2') }));
    paste(screen.getByPlaceholderText(/Message Claude/));
    expect(await screen.findByText(/Sending files to sessions on other boxes isn't available yet/)).toBeTruthy();
    expect(calls.filter((c) => c.path.includes('/drop'))).toEqual([]);
    const upload = screen.getByTestId('composer-upload') as HTMLButtonElement;
    expect(upload.disabled).toBe(true);
  });
  it('on this server a pasted file is saved as before', async () => {
    handler = (p) => (p.includes('/drop') ? { files: [{ path: '/srv/www/test/.codeworks/uploads/shot.png' }] } : {});
    fluent(createElement(Composer, { session: session() }));
    paste(screen.getByPlaceholderText(/Message Claude/));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions/cw-test-1/drop')).toBe(true));
    expect((screen.getByTestId('composer-upload') as HTMLButtonElement).disabled).toBe(false);
  });
});
