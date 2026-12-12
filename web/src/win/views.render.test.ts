import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent, act, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { ProjectInfo, SessionView } from '../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/views.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// Under heavy box load the first render of a window waits on a lazy-loaded chunk and missed the 5 s wait (the token summary
// and Flowchart tests failed at about 5040 ms). This file waits up to 15 s for an element inside a 30 s test; a broken test still fails.
configure({ asyncUtilTimeout: 15_000 });
vi.setConfig({ testTimeout: 30_000 });

const calls: string[] = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return handler(p); }) };
});
// The project windows themselves (tested on their own): stand-ins that show which project they were opened on.
vi.mock('./parts/Notepad', async () => { const { createElement: h } = await import('react'); return { default: (p: { project: string }) => h('div', { 'data-testid': 'notepad-window' }, p.project) }; });
vi.mock('./parts/StyleGuide', async () => { const { createElement: h } = await import('react'); return { default: (p: { project: string }) => h('div', { 'data-testid': 'style-window' }, p.project) }; });
vi.mock('./parts/RulesMemory', async () => { const { createElement: h } = await import('react'); return { default: (p: { project: string }) => h('div', { 'data-testid': 'rules-window' }, p.project) }; });
const { ideasMounts } = vi.hoisted(() => ({ ideasMounts: [] as string[] }));
vi.mock('./parts/FutureIdeas', async () => {
  const { createElement: h, useEffect } = await import('react');
  return {
    default: (p: { project: string }) => {
      useEffect(() => { ideasMounts.push(p.project); }, []); // once per window: counts how often it was started
      return h('div', { 'data-testid': 'ideas-window' }, p.project);
    },
  };
});
vi.mock('./parts/WaitingOnYou', async () => { const { createElement: h } = await import('react'); return { default: (p: { project: string }) => h('div', { 'data-testid': 'won-window' }, p.project) }; });
vi.mock('./parts/DevConsole', async () => { const { createElement: h } = await import('react'); return { default: (p: { project: string }) => h('div', { 'data-testid': 'devconsole-window' }, p.project) }; });
vi.mock('./parts/Mods', async () => { const { createElement: h } = await import('react'); return { default: (p: { project: string }) => h('div', { 'data-testid': 'mods-window' }, p.project) }; });
vi.mock('./parts/flowchart/Flowchart', async () => { const { createElement: h } = await import('react'); return { default: (p: { project: string; winId: string }) => h('div', { 'data-testid': 'flowchart-window', 'data-win': p.winId }, p.project) }; });
vi.mock('./parts/Artifacts', async () => { const { createElement: h } = await import('react'); return { default: (p: { project: string; winId: string }) => h('div', { 'data-testid': 'artifacts-window', 'data-win': p.winId }, p.project) }; });
vi.mock('./parts/Code', async () => { const { createElement: h } = await import('react'); return { default: (p: { project: string; winId: string }) => h('div', { 'data-testid': 'code-window', 'data-win': p.winId }, p.project) }; });
vi.mock('../panels/Board', async () => { const { createElement: h } = await import('react'); return { default: (p: { params: { project: string } }) => h('div', { 'data-testid': 'board-window' }, p.params.project) }; });
// The Files panel's editor needs a real browser; the panel's choice of project is what is tested here.
vi.mock('../panels/Files/monaco', () => ({ monaco: {} }));
vi.mock('@monaco-editor/react', () => ({ default: () => null, DiffEditor: () => null }));
vi.mock('./parts/MicButton', () => ({ default: () => null }));

const { ViewBody, TodoView } = await import('./views');
const { default: ToBoardDialog } = await import('./parts/ToBoardDialog');
const { default: Composer } = await import('./parts/Composer');
const { useApp } = await import('../store/app');

