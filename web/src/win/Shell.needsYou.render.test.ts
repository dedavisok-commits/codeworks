import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/Shell.needsYou.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// What the title bar's "needs you" button asked to open.
const h = vi.hoisted(() => ({ opened: [] as unknown[] }));

// Stand-ins for everything around the title bar: the pages, the extra screens and the other badges are not checked here.
vi.mock('../lib/lazyPage', async () => {
  const { createElement: el } = await import('react');
  return { lazyPage: () => () => el('span', { 'data-testid': 'page' }) };
});
vi.mock('./parts/actions', () => ({ CONTINUE_LAST_TITLE: '', confirmOutsideRunning: vi.fn(), lastUsedSession: async () => null, openSheet: async (x: unknown) => { h.opened.push(x); }, openOrContinue: vi.fn(), recent: async () => [] }));
vi.mock('./screens', () => ({ startScreens: () => () => undefined, reloadAll: vi.fn(), templateFromScreens: vi.fn(), applyTemplateEverywhere: vi.fn() }));
vi.mock('./screens/ScreensGroup', () => ({ default: () => null, recountScreens: vi.fn() }));
vi.mock('./parts/NewSessionDialog', () => ({ default: () => null }));
vi.mock('./parts/ErrorAlerts', () => ({ default: () => null }));
vi.mock('./parts/AndroidBadge', () => ({ default: () => null }));
vi.mock('./parts/ContextGauge', () => ({ ContextAlerts: () => null }));
vi.mock('./parts/ClipboardHistory', () => ({ default: () => null, ClipboardButton: () => null }));
vi.mock('./parts/LayoutPicker', () => ({ default: () => null }));
vi.mock('./parts/tokens', () => ({ fmtResetAt: () => '', fmtTokens: () => '', fmtUntil: () => '', useProjectTokens: () => null }));
vi.mock('../lib/api', () => ({ api: vi.fn(async () => ({})) }));

// jsdom has no matchMedia (the shell asks whether it runs as an installed app).
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

const { default: Shell } = await import('./Shell');
const { useApp } = await import('../store/app');
const { useNav, go } = await import('./nav');
const { useWorkbook } = await import('./workbook');
import type { SessionView } from '../lib/types';

const sess = (id: string, status: SessionView['status'], extra: Partial<SessionView> = {}): SessionView => ({
  id, project: 'test', cwd: '/srv/www/test', status, since: 1, activity: 'Working',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks', ...extra,
});
const asking = (id: string, extra: Partial<SessionView> = {}) =>
  sess(id, 'needs_input', { needs: { kind: 'permission_request', message: 'Allow: Running: ls', at: 5 }, ...extra });

// The flashing title-bar button, and its "<who> needs you" words (the time waited follows them: tested below).
const needsButton = () => screen.queryByTestId('needs-you');
const needsLabel = () => screen.queryByTestId('needs-you-label');

beforeEach(() => {
  h.opened.length = 0;
  useWorkbook.setState({ sheets: [], active: null } as never);
  go({ page: 'activity' });
});
afterEach(() => { cleanup(); useApp.setState({ sessions: [] }); });

