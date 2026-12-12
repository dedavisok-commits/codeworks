import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, renderHook, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/TodoPlan.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
let handler: (path: string) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return handler(p); }) };
});

const { TodoPlanView, TodoMeterBar } = await import('./TodoPlan');
const { clock, dayClock, useTodo, TODO_POLL_MS } = await import('./todo');

const MIN = 60_000;
const T0 = new Date(2026, 9, 12, 13, 0).getTime();
const NONE = { when: '', how: '', who: '', eta: '' };
const base = { estimateMin: null, waitsOnOwner: false, startedAt: null, finishedAt: null, workMin: null, tickedWith: null, over: false, startsInMin: null, startsInBasis: '', helpers: [] };
const TASK_BASIS = "by Claude's estimates for the 3 steps left; step 2 is past its estimate (40 min of work, estimated 10 min), so this may run longer";
const VIEW = {
  now: T0 + 90 * MIN, source: 'step checklist', file: '/srv/www/test/.codeworks/task-abcd1234.md', changedAt: T0 + 85 * MIN, quietMin: 12,
  task: { done: 1, total: 4, percent: 25, eta: { minutes: 45, basis: TASK_BASIS }, source: 'step checklist' },
  steps: [
    { ...base, n: 1, text: 'Map the hooks', state: 'done', claude: { when: 'first', how: 'read the hook routes', who: 'Claude', eta: '15 min' }, estimateMin: 15,
      startedAt: T0, finishedAt: T0 + 20 * MIN, workMin: 18, helpers: [{ id: 'a1', type: 'Explore', description: 'find the hook routes', model: 'Haiku', startedAt: T0 + 2 * MIN, stoppedAt: T0 + 5 * MIN }] },
    { ...base, n: 2, text: 'Build the window', state: 'running', claude: { when: 'after step 1', how: 'a React panel, TodoPlan.tsx, with clickable rows', who: 'Claude, with an Opus subagent writing its tests', eta: '10 min' },
      estimateMin: 10, startedAt: T0 + 20 * MIN, workMin: 40, over: true,
      helpers: [{ id: 'a2', type: 'general-purpose', description: 'write the render tests', model: 'Opus', startedAt: T0 + 78 * MIN, stoppedAt: null }] },
    { ...base, n: 3, text: 'Write the docs', state: 'later', claude: { ...NONE, eta: '20 min' }, estimateMin: 20, startsInMin: 0, startsInBasis: "by Claude's estimates" },
    { ...base, n: 4, text: 'Pair the phone', state: 'later', claude: { ...NONE, who: 'the owner' }, waitsOnOwner: true, startsInMin: 20, startsInBasis: "by Claude's estimates" },
  ],
  plan: {
    done: 100, total: 104, percent: 96, source: 'PLAN.md', file: '/srv/www/test/docs/PLAN.md',
    eta: { minutes: null, basis: 'the open item has no ETA line, and no item has been timed yet; 1 more waits on you (not counted)' },
    sections: [{ name: 'Phase 1', done: 50, total: 51 }, { name: 'Android', done: 50, total: 53 }],
    open: [
      { n: 51, text: 'Retire the old e2e specs', section: 'Phase 1', claude: NONE, estimateMin: null, waitsOnOwner: false },
      { n: 103, text: 'A parts screen', section: 'Android', claude: { ...NONE, how: 'a new window', eta: '1.5 h' }, estimateMin: 90, waitsOnOwner: false },
      { n: 104, text: "Sam's first real phone pairing", section: 'Android', claude: { ...NONE, who: 'Sam (he pairs the phone in person)' }, estimateMin: null, waitsOnOwner: true },
    ],
  },
};