const PROJECTS = [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }] as ProjectInfo[];
const HOME = '/home/owner';
const sessionIn = (cwd: string) => ({ id: 'S1', tmux: 'cw-home-1', project: '~', cwd, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' }) as unknown as SessionView;
const fluent = (child: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, child));
const view = (kind: string, cwd: string) => fluent(createElement(ViewBody, { kind: kind as never, session: sessionIn(cwd), scale: 1, winId: 'w1' }));
const PROJECT_ROUTES = /^\/api\/(notes|style|projects\/rules|boards|files|git|tokens|ideas)\b/;
/**
 * A project list that arrives only when the test says so. arrive() answers EVERY request made while it was held: a window
 * can ask more than once (the Files panel asks for itself, beside the shared request of views/shared.tsx), and a request
 * left unanswered keeps that shared request pending for the rest of the file, so later folder-session tests never get
 * their "not a project" note (they timed out at 15 s in full runs, where the Files panel's code was already loaded).
 */
function heldProjectList(list: ProjectInfo[]) {
  const held: (() => void)[] = [];
  return {
    loadProjects: () => new Promise<void>((res) => { held.push(res); }),
    // Nothing held means no window asked for the list: that is a failure, as it was before this helper.
    arrive: () => { if (!held.length) throw new Error('arrive(): no request for the project list was made'); useApp.setState({ projects: list }); for (const res of held.splice(0)) res(); },
  };
}

beforeEach(() => {
  calls.length = 0;
  handler = (p) => {
    if (p.endsWith('/todo')) return {};
    if (p.startsWith('/api/tokens')) return { project: { input: 1, cacheWrite: 0, cacheRead: 0, output: 2, total: 3, messages: 1 }, last24h: 3, sessions: 1, firstAt: 0, computedAt: 0 };
    if (p.startsWith('/api/files/tree')) return { entries: [] };
    if (p.startsWith('/api/git/branches')) return { current: 'main', branches: [] };
    if (p.startsWith('/api/git/status')) return { repo: true, branch: 'main', ahead: 0, behind: 0, files: [] };
    if (p.startsWith('/api/commands')) return { commands: [{ name: '/compact', description: 'Compact the conversation', source: 'built-in' }] };
    return {};
  };
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: PROJECTS, sessions: [], activeTmux: null, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Timeline & notes', () => {
  it("a Waiting On You task added, and Claude's answer there, are milestones with the window's wine dot", async () => {
    const ev = (id: number, kind: string, summary: string) => ({ id, ts: Date.now(), session_id: 'S1', project: 'test', agent: '', kind, summary, payload: null });
    useApp.setState({ events: [ev(1, 'waiting_on_you_added', 'Added w1 to Waiting On You'), ev(2, 'waiting_on_you_answered', 'Claude answered w1'), ev(3, 'waiting_on_you_explain', 'not a milestone')] as never });
    view('timeline', '/srv/www/test');
    const added = await screen.findByText('Added w1 to Waiting On You');
    expect(screen.getByText('Claude answered w1')).toBeTruthy();
    expect(screen.queryByText('not a milestone')).toBeNull();
    const dot = added.closest('div')!.parentElement!.firstElementChild as HTMLElement;
    expect(dot.style.background).toBe('rgb(136, 19, 55)');
    useApp.setState({ events: [] });
  });
});

describe.skipIf(!reactDevBuild)("Waiting On You: the project the session was started in, after Claude cd's into a nested one", () => {
  it('shows the list of the project it was started in (where its tasks go and its buttons reach), while Future ideas follows the folder', async () => {
    useApp.setState({ projects: [...PROJECTS, { name: 'phone', path: '/srv/www/test/apps/phone', root: '/srv/www' }] as ProjectInfo[] });
    const s = { ...sessionIn('/srv/www/test/apps/phone/src'), taskFile: '/srv/www/test/.codeworks/task-S1aaaaaa.md' } as SessionView;
    fluent(createElement(ViewBody, { kind: 'waitingonyou', session: s, scale: 1, winId: 'w1' }));
    expect((await screen.findByTestId('won-window')).textContent).toBe('/srv/www/test');
    cleanup();
    fluent(createElement(ViewBody, { kind: 'ideas', session: s, scale: 1, winId: 'w1' }));
    expect((await screen.findByTestId('ideas-window')).textContent).toBe('/srv/www/test/apps/phone');
    cleanup();
    // No checklist file to go by (a session CodeWorks didn't start): its folder, as before.
    view('waitingonyou', '/srv/www/test/apps/phone/src');
    expect((await screen.findByTestId('won-window')).textContent).toBe('/srv/www/test/apps/phone');
  });
});

describe.skipIf(!reactDevBuild)('Dev Console: the project the session was started in, as Waiting On You is', () => {
  it('opens on the project of the folder the session was started in, and says so on a folder that is no project', async () => {
    useApp.setState({ projects: [...PROJECTS, { name: 'phone', path: '/srv/www/test/apps/phone', root: '/srv/www' }] as ProjectInfo[] });
    const s = { ...sessionIn('/srv/www/test/apps/phone/src'), taskFile: '/srv/www/test/.codeworks/task-S1aaaaaa.md' } as SessionView;
    fluent(createElement(ViewBody, { kind: 'devconsole', session: s, scale: 1, winId: 'w1' }));
    expect((await screen.findByTestId('devconsole-window')).textContent).toBe('/srv/www/test');
    cleanup();
    view('devconsole', HOME);
    const note = await screen.findByTestId('not-a-project');
    expect(note.textContent).toContain("This folder isn't a project");
    expect(note.textContent).toContain('Dev Console works in project folders');
    expect(screen.queryByTestId('devconsole-window')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Mods: the project the session was started in, as Waiting On You is', () => {
  it('opens on the project of the folder the session was started in, and says so on a folder that is no project', async () => {
    view('mods', '/srv/www/test/web');
    expect((await screen.findByTestId('mods-window')).textContent).toBe('/srv/www/test');
    cleanup();
    view('mods', HOME);
    expect((await screen.findByTestId('not-a-project')).textContent).toContain('Mods works in project folders');
    expect(screen.queryByTestId('mods-window')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Code: the project the session was started in, as Artifacts is', () => {
  it('opens on the project of the folder the session was started in, and says so on a folder that is no project', async () => {
    view('code', '/srv/www/test/web');
    const win = await screen.findByTestId('code-window');
    expect(win.textContent).toBe('/srv/www/test');
    expect(win.getAttribute('data-win')).toBe('w1');
    cleanup();
    view('code', HOME);
    expect((await screen.findByTestId('not-a-project')).textContent).toContain('Code works in project folders');
    expect(screen.queryByTestId('code-window')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Artifacts: the project the session was started in, as Dev Console is', () => {
  it('opens on the project of the folder the session was started in (with its own window id), and says so on a folder that is no project', async () => {
    useApp.setState({ projects: [...PROJECTS, { name: 'phone', path: '/srv/www/test/apps/phone', root: '/srv/www' }] as ProjectInfo[] });
    const s = { ...sessionIn('/srv/www/test/apps/phone/src'), taskFile: '/srv/www/test/.codeworks/task-S1aaaaaa.md' } as SessionView;
    fluent(createElement(ViewBody, { kind: 'artifacts', session: s, scale: 1, winId: 'w1' }));
    const win = await screen.findByTestId('artifacts-window');
    expect(win.textContent).toBe('/srv/www/test');
    expect(win.getAttribute('data-win')).toBe('w1');
    cleanup();
    view('artifacts', HOME);
    const note = await screen.findByTestId('not-a-project');
    expect(note.textContent).toContain("This folder isn't a project");
    expect(note.textContent).toContain('Artifacts works in project folders');
    expect(screen.queryByTestId('artifacts-window')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('project windows on a folder session (its folder is not a project)', () => {
  it.each([['notepad', 'Notepad'], ['style', 'The Style guide'], ['rules', 'Rules & memory'], ['design', 'The Design board'], ['ideas', 'The Future ideas list']])(
    '%s says the folder is not a project, opens nothing and asks no project route', async (kind, what) => {
      view(kind, HOME);
      const note = await screen.findByTestId('not-a-project');
      expect(note.textContent).toContain("This folder isn't a project");
      expect(note.textContent).toContain(`${what} works in project folders. This session's folder, ${HOME}, isn't in one`);
      expect(screen.queryByTestId(`${kind === 'design' ? 'board' : kind}-window`)).toBeNull();
      expect(calls.filter((c) => PROJECT_ROUTES.test(c))).toEqual([]);
    });

  it('in a project (even a subfolder of it) they open on the project folder, never the session folder', async () => {
    view('notepad', '/srv/www/test/src');
    expect((await screen.findByTestId('notepad-window')).textContent).toBe('/srv/www/test');
    cleanup();
    view('design', '/srv/www/test');
    expect((await screen.findByTestId('board-window')).textContent).toBe('/srv/www/test');
    expect(screen.queryByTestId('not-a-project')).toBeNull();
    cleanup();
    view('ideas', '/srv/www/test/web');
    expect((await screen.findByTestId('ideas-window')).textContent).toBe('/srv/www/test');
    expect(screen.queryByTestId('not-a-project')).toBeNull();
  });

  it('before the project list has arrived it waits, rather than calling a project session a folder session', async () => {
    const { loadProjects, arrive } = heldProjectList(PROJECTS);
    useApp.setState({ projects: [], loadProjects });
    view('rules', '/srv/www/test');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('not-a-project')).toBeNull();
    expect(screen.queryByTestId('rules-window')).toBeNull();
    await act(async () => { arrive(); });
    expect((await screen.findByTestId('rules-window')).textContent).toBe('/srv/www/test');
    cleanup();
    // The list arrived and is empty: nothing is a project.
    useApp.setState({ projects: [], loadProjects: async () => undefined });
    view('rules', '/srv/www/test');
    expect(await screen.findByTestId('not-a-project')).toBeTruthy();
  });

  it.each(['notepad', 'files'])('%s: a project the list at hand lacks (made a moment ago) is looked up again before deciding', async (kind) => {
    const made = [...PROJECTS, { name: 'parts', path: '/srv/www/parts', root: '/srv/www' }] as ProjectInfo[];
    const { loadProjects, arrive } = heldProjectList(made);
    useApp.setState({ loadProjects });
    view(kind, '/srv/www/parts');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('not-a-project')).toBeNull();
    await act(async () => { arrive(); });
    if (kind === 'notepad') expect((await screen.findByTestId('notepad-window')).textContent).toBe('/srv/www/parts');
    else await waitFor(() => expect(calls).toContain(`/api/files/tree?project=${encodeURIComponent('/srv/www/parts')}&path=`));
    expect(screen.queryByTestId('not-a-project')).toBeNull();
  });

  it('Files shows the not-a-project state, never another project, and keeps the project picker', async () => {
    view('files', HOME);
    const note = await screen.findByTestId('not-a-project');
    expect(note.textContent).toContain(`This session works in ${HOME}, which isn't in a project folder`);
    const pickerBox = screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement;
    expect(pickerBox.value).toBe('');
    expect(calls.filter((c) => PROJECT_ROUTES.test(c))).toEqual([]);
    // A project picked by hand opens as before.
    fireEvent.change(pickerBox, { target: { value: '/srv/www/test' } });
    await waitFor(() => expect(calls).toContain(`/api/files/tree?project=${encodeURIComponent('/srv/www/test')}&path=`));
    expect(screen.queryByTestId('not-a-project')).toBeNull();
  });

  it('Changes in a project session follows its project as before', async () => {
    view('changes', '/srv/www/test/web');
    await waitFor(() => expect(calls).toContain(`/api/git/status?project=${encodeURIComponent('/srv/www/test')}`));
    expect(await screen.findByText('No uncommitted changes')).toBeTruthy();
    expect(screen.queryByTestId('not-a-project')).toBeNull();
  });

  it('the token summary is not summed over a folder session\'s folder (e.g. all of home); a project session gets its totals', async () => {
    fluent(createElement(TodoView, { session: sessionIn(HOME) }));
    expect((await screen.findByTestId('not-a-project')).textContent).toBe("Token totals are kept per project, and this session's folder isn't in one.");
    expect(calls.filter((c) => c.startsWith('/api/tokens'))).toEqual([]);
    cleanup();
    fluent(createElement(TodoView, { session: sessionIn('/srv/www/test') }));
    expect(await screen.findByTestId('token-summary')).toBeTruthy();
    expect(calls).toContain(`/api/tokens?project=${encodeURIComponent('/srv/www/test')}&session=S1`);
  });

  it('the To-do window and the Conversation window\'s meters read GET /api/sessions/:id/todo (never the old /progress)', async () => {
    const plain = handler;
    const step = { n: 1, text: 'Write the parser', state: 'running', claude: { when: '', how: '', who: '', eta: '25 min' }, estimateMin: 25, workMin: 3, startedAt: 1, helpers: [] };
    handler = (p) => (p === '/api/sessions/S1/todo'
      ? { now: 2, source: 'step checklist', file: '/srv/www/test/.codeworks/task-S1.md', changedAt: 1, task: { done: 0, total: 1, percent: 0, eta: { minutes: 22, basis: "by Claude's estimate for the step left" }, source: 'step checklist' }, steps: [step], plan: null }
      : plain(p));
    view('todo', '/srv/www/test');
    expect(await screen.findAllByTestId('todo-step')).toHaveLength(1);
    expect(await screen.findByTestId('token-summary')).toBeTruthy();
    cleanup();
    view('conversation', '/srv/www/test');
    expect((await screen.findByTestId('meter-eta')).textContent).toBe('About 22 min of work left');
    expect(screen.getByTestId('meter-basis').textContent).toBe("By Claude's estimate for the step left");
    expect(screen.getByText('Add PLAN.md to the project')).toBeTruthy();
    expect(calls.filter((c) => c === '/api/sessions/S1/todo').length).toBeGreaterThanOrEqual(2);
    expect(calls.some((c) => c.endsWith('/progress'))).toBe(false);
  });

  it('To Design board says a folder session has no boards, and asks for none', async () => {
    const onClose = vi.fn();
    fluent(createElement(ToBoardDialog, { session: sessionIn(HOME), winId: 'w1', title: 'Page', url: 'http://x/', onClose, onSent: () => undefined }));
    expect((await screen.findByTestId('not-a-project')).textContent).toContain(`Design boards belong to a project, and this session's folder, ${HOME}, isn't in one.`);
    expect(calls.filter((c) => c.startsWith('/api/boards'))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('the Future ideas list shows in its own window only: the To-do & plan window has the plan and the token totals, no ideas', async () => {
    fluent(createElement(TodoView, { session: sessionIn('/srv/www/test/web') }));
    await screen.findByTestId('token-summary');
    expect(screen.getByTestId('todo-plan')).toBeTruthy();
    expect(screen.queryByTestId('ideas-window')).toBeNull();
  });

  it("the Future ideas window starts afresh when the session's folder moves into another project (Claude cd'd into a nested app)", async () => {
    useApp.setState({ projects: [...PROJECTS, { name: 'app', path: '/srv/www/test/app', root: '/srv/www/test' }] as ProjectInfo[] });
    ideasMounts.length = 0;
    const at = (cwd: string) => createElement(FluentProvider, { theme: webLightTheme }, createElement(ViewBody, { kind: 'ideas', session: sessionIn(cwd), scale: 1, winId: 'w1' }));
    const r = render(at('/srv/www/test'));
    expect((await screen.findByTestId('ideas-window')).textContent).toBe('/srv/www/test');
    r.rerender(at('/srv/www/test/app/src'));
    await waitFor(() => expect(screen.getByTestId('ideas-window').textContent).toBe('/srv/www/test/app'));
    expect(ideasMounts).toEqual(['/srv/www/test', '/srv/www/test/app']); // a new window, not the old one shown another list
  });

  it("a window of a kind this build doesn't know (a newer CodeWorks added it) says so, instead of nothing", async () => {
    view('brainstorm', '/srv/www/test');
    const note = await screen.findByTestId('newer-window');
    expect(note.textContent).toContain('This window needs a newer CodeWorks');
    expect(note.textContent).toContain('("brainstorm")');
  });

  it('the message box\'s / commands come without a project for a folder session, with it for a project session', async () => {
    fluent(createElement(Composer, { session: sessionIn(HOME) }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/' } });
    // Every lookup also names the session (session=, so the server can answer for a session on another box).
    await waitFor(() => expect(calls.some((c) => c.startsWith('/api/commands?session='))).toBe(true));
    expect(calls.some((c) => c.startsWith('/api/commands') && c.includes('project='))).toBe(false);
    cleanup(); calls.length = 0;
    fluent(createElement(Composer, { session: sessionIn('/srv/www/test') }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/' } });
    await waitFor(() => expect(calls.some((c) => c.startsWith(`/api/commands?project=${encodeURIComponent('/srv/www/test')}&session=`))).toBe(true));
  });
});

describe.skipIf(!reactDevBuild)('Flowchart: the project the session was started in, as Artifacts is', () => {
  it('opens on the project of the folder the session was started in (with its own window id), and says so on a folder that is no project', async () => {
    useApp.setState({ projects: [...PROJECTS, { name: 'phone', path: '/srv/www/test/apps/phone', root: '/srv/www' }] as ProjectInfo[] });
    const s = { ...sessionIn('/srv/www/test/apps/phone/src'), taskFile: '/srv/www/test/.codeworks/task-S1aaaaaa.md' } as SessionView;
    fluent(createElement(ViewBody, { kind: 'flowchart', session: s, scale: 1, winId: 'w2' }));
    const win = await screen.findByTestId('flowchart-window');
    expect(win.textContent).toBe('/srv/www/test');
    expect(win.getAttribute('data-win')).toBe('w2');
    cleanup();
    view('flowchart', HOME);
    const note = await screen.findByTestId('not-a-project');
    expect(note.textContent).toContain('The Flowchart window works in project folders');
    expect(screen.queryByTestId('flowchart-window')).toBeNull();
  });
});
