import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Home's Needs you, widened (the feature "One list of everything waiting on you"): under the sessions stopped on a
// question, the rest of what waits on the owner as the server lists it (/api/waiting): what it is, where, how long it has
// waited, and one click opens the window that shows it. It only shows things: no click ticks or accepts anything.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.waiting.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const MIN = 60_000;
const calls: Array<{ path: string; body?: unknown }> = [];
const over = vi.hoisted(() => ({ waiting: {} as unknown, console: { jobs: [] } as unknown }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, o: { body?: unknown } = {}) => {
      calls.push({ path: p, ...o });
      if (p === '/api/waiting') return over.waiting;
      if (p === '/api/console/jobs') return over.console;
      if (p.startsWith('/api/history?')) return { sessions: [] };
      return {};
    }),
  };
});
const opened = vi.hoisted(() => ({ sheets: [] as unknown[], windows: [] as string[], pages: [] as unknown[] }));
vi.mock('../parts/actions', async (orig) => ({ ...(await orig<typeof import('../parts/actions')>()), recent: async () => [], openSheet: vi.fn(async (p: unknown) => { opened.sheets.push(p); }), openOrContinue: vi.fn(async () => undefined) }));
vi.mock('./Workbook', () => ({ ensureWindow: (v: string) => { opened.windows.push(v); } }));
vi.mock('../nav', async (orig) => ({ ...(await orig<typeof import('../nav')>()), go: (r: unknown) => { opened.pages.push(r); } }));
vi.mock('../Shell', () => ({ liveSessions: (s: Array<{ status: string }>) => s.filter((x) => x.status !== 'done'), sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/Approval', () => ({ default: () => null }));
vi.mock('../parts/InterviewDialog', () => ({ default: () => null }));
vi.mock('../parts/NewProjectDialog', () => ({ default: () => null }));
vi.mock('../parts/HandoffPicker', () => ({ default: () => null, fromHandoffPrompt: (p: string) => p }));

const { default: Home } = await import('./Home');
const { useApp } = await import('../../store/app');
const { useWorkbook } = await import('../workbook');
const { useWonFocus } = await import('../parts/waitingOnYou');
import type { SessionView } from '../../lib/types';

const NOW = Date.now();
const sess = (id: string, status: SessionView['status'], extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, project: 'webapp', cwd: '/srv/www/webapp', status, since: NOW - 3 * MIN, activity: 'Working',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: NOW, source: 'codeworks', ...extra,
});
const ITEMS = [
  { key: 'plan:1', kind: 'plan', text: 'Check the tablet keyboard', project: 'webapp', file: '/srv/www/webapp/docs/PLAN.md', projectPath: '/srv/www/webapp', n: 4, since: NOW - 130 * MIN, basis: 'file', firstSeenAt: NOW - 5 * MIN },
  { key: 'plan:2', kind: 'plan', text: 'Pick the shop colours', project: 'shop', file: '/srv/www/shop/PLAN.md', projectPath: '/srv/www/shop', n: 1, since: NOW - 60 * MIN, basis: 'file', firstSeenAt: NOW - 5 * MIN },
  { key: 'answer:A:q1', kind: 'answer', text: 'Why is the build slow?', project: 'webapp', sessionId: 'A', qid: 'q1', since: NOW - 6 * MIN, basis: 'answered' },
  { key: 'step:A', kind: 'step', text: 'Try it on the tablet', project: 'webapp', sessionId: 'A', file: '/srv/www/webapp/.codeworks/task-a.md', n: 3, since: NOW - 4 * MIN, basis: 'file', firstSeenAt: NOW - 4 * MIN },
  { key: 'error:7', kind: 'error', text: 'error TS2322: nope', project: 'webapp', errorId: 7, since: NOW - 2 * MIN, basis: 'came-back' },
];

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const card = () => screen.getByText('Needs you', { selector: 'span' }).closest('div[class]')!.parentElement as HTMLElement;
const rows = () => within(card()).queryAllByTestId('waiting-row') as HTMLButtonElement[];
const row = (text: string) => rows().find((r) => r.textContent?.includes(text))!;
const open = async () => {
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Home, { onNew: () => undefined })));
  await wait(0);
};
const waitingCalls = () => calls.filter((c) => c.path === '/api/waiting').length;

beforeEach(() => {
  calls.length = 0; localStorage.clear(); over.waiting = { now: NOW, items: ITEMS }; over.console = { jobs: [] };
  opened.sheets.length = 0; opened.windows.length = 0; opened.pages.length = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [sess('A', 'idle', { name: 'Login fix' })], projects: [], events: [], loadProjects: async () => undefined });
  useWorkbook.setState({ sheets: [], active: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); useApp.setState({ sessions: [], events: [] }); useWorkbook.setState({ sheets: [], active: null }); });