const session = (status = 'working') => ({ id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status, since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' }) as unknown as SessionView;
const fluent = (child: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, child);
const view = (status?: string) => render(fluent(createElement(TodoPlanView, { session: session(status) })));
const rows = async () => screen.findAllByTestId('todo-step');
const red = (el: HTMLElement) => el.style.color === 'rgb(220, 38, 38)' && el.style.fontWeight === '600';

beforeEach(() => {
  calls.length = 0;
  handler = (p) => (p === '/api/sessions/S1/todo' ? VIEW : {});
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('To-do & plan window', () => {
  it('lists the steps with their state, number, text and chip; a step past its estimate is red', async () => {
    view();
    const steps = await rows();
    expect(steps).toHaveLength(4);
    expect(steps.every((b) => b.tagName === 'BUTTON' && b.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(steps.map((b) => b.getAttribute('data-state'))).toEqual(['done', 'running', 'later', 'later']);
    expect(steps[0].textContent).toBe(`✅1.Map the hooksdone ${clock(T0 + 20 * MIN)}`);
    expect((within(steps[0]).getByText('Map the hooks') as HTMLElement).style.textDecoration).toBe('line-through');
    const chips = screen.getAllByTestId('todo-step-chip');
    expect(chips.map((c) => c.textContent)).toEqual([`done ${clock(T0 + 20 * MIN)}`, 'running 40 min (estimated 10)', 'next · in under 1 min · takes 20 min', 'waits on you · in about 20 min']);
    expect(red(chips[1])).toBe(true);
    expect(chips.filter(red)).toHaveLength(1);
    expect(steps[1].textContent).toContain('▶️2.Build the window');
    expect(screen.getByTestId('todo-help').textContent).toBe("Click a step to see when, how, who and how long. Times count Claude's working time only: not time waiting for you, and not nights.");
  });

  it('clicking a step shows When, How, Who and ETA; several can be open; clicking again closes it', async () => {
    view();
    const steps = await rows();
    fireEvent.click(steps[1]);
    expect(steps[1].getAttribute('aria-expanded')).toBe('true');
    const detail = screen.getByTestId('todo-step-detail');
    expect(steps[1].getAttribute('aria-controls')).toBe(detail.id);
    const row = (k: string) => within(detail).getByTestId(`todo-detail-${k}`);
    expect(row('when').textContent).toBe(`WhenRunning now, since ${clock(T0 + 20 * MIN)}Claude's plan: after step 1`);
    expect(row('how').textContent).toBe('Howa React panel, TodoPlan.tsx, with clickable rows');
    expect(row('who').textContent).toBe('WhoClaude, with a helper:An Opus helper (general-purpose): "write the render tests", running 12 min'
      + "Claude's plan: Claude, with an Opus subagent writing its tests");
    expect(row('eta').textContent).toBe(`ETAEstimated 10 min (Claude's estimate) · 40 min of work so far since ${clock(T0 + 20 * MIN)} · running past its estimate`);
    expect(row('eta').style.color).toBe('rgb(220, 38, 38)');
    expect(row('how').style.color).toBe('');

    fireEvent.click(steps[0]);
    expect(screen.getAllByTestId('todo-step-detail')).toHaveLength(2);
    const done = within(screen.getAllByTestId('todo-step-detail')[0]);
    expect(done.getByTestId('todo-detail-when').textContent).toBe(`WhenDone at ${clock(T0 + 20 * MIN)}Claude's plan: first`);
    expect(done.getByTestId('todo-detail-who').textContent).toBe('WhoClaude, with a helper:A Haiku helper (Explore): "find the hook routes", took 3 min' + "Claude's plan: Claude");
    expect(done.getByTestId('todo-detail-eta').textContent).toBe(`ETATook 18 min of work (estimated 15 min), ${clock(T0)} to ${clock(T0 + 20 * MIN)}`);

    fireEvent.click(steps[1]);
    expect(steps[1].getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByTestId('todo-step-detail')).toHaveLength(1);

    fireEvent.click(steps[3]);
    const later = within(screen.getAllByTestId('todo-step-detail')[1]);
    expect(later.getByTestId('todo-detail-when').textContent).toBe('WhenAfter step 3');
    expect(later.getByTestId('todo-detail-how').textContent).toBe("HowClaude didn't say how (no How line for this step).");
    expect(later.getByTestId('todo-detail-who').textContent).toBe("WhoNot started yetClaude's plan: the owner");
    expect(later.getByTestId('todo-detail-eta').textContent).toBe("ETAStarts in about 20 min of work (by Claude's estimates); no estimate for the step itself yet");
  });

  it('the meters say how their ETA was worked out, "No estimate yet" when there is none; the source line and the stale-list warning', async () => {
    view();
    await rows();
    const [taskEta, planEta] = screen.getAllByTestId('meter-eta');
    const [taskBasis, planBasis] = screen.getAllByTestId('meter-basis');
    expect(taskEta.textContent).toBe('About 45 min of work left');
    expect(taskBasis.textContent).toBe("By Claude's estimates for the 3 steps left; step 2 is past its estimate (40 min of work, estimated 10 min), so this may run longer");
    expect(planEta.textContent).toBe('No estimate yet');
    expect(planBasis.textContent).toBe('The open item has no ETA line, and no item has been timed yet; 1 more waits on you (not counted)');
    expect(screen.getByText('1 of 4 · 25%')).toBeTruthy();
    expect(screen.getByText('100 of 104 · 96%')).toBeTruthy();
    const src = screen.getByTestId('todo-source');
    expect(src.textContent).toBe('From the step checklist task-abcd1234.md, changed 5 min ago');
    expect(src.getAttribute('title')).toBe('/srv/www/test/.codeworks/task-abcd1234.md');
    expect(screen.getByTestId('todo-quiet').textContent).toBe("The list hasn't changed for 12 min of work");
    cleanup();
    // Not while Claude is idle (the list isn't expected to move then), nor before 10 minutes of work.
    view('idle');
    await rows();
    expect(screen.queryByTestId('todo-quiet')).toBeNull();
    cleanup();
    handler = () => ({ ...VIEW, quietMin: 9 });
    view();
    await rows();
    expect(screen.queryByTestId('todo-quiet')).toBeNull();
  });

  it('the whole plan: sections, open items with "waits on you" or an estimate, clickable when Claude wrote lines under them', async () => {
    view();
    await rows();
    expect(screen.getAllByTestId('todo-plan-section').map((x) => x.textContent)).toEqual(['Phase 1 · 50/51', 'Android · 50/53']);
    const items = screen.getAllByTestId('todo-plan-item');
    expect(items.map((x) => x.tagName)).toEqual(['DIV', 'BUTTON', 'BUTTON']);
    expect(items.map((x) => within(x).queryByTestId('todo-plan-chip')?.textContent ?? '')).toEqual(['', 'about 1 h 30 min', 'waits on you']);
    fireEvent.click(items[2]);
    expect(items[2].getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('todo-plan-detail').textContent).toBe('WhoSam (he pairs the phone in person)');
    fireEvent.click(items[1]);
    expect(screen.getAllByTestId('todo-plan-detail')[0].textContent).toBe('Howa new windowETA1.5 h');
    // All 4 open items are counted, 3 are listed.
    expect(screen.getByText('…and 1 more open item in PLAN.md')).toBeTruthy();
  });

  it('Claude\'s own to-do list: the source says so, and How points at the checklist file', async () => {
    handler = () => ({ ...VIEW, source: "Claude's to-do list", file: null, steps: [{ ...base, n: 1, text: 'Fix the parser', state: 'paused', claude: NONE, workMin: 0, startedAt: T0 }] });
    view('idle');
    const [st] = await rows();
    expect(screen.getByTestId('todo-source').textContent).toBe("From Claude's own to-do list");
    expect(within(st).getByTestId('todo-step-chip').textContent).toBe('up next');
    fireEvent.click(st);
    expect(screen.getByTestId('todo-detail-when').textContent).toBe("WhenUp next, when Claude works again (it isn't working right now)");
    expect(screen.getByTestId('todo-detail-how').textContent).toBe("HowClaude's own to-do list has no details; the step checklist file has them.");
    expect(screen.getByTestId('todo-detail-who').textContent).toBe('WhoClaude itself so far (no helper started during this step)');
    expect(screen.getByTestId('todo-detail-eta').textContent).toBe(`ETANo estimate written · under 1 min of work so far since ${clock(T0)}`);
  });

  it("Claude's track record: one line under the meter that opens the full list, and the second figure beside Claude's estimate", async () => {
    const entry = (n: number, est: number, work: number) => ({ id: `l|${n}`, at: T0 + n * MIN, text: `Step ${n}`, estimateMin: est, workMin: work, steps: 1, sessionId: 'S1', project: 'test' });
    const track = {
      count: 2, ratio: 1.6, within: 1, enough: true, etaMin: 64,
      steps: [entry(3, 10, 20), entry(2, 10, 12), entry(1, 10, 5)],
      reminders: [{ at: T0 + 30 * MIN, sessionId: 'S1', project: 'test', kind: 'end-of-turn', reasons: ["The turn changed files but didn't update the checklist"] }],
    };
    handler = () => ({ ...VIEW, track, steps: VIEW.steps.map((st) => (st.n === 3 ? { ...st, trackMin: 32 } : st)) });
    view();
    await rows();
    const fig = screen.getByTestId('todo-track-eta');
    expect(fig.textContent).toBe("At Claude's track record: about 1 h 4 min (its estimates × 1.6)");
    expect(fig.getAttribute('title')).toContain("Claude's own figure above stays as it is");
    expect(screen.getAllByTestId('meter-eta')[0].textContent).toBe('About 45 min of work left'); // Claude's own, untouched
    const line = screen.getByTestId('todo-track');
    expect(line.textContent).toBe("Claude's last 2 timed steps took 1.6 times their estimates; 1 of 2 finished within their estimate · CodeWorks reminded Claude about its checklist once in this sessionshow all");
    expect(line.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('todo-track-detail')).toBeNull();
    fireEvent.click(line);
    expect(line.getAttribute('aria-expanded')).toBe('true');
    const items = screen.getAllByTestId('todo-track-step');
    expect(items.map((x) => x.textContent)).toEqual([
      `Step 3Estimated 10 min, took 20 min (2.0 times) · ${dayClock(T0 + 3 * MIN)} · test`,
      `Step 2Estimated 10 min, took 12 min (1.2 times) · ${dayClock(T0 + 2 * MIN)} · test`,
      `Older (not counted)Step 1Estimated 10 min, took 5 min (0.5 times) · ${dayClock(T0 + MIN)} · test`,
    ]);
    expect(screen.getAllByTestId('todo-track-reminder').map((x) => x.textContent)).toEqual([`${dayClock(T0 + 30 * MIN)} · At the end of a turn (sent back to update it): The turn changed files but didn't update the checklist`]);
    // A step still to come shows both figures in its ETA.
    fireEvent.click((await rows())[2]);
    expect(screen.getByTestId('todo-detail-eta').textContent).toBe("ETAStarts in under 1 min of work (by Claude's estimates), then takes about 20 min (Claude's estimate; at its track record: about 32 min)");
    fireEvent.click(line);
    expect(screen.queryByTestId('todo-track-detail')).toBeNull();
  });

  it('no track record yet: the line says so, the list says how a step gets in, and there is no second figure', async () => {
    view();
    await rows();
    expect(screen.queryByTestId('todo-track-eta')).toBeNull();
    const line = screen.getByTestId('todo-track');
    expect(line.textContent).toBe('No track record yet: it starts when Claude ticks a step that has an ETA lineshow all');
    fireEvent.click(line);
    expect(screen.getByTestId('todo-track-detail').textContent).toContain('None yet. A step counts once Claude ticks it, if it had an ETA line and CodeWorks saw it start.');
    expect(screen.getByTestId('todo-track-no-reminders').textContent).toBe('None.');
  });

  it('an empty answer ({}) is the empty state', async () => {
    handler = () => ({});
    view();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(calls).toEqual(['/api/sessions/S1/todo']);
    expect(screen.getAllByText('no checklist yet')).toHaveLength(2);
    expect(screen.getByText('Appears when Claude lists its steps')).toBeTruthy();
    expect(screen.getByText('Add PLAN.md to the project')).toBeTruthy();
    for (const id of ['todo-step', 'todo-help', 'todo-source', 'todo-quiet', 'meter-eta', 'todo-plan-item']) expect(screen.queryByTestId(id)).toBeNull();
  });

  it('the compact meter (Conversation window) is one line, cut short, with the whole text on hover', () => {
    render(fluent(createElement(TodoMeterBar, { title: 'Current task', m: VIEW.task as never, color: '#2563eb', compact: true })));
    const eta = screen.getByTestId('meter-eta');
    const line = eta.parentElement!;
    expect(line.textContent).toBe(`About 45 min of work left · By ${TASK_BASIS.slice(3)}`);
    expect(line.getAttribute('title')).toBe(line.textContent);
    expect(within(line).getByTestId('meter-basis').textContent).toBe(`By ${TASK_BASIS.slice(3)}`);
    cleanup();
    render(fluent(createElement(TodoMeterBar, { title: 'Whole plan', m: { done: 4, total: 4, percent: 100, eta: { minutes: 0, basis: 'all 4 items ticked' }, source: 'PLAN.md' }, color: '#16a34a', compact: true })));
    expect(screen.getByTestId('meter-eta').textContent).toBe('Done');
    expect(screen.getByTestId('meter-basis').textContent).toBe('All 4 items ticked');
    cleanup();
    render(fluent(createElement(TodoMeterBar, { title: 'Whole plan', m: null, color: '#16a34a', compact: true })));
    expect(screen.getByText('Add PLAN.md to the project')).toBeTruthy();
  });

  it('useTodo asks GET /api/sessions/:id/todo every 5 seconds', async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useTodo('S1'));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current?.steps).toHaveLength(4);
    expect(calls).toEqual(['/api/sessions/S1/todo']);
    await act(async () => { await vi.advanceTimersByTimeAsync(TODO_POLL_MS); });
    expect(calls).toEqual(['/api/sessions/S1/todo', '/api/sessions/S1/todo']);
  });
});