// Carried over from the 1.x e2e specs (dashboard, realsession).
describe.skipIf(!reactDevBuild)('title bar "needs you" button', () => {
  it('is absent while no session is waiting on you', () => {
    useApp.setState({ sessions: [sess('a', 'working', { tmux: 'cw-test-1' }), sess('b', 'idle', { tmux: 'cw-test-2' })] });
    render(createElement(Shell));
    expect(needsButton()).toBeNull();
  });

  it('appears when a session starts waiting, reads "<session label> needs you", and goes when it is answered', () => {
    useApp.setState({ sessions: [sess('a', 'working', { tmux: 'cw-test-1' })] });
    render(createElement(Shell));
    expect(needsButton()).toBeNull();
    act(() => useApp.setState({ sessions: [asking('a', { tmux: 'cw-test-1' })] }));
    const b = needsButton();
    expect(needsLabel()?.textContent).toBe('test-1 needs you');
    expect(b?.className).toMatch(/cw-flash/);
    act(() => useApp.setState({ sessions: [sess('a', 'working', { tmux: 'cw-test-1' })] }));
    expect(needsButton()).toBeNull();
  });

  it('uses the name the owner gave the session', () => {
    useApp.setState({ sessions: [asking('a', { tmux: 'cw-test-1', name: 'Login fix' })] });
    render(createElement(Shell));
    expect(needsLabel()?.textContent).toBe('Login fix needs you');
  });

  it('reads "N sessions need you" when several are waiting', () => {
    useApp.setState({ sessions: [asking('a', { tmux: 'cw-test-1' }), asking('b', { tmux: 'cw-test-2' }), asking('c', { tmux: 'cw-test-3' }), sess('d', 'working', { tmux: 'cw-test-4' })] });
    render(createElement(Shell));
    expect(needsLabel()?.textContent).toBe('3 sessions need you');
  });

  it("a click opens the waiting session's worksheet", () => {
    useApp.setState({ sessions: [sess('z', 'working', { tmux: 'cw-test-9' }), asking('a', { tmux: 'cw-test-1', cwd: '/srv/www/test' })] });
    render(createElement(Shell));
    fireEvent.click(needsButton()!);
    expect(h.opened).toEqual([{ sessionId: 'a', tmux: 'cw-test-1', cwd: '/srv/www/test' }]);
  });

  it('a click goes Home when the waiting session has no terminal (started outside CodeWorks)', () => {
    useApp.setState({ sessions: [asking('ext', { source: 'external', project: 'test' })] });
    render(createElement(Shell));
    expect(useNav.getState().route.page).toBe('activity');
    fireEvent.click(needsButton()!);
    expect(h.opened).toEqual([]);
    expect(useNav.getState().route.page).toBe('home');
  });

  it("leaves out a session on another box while that box can't be reached; a reachable box session still counts", () => {
    useApp.setState({ sessions: [
      asking('down', { tmux: 'cw-lamp2-test-1', host: 'lamp2', project: 'lamp2:test', hostDown: true }),
      asking('up', { tmux: 'cw-lamp2-test-2', host: 'lamp2', project: 'lamp2:test' }),
    ] });
    render(createElement(Shell));
    expect(needsLabel()?.textContent).toBe('lamp2-test-2 needs you');
    act(() => useApp.setState({ sessions: [asking('down', { tmux: 'cw-lamp2-test-1', host: 'lamp2', project: 'lamp2:test', hostDown: true })] }));
    expect(needsButton()).toBeNull();
  });
});

// The feature "One honest status line for every session": the button says how long the one that has waited longest has
// waited, and pointing at it lists each waiting session's status line.
describe.skipIf(!reactDevBuild)('title bar "needs you" button: how long it has waited', () => {
  const MIN = 60_000;
  it('one session: "waiting" and the time since its question came', () => {
    useApp.setState({ sessions: [asking('a', { tmux: 'cw-test-1', needs: { kind: 'permission_request', message: 'Allow: Running: npm install', at: Date.now() - 130 * MIN } })] });
    render(createElement(Shell));
    expect(screen.getByTestId('needs-you-waited').textContent).toBe('\u00a0· waiting 2 h 10 min');
    expect(needsButton()?.getAttribute('title')).toBe('test-1: Waiting for your OK 2 h 10 min: Running: npm install');
  });

  it('several: the oldest wait, and one line each when pointed at', () => {
    useApp.setState({ sessions: [
      asking('a', { tmux: 'cw-test-1', needs: { kind: 'permission_request', message: 'Allow: Running: ls', at: Date.now() - 5 * MIN } }),
      asking('b', { tmux: 'cw-test-2', name: 'Login fix', needs: { kind: 'notification', message: 'Claude needs your input', at: Date.now() - 50 * MIN }, running: { summary: 'Using AskUserQuestion', at: Date.now() - 50 * MIN, question: 'Which layout?' } }),
    ] });
    render(createElement(Shell));
    expect(needsLabel()?.textContent).toBe('2 sessions need you');
    expect(screen.getByTestId('needs-you-waited').textContent).toBe('\u00a0· oldest waiting 50 min');
    expect(needsButton()?.getAttribute('title')).toBe('test-1: Waiting for your OK 5 min: Running: ls\nLogin fix: Waiting for your answer 50 min: Which layout?');
  });
});