describe.skipIf(!reactDevBuild)("Home's Needs you: one list of everything waiting on you", () => {
  it('each row says what it is, where, and how long it has waited; the count covers them all', async () => {
    useApp.setState({ sessions: [sess('A', 'idle', { name: 'Login fix' }), sess('Q', 'needs_input', { name: 'Asking', needs: { kind: 'question', message: 'Which layout?', at: NOW - MIN } })] });
    await open();
    expect(within(card()).getByTestId('needs-count').textContent).toBe('6');
    expect(within(card()).queryByText('Nothing is waiting on you.')).toBeNull();
    // The session stopped on a question is still there, first, as before.
    expect(within(card()).getByText('Asking ›')).toBeTruthy();
    expect(rows().map((r) => [r.dataset.kind, within(r).getByTestId('waiting-text').textContent, within(r).getByTestId('waiting-where').textContent, within(r).getByTestId('waiting-time').textContent])).toEqual([
      ['plan', 'Check the tablet keyboard ›', 'webapp', 'waiting at least 2 h 10 min'],
      ['plan', 'Pick the shop colours', 'shop', 'waiting at least 1 h'],
      ['answer', 'Why is the build slow? ›', 'Login fix · webapp', 'waiting 6 min'],
      ['step', 'Try it on the tablet ›', 'Login fix · webapp', 'waiting at least 4 min'],
      ['error', 'error TS2322: nope ›', 'webapp', 'waiting 2 min'],
    ]);
    expect(within(row('Ask AI answer')).getByText('Ask AI answer')).toBeTruthy();
    expect(within(row('tablet keyboard')).getByText('Your plan item')).toBeTruthy();
    expect(within(row('Try it on')).getByText('Your checklist step')).toBeTruthy();
    expect(within(row('TS2322')).getByText('Error came back')).toBeTruthy();
  });

  it('one click opens the right window', async () => {
    await open();
    const A = { sessionId: 'A', tmux: 'cw-A', cwd: '/srv/www/webapp' };
    fireEvent.click(row('Why is the build slow?'));
    await wait(0);
    expect(opened.sheets).toEqual([A]);
    expect(opened.windows).toEqual(['askclaude']);
    fireEvent.click(row('Try it on the tablet'));
    await wait(0);
    expect(opened.windows).toEqual(['askclaude', 'todo']);
    // A plan item: the To-do & plan window of a session running in its project.
    fireEvent.click(row('Check the tablet keyboard'));
    await wait(0);
    expect(opened.sheets).toEqual([A, A, A]);
    expect(opened.windows).toEqual(['askclaude', 'todo', 'todo']);
    fireEvent.click(row('TS2322'));
    await wait(0);
    expect(opened.windows).toEqual(['askclaude', 'todo', 'todo', 'errors']);
    // Nothing was ticked, accepted or marked: the only calls were reads.
    expect(calls.filter((c) => c.body !== undefined)).toEqual([]);
  });

  it("a Waiting On You task opens that window, folded open at that task", async () => {
    over.waiting = { now: NOW, items: [{ key: 'task:/srv/www/webapp:w3', kind: 'task', text: 'Sign in to the Play Console', project: 'webapp', projectPath: '/srv/www/webapp', sessionId: 'A', taskId: 'w3', since: NOW - 2 * MIN, basis: 'added' }] };
    await open();
    fireEvent.click(row('Sign in to the Play Console'));
    await wait(0);
    expect(opened.sheets).toEqual([{ sessionId: 'A', tmux: 'cw-A', cwd: '/srv/www/webapp' }]);
    expect(opened.windows).toEqual(['waitingonyou']);
    expect(useWonFocus.getState().req).toMatchObject({ project: '/srv/www/webapp', tid: 'w3' });
  });

  it('a plan item in a project with no session running says so, and its row opens nothing', async () => {
    await open();
    const r = row('Pick the shop colours');
    expect(r.disabled).toBe(true);
    expect(within(r).getByTestId('waiting-why').textContent).toBe('No session is running in shop: start one there to see this in its To-do & plan window.');
    fireEvent.click(r);
    await wait(0);
    expect(opened.sheets).toEqual([]);
  });

  it('an error with no session of its project open: the Error inbox in the worksheet in front', async () => {
    over.waiting = { now: NOW, items: [{ ...ITEMS[4], project: 'shop' }] };
    useWorkbook.setState({ sheets: [{ sessionId: 'A', cwd: '/srv/www/webapp', layout: {} } as unknown as import('../workbook').Sheet], active: 'A' });
    await open();
    fireEvent.click(row('TS2322'));
    await wait(0);
    expect(opened.sheets).toEqual([]);
    expect(opened.pages).toEqual([{ page: 'sessions' }]);
    expect(opened.windows).toEqual(['errors']);
  });

  it('an error with no session of its project and no worksheet open: no ›, why, and a click opens nothing', async () => {
    over.waiting = { now: NOW, items: [{ ...ITEMS[4], project: 'shop' }] };
    await open();
    const r = row('TS2322');
    expect(r.disabled).toBe(true);
    expect(within(r).getByTestId('waiting-text').textContent).toBe('error TS2322: nope');
    expect(within(r).getByTestId('waiting-why').textContent).toBe('No session is open in CodeWorks: open one from Home, and its Error inbox window shows this.');
    fireEvent.click(r);
    await wait(0);
    expect(opened).toEqual({ sheets: [], windows: [], pages: [] });
  });

  it('nothing waiting at all: "Nothing is waiting on you.", and no count', async () => {
    over.waiting = { now: NOW, items: [] };
    await open();
    expect(within(card()).getByText('Nothing is waiting on you.')).toBeTruthy();
    expect(within(card()).queryByTestId('needs-count')).toBeNull();
    expect(rows()).toEqual([]);
  });

  it('asked again every 30 s, on Refresh, on an Ask AI event and when the Ask AI window marks answers seen', async () => {
    await open();
    expect(waitingCalls()).toBe(1);
    await wait(30_000);
    expect(waitingCalls()).toBe(2);
    await act(async () => { window.dispatchEvent(new Event('cw-refresh')); });
    expect(waitingCalls()).toBe(3);
    await act(async () => { window.dispatchEvent(new Event('cw-waiting')); });
    expect(waitingCalls()).toBe(4);
    over.waiting = { now: NOW, items: [] };
    await act(async () => { useApp.setState({ events: [{ id: 9, ts: NOW, session_id: 'A', project: 'webapp', agent: 'main', kind: 'ask_claude_accepted', summary: '', payload: null }] }); });
    await wait(0);
    expect(waitingCalls()).toBe(5);
    expect(rows()).toEqual([]);
  });
});

