import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { WorkHealthReport } from './types';
import { barShare, countCell, minutesText, testsCell, timeCell, trendText, weekLabel } from './text';

// Work health in the To-do & plan window: a closed section costs nothing; open, it shows weeks, "not enough data", trends in plain
// words, what each reading counted, and a week's items. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/work-health
configure({ defaultHidden: true });

const calls = vi.hoisted(() => ({ list: [] as string[], answer: null as unknown, items: [] as unknown[], total: undefined as number | undefined, fail: '', failStatus: 0 }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (path: string) => {
      calls.list.push(path);
      if (calls.fail) throw calls.failStatus ? new real.ApiError(calls.failStatus, calls.fail) : new Error(calls.fail);
      return path.includes('/items') ? { items: calls.items, ...(calls.total === undefined ? {} : { total: calls.total }) } : calls.answer;
    }),
  };
});

const { WorkHealth } = await import('./WorkHealth');
const { feature } = await import('./index');

const SESSION = { id: 'S1', project: 'test', cwd: '/projects/test', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const WEEKS = ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02'];
const defs = { timeToDone: 'From your prompt to Claude finishing.', waiting: 'From Claude finishing to your next prompt.', tests: 'Of the turns that ran a test command.', restores: 'Times you put files back.', notYet: 'Prompts that start "Not yet:".', reverts: 'Commits starting Revert.', reedits: 'Files changed again within a day.' };
const report = (over: Partial<WorkHealthReport> = {}): WorkHealthReport => ({
  project: '/projects/test', now: 1, weeks: WEEKS, minItems: 5, minTrendWeeks: 3,
  timeToDone: { unit: 'min', trend: 'up', rows: [
    { week: WEEKS[0], n: 2, median: null, low: null, high: null },
    { week: WEEKS[1], n: 8, median: 12, low: 8, high: 20 },
    { week: WEEKS[2], n: 6, median: 14, low: 9, high: 22 },
    { week: WEEKS[3], n: 7, median: 30, low: 20, high: 45 },
  ] },
  waiting: { unit: 'min', trend: null, rows: WEEKS.map((week) => ({ week, n: 0, median: null, low: null, high: null })) },
  tests: { trend: 'flat', rows: [
    { week: WEEKS[0], withTests: 0, passed: 0, noTests: 0, share: null },
    { week: WEEKS[1], withTests: 9, passed: 6, noTests: 3, share: 6 / 9 },
    { week: WEEKS[2], withTests: 3, passed: 3, noTests: 1, share: null },
    { week: WEEKS[3], withTests: 0, passed: 0, noTests: 0, share: null },
  ] },
  rework: { restores: WEEKS.map((week, i) => ({ week, n: i === 1 ? 2 : 0 })), notYet: WEEKS.map((week) => ({ week, n: 0 })), reverts: WEEKS.map((week, i) => ({ week, n: i === 2 ? 1 : 0 })), reedits: WEEKS.map((week) => ({ week, n: 0 })), gitCapped: false },
  definitions: defs, notes: ['Trends only: there are no targets, goals, scores or rankings here.'], ...over,
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  calls.list = []; calls.items = []; calls.total = undefined; calls.fail = ''; calls.failStatus = 0; calls.answer = report();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the words', () => {
  it('says weeks, minutes, middle halves, shares and trends in plain words, and "not enough data" with how many there were', () => {
    expect(weekLabel('2026-10-26')).toBe('Oct 26');
    expect([0.5, 12, 89, 90, 150, 1200].map(minutesText)).toEqual(['30 s', '12 min', '89 min', '1.5 h', '2.5 h', '20 h']);
    expect(timeCell({ week: 'w', n: 8, median: 12, low: 8, high: 20 })).toBe('12 min (middle half 8 min to 20 min), 8 turns');
    expect(timeCell({ week: 'w', n: 2, median: null, low: null, high: null })).toBe('not enough data (2)');
    expect(timeCell({ week: 'w', n: 0, median: null, low: null, high: null })).toBe('');
    expect(testsCell({ week: 'w', withTests: 9, passed: 6, noTests: 3, share: 6 / 9 })).toBe('67% of 9 turns with tests ended with them passing; 3 with no tests run');
    expect(testsCell({ week: 'w', withTests: 3, passed: 3, noTests: 0, share: null })).toBe('not enough data (3 with tests)');
    expect(countCell({ week: 'w', n: 0 })).toBe('');
    expect(trendText('up', 'time', 3)).toBe('Latest week: longer than in the weeks before.');
    expect(trendText('down', 'share', 3)).toBe('Latest week: lower than in the weeks before.');
    expect(trendText(null, 'time', 3)).toBe('Trend: not enough data (it needs 3 weeks that each have enough).');
    expect(barShare(5, 10)).toBe(0.5);
    expect(barShare(null, 10)).toBe(0);
  });
  it('uses no word of judgment', () => {
    const all = [trendText('up', 'time', 3), trendText('down', 'share', 3), trendText('flat', 'time', 3), timeCell({ week: 'w', n: 8, median: 12, low: 8, high: 20 })].join(' ');
    expect(all).not.toMatch(/\b(good|bad|better|worse|improv|decline|target|goal|score|rank|slow|fast)/i);
  });
});

describe('the section', () => {
  it('is closed to begin with and asks the server nothing; opening it reads the session\'s project', async () => {
    render(wrap(createElement(WorkHealth, { session: SESSION })));
    const btn = screen.getByRole('button', { name: /Work health/ });
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.list).toEqual([]);
    fireEvent.click(btn);
    await screen.findByRole('group', { name: 'Time to done' });
    expect(calls.list[0]).toBe('/api/work-health?session=S1');
    expect(btn.getAttribute('aria-expanded')).toBe('true');
  });

  it('shows each reading by week: numbers where there is enough, "not enough data" where there is not, and the trend in words', async () => {
    render(wrap(createElement(WorkHealth, { session: SESSION })));
    fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
    const done = await screen.findByRole('group', { name: 'Time to done' });
    expect(done.textContent).toMatch(/Latest week: longer than in the weeks before/);
    expect(done.textContent).toMatch(/Oct 12.*not enough data \(2\)/);
    expect(done.textContent).toMatch(/Oct 19.*12 min \(middle half 8 min to 20 min\), 8 turns/);
    expect(done.textContent).toMatch(/From your prompt to Claude finishing/); // what it counted
    const waiting = screen.getByRole('group', { name: 'Time waiting on you' });
    expect(waiting.textContent).toMatch(/Trend: not enough data/);
    expect(waiting.textContent).toMatch(/Nothing yet in the weeks shown/);
    const tests = screen.getByRole('group', { name: 'Tests passing at done' });
    expect(tests.textContent).toMatch(/67% of 9 turns with tests ended with them passing; 3 with no tests run/);
    expect(tests.textContent).toMatch(/not enough data \(3 with tests\)/);
    expect(screen.getByText(/there are no targets, goals, scores or rankings/)).toBeTruthy();
  });

  it('shows the rework readings apart, never added up', async () => {
    render(wrap(createElement(WorkHealth, { session: SESSION })));
    fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
    await screen.findByRole('group', { name: 'Rework' });
    const restores = screen.getByRole('group', { name: 'Files put back from a restore point' });
    expect(restores.textContent).toMatch(/Oct 19.*2/);
    expect(screen.getByRole('group', { name: 'Reverts in git' }).textContent).toMatch(/Oct 26.*1/);
    expect(screen.getByRole('group', { name: 'Prompts starting "Not yet:"' })).toBeTruthy();
    expect(screen.queryByText(/total/i)).toBeNull();
  });

  it('a week\'s row opens the list of what was counted, so the owner can disagree; a second click closes it', async () => {
    calls.items = [{ at: 1, text: 'Turn finished Mon, Oct 19, 2:03 PM: 12 min of work' }, { at: 2, text: 'Turn finished Tue, Oct 20, 9:00 AM: 8 min of work' }];
    render(wrap(createElement(WorkHealth, { session: SESSION })));
    fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
    const done = await screen.findByRole('group', { name: 'Time to done' });
    fireEvent.click(within(done).getByRole('button', { name: /week of Oct 19.*Show what was counted/ }));
    const list = await screen.findByRole('list', { name: 'What was counted, week of Oct 19' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(calls.list.some((c) => c === '/api/work-health/items?session=S1&measure=done&week=2026-10-19')).toBe(true);
    fireEvent.click(within(done).getByRole('button', { name: /week of Oct 19/ }));
    await waitFor(() => expect(screen.queryByRole('list', { name: /What was counted/ })).toBeNull());
  });

  it('a list that was cut says how many it shows of how many, and that the newest are the ones shown', async () => {
    calls.items = [{ at: 1, text: 'Turn finished Mon, Oct 19, 2:03 PM: 12 min of work' }, { at: 2, text: 'Turn finished Tue, Oct 20, 9:00 AM: 8 min of work' }];
    calls.total = 260;
    render(wrap(createElement(WorkHealth, { session: SESSION })));
    fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
    const done = await screen.findByRole('group', { name: 'Time to done' });
    fireEvent.click(within(done).getByRole('button', { name: /week of Oct 19.*Show what was counted/ }));
    const list = await screen.findByRole('list', { name: 'What was counted, week of Oct 19' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(list.textContent).toMatch(/Showing the newest 2 of 260/);
  });

  it('a list that was not cut says nothing about a count', async () => {
    calls.items = [{ at: 1, text: 'Turn finished Mon, Oct 19, 2:03 PM: 12 min of work' }];
    calls.total = 1;
    render(wrap(createElement(WorkHealth, { session: SESSION })));
    fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
    const done = await screen.findByRole('group', { name: 'Time to done' });
    fireEvent.click(within(done).getByRole('button', { name: /week of Oct 19.*Show what was counted/ }));
    const list = await screen.findByRole('list', { name: 'What was counted, week of Oct 19' });
    expect(list.textContent).not.toMatch(/Showing the newest/);
  });

  it('says so when a project\'s git could not be read, and when the server cannot be reached', async () => {
    calls.answer = report({ rework: { ...report().rework, reverts: null, reedits: null } });
    render(wrap(createElement(WorkHealth, { session: SESSION })));
    fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
    await screen.findByText(/Reverts and files edited again are not shown/);
    cleanup();
    calls.answer = null;
    calls.fail = 'Folder is not inside a configured project root';
    render(wrap(createElement(WorkHealth, { session: SESSION })));
    fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
    await screen.findByText(/not inside a configured project root/);
  });

  it('an error is shown even when an older report is on screen, and the old figures are called old', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      render(wrap(createElement(WorkHealth, { session: SESSION })));
      fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
      await screen.findByRole('group', { name: 'Time to done' });
      calls.fail = 'CodeWorks is restarting';
      await vi.advanceTimersByTimeAsync(61_000);
      const warn = await screen.findByText(/CodeWorks is restarting/);
      expect(warn.textContent).toMatch(/The figures below are from the last time it was read/);
      expect(screen.getByRole('group', { name: 'Time to done' })).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it('another session gets none of the last one\'s report, error or open list', async () => {
    calls.items = [{ at: 1, text: 'Turn finished Mon, Oct 19: 12 min of work' }];
    const { rerender } = render(wrap(createElement(WorkHealth, { session: SESSION })));
    fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
    const done = await screen.findByRole('group', { name: 'Time to done' });
    fireEvent.click(within(done).getByRole('button', { name: /week of Oct 19/ }));
    await screen.findByRole('list', { name: /What was counted/ });
    calls.fail = 'That session isn\'t in a project.';
    rerender(wrap(createElement(WorkHealth, { session: { ...SESSION, id: 'S2' } })));
    await screen.findByText(/That session isn't in a project/);
    expect(screen.queryByRole('group', { name: 'Time to done' })).toBeNull();
    expect(screen.queryByRole('list', { name: /What was counted/ })).toBeNull();
    expect(calls.list.at(-1)).toBe('/api/work-health?session=S2');
  });

  it('stops asking after a 404 (the feature was turned off) instead of polling', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      calls.fail = 'Not found';
      calls.failStatus = 404;
      render(wrap(createElement(WorkHealth, { session: SESSION })));
      fireEvent.click(screen.getByRole('button', { name: /Work health/ }));
      await waitFor(() => expect(calls.list.length).toBe(1));
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(calls.list.length).toBe(1);
    } finally { vi.useRealTimers(); }
  });
});

describe('the feature', () => {
  it('adds one section to the To-do & plan window', () => {
    expect(feature.id).toBe('work-health');
    expect(feature.slots?.map((s) => s.slot)).toEqual(['todo.section']);
    expect(feature.slots?.[0].label).toBe('Work health');
  });
});
