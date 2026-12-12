import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Home and CodeWorks' own test sessions (the feature "Keep CodeWorks' own test runs out of your way"): the server marks
// the sessions CodeWorks' automatic tests start (test: true). Needs you, At a glance and Running now never count them;
// the Sessions list leaves them out (asking /api/history with tests=hide) until "Show test sessions" is ticked. The test
// browser (cw-e2e) lists them everywhere, as before.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.tests.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
const over = vi.hoisted(() => ({ history: null as unknown }));
const MINE_ROW = { id: 'aaaaaaaa-0000-4000-8000-000000000001', cwd: '/srv/www/shop', project: 'shop', title: 'Login page work', lastActivity: 1, messageCount: 4 };
const E2E_ROW = { id: 'aaaaaaaa-0000-4000-8000-000000000002', cwd: '/srv/www/test', project: 'test', title: 'bypass home mv70phm7', lastActivity: 2, messageCount: 2, test: true };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string) => {
      calls.push(p);
      if (p.startsWith('/api/history?')) {
        if (over.history) return over.history;
        return new URLSearchParams(p.slice(p.indexOf('?') + 1)).get('tests') === 'hide'
          ? { sessions: [MINE_ROW], testsHidden: 1, projects: ['shop', 'test'] }
          : { sessions: [E2E_ROW, MINE_ROW], projects: ['shop', 'test'] };
      }
      return {};
    }),
  };
});
vi.mock('../parts/actions', async (orig) => ({ ...(await orig<typeof import('../parts/actions')>()), recent: async () => [], openSheet: vi.fn(async () => undefined), openOrContinue: vi.fn(async () => undefined) }));
vi.mock('../Shell', () => ({ liveSessions: (s: Array<{ status: string }>) => s.filter((x) => x.status !== 'done'), sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/Approval', () => ({ default: () => null }));
vi.mock('../parts/InterviewDialog', () => ({ default: () => null }));
vi.mock('../parts/NewProjectDialog', () => ({ default: () => null }));
vi.mock('../parts/HandoffPicker', () => ({ default: () => null, fromHandoffPrompt: (p: string) => p }));

const { default: Home, SHOW_TESTS_KEY } = await import('./Home');
const { useApp } = await import('../../store/app');
import type { SessionView } from '../../lib/types';

const sess = (id: string, status: SessionView['status'], extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, project: 'shop', cwd: '/srv/www/shop', status, since: 1, activity: 'Working',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks', ...extra,
});
// The owner's own session, working; a test session asking a question (it has no saved conversation yet); and the test row's
// session, idle.
const SESSIONS = [
  sess(MINE_ROW.id, 'working', { name: 'Login fix' }),
  sess('e2e-asking', 'needs_input', { name: 'question check', project: 'test', cwd: '/srv/www/test', test: true, needs: { kind: 'permission_request', message: 'Allow: ls', at: 5 } }),
  sess(E2E_ROW.id, 'idle', { name: 'bypass home mv70phm7', project: 'test', cwd: '/srv/www/test', test: true }),
];

const history = () => calls.filter((c) => c.startsWith('/api/history?')).map((c) => new URLSearchParams(c.slice(c.indexOf('?') + 1)));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const card = (title: string) => screen.getByText(title, { selector: 'span' }).closest('div[class]')!.parentElement as HTMLElement;
const glance = () => [...card('At a glance').querySelectorAll('span')].map((x) => x.textContent).filter((t) => /^\d+$/.test(t ?? ''));
const rowNames = () => [...document.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td span')?.textContent);
const toggle = () => screen.getByRole('switch', { name: /Show test sessions/ });
const open = async () => {
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Home, { onNew: () => undefined })));
  await wait(0);
};

beforeEach(() => {
  calls.length = 0; localStorage.clear(); over.history = null;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: SESSIONS, projects: [], loadProjects: async () => undefined });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); useApp.setState({ sessions: [] }); });