describe.skipIf(!reactDevBuild)("Home's Needs you: Clear and Bring back", () => {
  const posts = () => calls.filter((c) => c.body !== undefined);
  const stopped = (id: string, since: number) => sess(id, 'needs_input', { name: `Asking ${id}`, since, needs: { kind: 'question', message: 'Which layout?', at: since } });

  it('Clear on a row sends that row alone, and the row leaves once the server lists it as cleared', async () => {
    await open();
    fireEvent.click(within(row('Pick the shop colours').parentElement as HTMLElement).getByTestId('waiting-clear'));
    await wait(0);
    expect(posts()).toEqual([{ path: '/api/waiting/clear', method: 'POST', body: { entries: [{ key: 'plan:2', upTo: ITEMS[1].since }] } }]);
    // Nothing was opened, ticked or accepted by the click.
    expect(opened.sheets).toEqual([]);
    expect(opened.windows).toEqual([]);
    over.waiting = { now: NOW, items: ITEMS.filter((i) => i.key !== 'plan:2'), hidden: [ITEMS[1]], sessionsCleared: {} };
    await wait(31_000);
    expect(rows()).toHaveLength(4);
    expect(within(card()).getByTestId('needs-count').textContent).toBe('4');
    expect(within(card()).getByTestId('needs-cleared').textContent).toContain('1 cleared');
  });

  it('Clear all sends every listed row and every stopped session; with nothing listed there is no Clear all', async () => {
    useApp.setState({ sessions: [sess('A', 'idle', { name: 'Login fix' }), stopped('Q', NOW - MIN)] });
    await open();
    fireEvent.click(within(card()).getByTestId('needs-clear-all'));
    await wait(0);
    expect(posts()).toHaveLength(1);
    expect(posts()[0]).toMatchObject({ path: '/api/waiting/clear', method: 'POST' });
    expect((posts()[0].body as { entries: unknown[] }).entries).toEqual([...ITEMS.map((i) => ({ key: i.key, upTo: i.since })), { key: 'session:Q', upTo: NOW - MIN }]);
    cleanup();
    over.waiting = { now: NOW, items: [], hidden: [], sessionsCleared: {} };
    useApp.setState({ sessions: [sess('A', 'idle', { name: 'Login fix' })] });
    await open();
    expect(within(card()).queryByTestId('needs-clear-all')).toBeNull();
    expect(within(card()).getByText('Nothing is waiting on you.')).toBeTruthy();
  });

  it('a stopped session has its own Clear; one the server lists as cleared is not shown or counted until it stops again', async () => {
    over.waiting = { now: NOW, items: [], hidden: [], sessionsCleared: { Q: NOW - MIN } };
    useApp.setState({ sessions: [stopped('Q', NOW - MIN)] });
    await open();
    expect(within(card()).queryByText('Asking Q ›')).toBeNull();
    expect(within(card()).queryByTestId('needs-count')).toBeNull();
    expect(within(card()).getByTestId('needs-cleared').textContent).toContain('1 cleared');
    expect(screen.getByText('need you').previousElementSibling?.textContent).toBe('0');
    // It answered, worked, and stopped again: a later moment, so it shows.
    act(() => useApp.setState({ sessions: [stopped('Q', NOW + MIN)] }));
    await wait(0);
    expect(within(card()).getByText('Asking Q ›')).toBeTruthy();
    expect(within(card()).getByTestId('needs-count').textContent).toBe('1');
    expect(within(card()).queryByTestId('needs-cleared')).toBeNull();
    fireEvent.click(within(card()).getByTestId('needs-clear-session'));
    await wait(0);
    expect(posts()).toEqual([{ path: '/api/waiting/clear', method: 'POST', body: { entries: [{ key: 'session:Q', upTo: NOW + MIN }] } }]);
    expect(opened.sheets).toEqual([]);
  });

  it('Bring back sends the restore and the cleared rows return', async () => {
    over.waiting = { now: NOW, items: ITEMS.slice(0, 3), hidden: ITEMS.slice(3), sessionsCleared: {} };
    await open();
    expect(within(card()).getByTestId('needs-cleared').textContent).toContain('2 cleared');
    fireEvent.click(within(card()).getByTestId('needs-bring-back'));
    await wait(0);
    expect(posts()).toEqual([{ path: '/api/waiting/restore', method: 'POST', body: {} }]);
    over.waiting = { now: NOW, items: ITEMS, hidden: [], sessionsCleared: {} };
    await wait(31_000);
    expect(rows()).toHaveLength(5);
    expect(within(card()).queryByTestId('needs-cleared')).toBeNull();
  });
  it('a console job waiting for approval is a row of its own that opens the session\'s Conversation window; it has no X and Clear all leaves it', async () => {
    over.waiting = { now: NOW, items: [ITEMS[4]], hidden: [], sessionsCleared: {} };
    over.console = { jobs: [
      { id: 'k3', sessionId: 'A', project: '/srv/www/webapp', site: 'Google Cloud Console', url: 'https://console.cloud.google.com/', title: 'Turn on the Maps API', steps: ['One'], status: 'waiting', createdAt: NOW - 3 * MIN, log: [] },
      { id: 'k2', sessionId: 'A', project: '/srv/www/webapp', site: 'Google Cloud Console', url: 'https://console.cloud.google.com/', title: 'Already approved', steps: [], status: 'approved', createdAt: NOW - 9 * MIN, log: [] },
    ] };
    await open();
    expect(within(card()).getByTestId('needs-count').textContent).toBe('2');
    const r = row('Turn on the Maps API');
    expect(r.dataset.kind).toBe('console');
    expect(within(r).getByText('Console job')).toBeTruthy();
    expect(within(r).getByTestId('waiting-text').textContent).toBe('Google Cloud Console: Turn on the Maps API ›');
    expect(within(r).getByTestId('waiting-where').textContent).toBe('Login fix · webapp');
    expect(within(r).getByTestId('waiting-time').textContent).toBe('waiting 3 min');
    expect(row('Already approved')).toBeUndefined();
    // Only the error row has an X.
    expect(within(card()).getAllByTestId('waiting-clear')).toHaveLength(1);
    fireEvent.click(r);
    await wait(0);
    expect(opened.sheets).toEqual([{ sessionId: 'A', tmux: 'cw-A', cwd: '/srv/www/webapp' }]);
    expect(opened.windows).toEqual(['conversation']);
    fireEvent.click(within(card()).getByTestId('needs-clear-all'));
    await wait(0);
    expect(posts()).toEqual([{ path: '/api/waiting/clear', method: 'POST', body: { entries: [{ key: 'error:7', upTo: ITEMS[4].since }] } }]);
  });

  it('with only a console job waiting there is nothing to clear: no Clear all', async () => {
    over.waiting = { now: NOW, items: [], hidden: [], sessionsCleared: {} };
    over.console = { jobs: [{ id: 'k3', sessionId: 'A', project: '/srv/www/webapp', site: 'Google Play Console', url: '', title: 'Add a tester', steps: [], status: 'waiting', createdAt: NOW - MIN, log: [] }] };
    await open();
    expect(within(card()).getByTestId('needs-count').textContent).toBe('1');
    expect(within(card()).queryByTestId('needs-clear-all')).toBeNull();
    expect(within(card()).queryByTestId('waiting-clear')).toBeNull();
  });
});