// The feature "Keep CodeWorks' own test runs out of your way": the server marks the sessions CodeWorks' automatic tests
// start (test: true); the title bar never asks the owner about them, and the Home ribbon gives them no Open button.
describe.skipIf(!reactDevBuild)("CodeWorks' own test sessions in the title bar", () => {
  afterEach(() => localStorage.clear());
  const openButtons = () => screen.queryByRole('group', { name: 'Open' })?.querySelectorAll('button') ?? [];

  it('a test session waiting is not "needs you"; the owner\'s own session waiting still is', () => {
    useApp.setState({ sessions: [asking('e2e', { tmux: 'cw-test-7', name: 'question check', test: true })] });
    render(createElement(Shell));
    expect(needsButton()).toBeNull();
    act(() => useApp.setState({ sessions: [asking('e2e', { tmux: 'cw-test-7', name: 'question check', test: true }), asking('mine', { tmux: 'cw-shop-1', name: 'Login fix', project: 'shop', cwd: '/srv/www/shop' })] }));
    expect(needsLabel()?.textContent).toBe('Login fix needs you');
  });

  it('the Home ribbon has no Open button for a test session', () => {
    go({ page: 'home' });
    useApp.setState({ sessions: [sess('e2e', 'working', { tmux: 'cw-test-7', name: 'bypass home mv70phm7', test: true })] });
    render(createElement(Shell));
    expect(openButtons()).toHaveLength(0);
    expect(screen.getByText('No sessions running')).toBeTruthy();
    act(() => useApp.setState({ sessions: [sess('e2e', 'working', { tmux: 'cw-test-7', name: 'bypass home mv70phm7', test: true }), sess('mine', 'working', { tmux: 'cw-shop-1', name: 'Login fix' })] }));
    expect([...openButtons()].map((b) => b.textContent)).toEqual(['Login fix']);
  });

  it('the test browser (cw-e2e) still sees its own sessions there', () => {
    localStorage.setItem('cw-e2e', '1');
    go({ page: 'home' });
    useApp.setState({ sessions: [asking('e2e', { tmux: 'cw-test-7', name: 'question check', test: true })] });
    render(createElement(Shell));
    expect(needsLabel()?.textContent).toBe('question check needs you');
    expect([...openButtons()].map((b) => b.textContent)).toEqual(['question check']);
  });
});


describe.skipIf(!reactDevBuild)('title bar "sessions vanished at once" alert', () => {
  it('shows in the title bar while two or more sessions vanished at one check, named as on their tabs', () => {
    const ended = (id: string, name: string) => sess(id, 'done', { name, vanishedAt: 42 });
    useApp.setState({ sessions: [ended('a', 'Login fix')] });
    render(createElement(Shell));
    expect(screen.queryByTestId('vanish-alert')).toBeNull();
    act(() => useApp.setState({ sessions: [ended('a', 'Login fix'), ended('b', 'Docs')] }));
    const b = screen.getByTestId('vanish-alert');
    expect(b.textContent).toBe('2 sessions vanished at once');
    expect(b.closest('header')).not.toBeNull();
    expect(b.title).toMatch(/\nLogin fix\nDocs$/);
  });
});

// Resume's "another session is running in that folder" question (parts/FolderMates.tsx) is asked in a dialog the shell keeps.
describe.skipIf(!reactDevBuild)("Resume's folder question", () => {
  it('has its dialog mounted by the shell, and only once', async () => {
    const { useMatesConfirm } = await import('./parts/folderMates');
    render(createElement(Shell));
    expect(useMatesConfirm.getState().hosts).toBe(1);
    cleanup();
    expect(useMatesConfirm.getState().hosts).toBe(0);
  });
});