describe.skipIf(!reactDevBuild)("Home and CodeWorks' own test sessions", () => {
  it('Needs you, At a glance and Running now leave the test sessions out', async () => {
    await open();
    expect(within(card('Needs you')).getByText('Nothing is waiting on you.')).toBeTruthy();
    expect(within(card('Needs you')).queryByText(/question check/)).toBeNull();
    expect(glance()).toEqual(['1', '0', '1', '0']); // working, need you, running, projects
    const running = card('Running now');
    expect(within(running).getByText('Login fix', { exact: false })).toBeTruthy();
    expect(within(running).queryByText(/question check|bypass home/)).toBeNull();
  });

  it('the Sessions list leaves them out by default, asking for the list with tests=hide, and says how many', async () => {
    await open();
    expect(history().every((q) => q.get('tests') === 'hide')).toBe(true);
    expect(rowNames()).toEqual(['Login fix']);
    expect((toggle() as HTMLInputElement).checked).toBe(false);
    // The test sessions with a saved conversation that the server left out (the one asking has none yet).
    expect(screen.getByText('Show test sessions (1)')).toBeTruthy();
  });

  it('"Show test sessions" lists them, marked test, and is remembered in this browser', async () => {
    await open();
    fireEvent.click(toggle());
    await wait(0);
    expect(history().at(-1)!.has('tests')).toBe(false);
    expect(rowNames()).toEqual(['question check', 'bypass home mv70phm7', 'Login fix']);
    expect(screen.getAllByTestId('test-tag')).toHaveLength(2);
    expect(localStorage.getItem(SHOW_TESTS_KEY)).toBe('1');
    expect(screen.getByText('Show test sessions')).toBeTruthy();
    // Needs you and the counts still leave them out.
    expect(within(card('Needs you')).getByText('Nothing is waiting on you.')).toBeTruthy();
    expect(glance()).toEqual(['1', '0', '1', '0']);
    cleanup();
    calls.length = 0;
    await open();
    expect((toggle() as HTMLInputElement).checked).toBe(true);
    expect(history().every((q) => !q.has('tests'))).toBe(true);
  });

  it("test sessions starting, changing and ending don't make Home fetch its history again while they're left out", async () => {
    await open();
    await wait(2000);
    const before = history().length;
    // A test run starts a session, it works, and it ends: none of it is in the list, so the list isn't fetched again.
    act(() => useApp.setState({ sessions: [...SESSIONS, sess('e2e-new', 'working', { project: 'test', cwd: '/srv/www/test', test: true })] }));
    await wait(2000);
    act(() => useApp.setState({ sessions: [...SESSIONS.slice(0, 2), sess(E2E_ROW.id, 'working', { project: 'test', cwd: '/srv/www/test', test: true })] }));
    await wait(2000);
    act(() => useApp.setState({ sessions: SESSIONS.slice(0, 1) }));
    await wait(2000);
    expect(history().length).toBe(before);
    // The owner's own session changing state still does.
    act(() => useApp.setState({ sessions: [sess(MINE_ROW.id, 'idle', { name: 'Login fix' })] }));
    await wait(2000);
    expect(history().length).toBe(before + 1);
  });

  it('with test sessions shown, a test session changing state fetches the list again', async () => {
    localStorage.setItem(SHOW_TESTS_KEY, '1');
    await open();
    await wait(2000);
    const before = history().length;
    act(() => useApp.setState({ sessions: [...SESSIONS.slice(0, 2), sess(E2E_ROW.id, 'working', { project: 'test', cwd: '/srv/www/test', test: true })] }));
    await wait(2000);
    expect(history().length).toBe(before + 1);
  });

  it('with nothing else to show, says the test sessions are left out', async () => {
    useApp.setState({ sessions: [SESSIONS[1]] });
    over.history = { sessions: [], testsHidden: 3, projects: [] };
    await open();
    expect(screen.getByText('No sessions. Test sessions are left out: tick Show test sessions to see them.')).toBeTruthy();
    expect(screen.getByText('Show test sessions (3)')).toBeTruthy();
  });

  it('the test browser (cw-e2e) lists them everywhere, unmarked, as before', async () => {
    localStorage.setItem('cw-e2e', '1');
    await open();
    expect(history().every((q) => !q.has('tests'))).toBe(true);
    expect(rowNames()).toEqual(['question check', 'bypass home mv70phm7', 'Login fix']);
    expect(screen.queryAllByTestId('test-tag')).toHaveLength(0);
    expect(within(card('Needs you')).getByText(/question check/)).toBeTruthy();
    expect(glance()).toEqual(['1', '1', '3', '0']);
  });
});
