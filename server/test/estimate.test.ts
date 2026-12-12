import { describe, it, expect } from 'vitest';
import {
  fmtMinutes, modelName, observePlan, observeSteps, overEstimate, planEta, planPace, startsIn, stepKeys, stepPace, stepTimes, taskEta, taskEtaHow,
  type EtaStep, type ListRecord, type PlanRecord,
} from '../src/lib/estimate.js';
import { ActivityClock, projectKey, sessionKey } from '../src/lib/activity.js';

const M = 60_000;
const DAY = 24 * 60;
const T0 = Date.UTC(2026, 9, 12, 14, 0); // 14:00 UTC
const at = (min: number) => T0 + min * M;
/** Every minute counts as work (the clock itself is tested in activity.test.ts). */
const wall = (from: number, to: number) => Math.max(0, to - from);
const list = (...s: Array<[string, boolean]>) => s.map(([key, done]) => ({ key, done }));
const st = (n: number, o: Partial<EtaStep> = {}): EtaStep => ({ n, done: false, current: false, estimateMin: null, workMin: null, waitsOnOwner: false, timed: false, ...o });
/** A done step with its work time; `timed: false` with work 0 is one ticked together with an earlier step. */
const done = (n: number, workMin: number | null, timed = workMin !== null) => st(n, { done: true, workMin, timed });
const cur = (n: number, o: Partial<EtaStep> = {}) => st(n, { current: true, workMin: 0, ...o });

describe('stepKeys', () => {
  it('keeps repeated steps apart', () => {
    expect(stepKeys(['a', 'b', 'a', 'a#2', 'a'])).toEqual(['a', 'b', 'a#2', 'a#2#2', 'a#3']);
    expect(stepKeys([])).toEqual([]);
  });
});

describe('observeSteps', () => {
  it('records first sightings, ticks and unticks; a list sharing no step is a new list', () => {
    let r = observeSteps(null, list(['a', true], ['b', false], ['c', false]), at(0));
    expect(r).toEqual({
      changed: true,
      rec: { firstSeen: at(0), steps: { a: { firstSeen: at(0), doneAt: null, before: true }, b: { firstSeen: at(0), doneAt: null, before: false }, c: { firstSeen: at(0), doneAt: null, before: false } } },
    });
    const same = observeSteps(r.rec, list(['a', true], ['b', false], ['c', false]), at(1));
    expect(same.changed).toBe(false);
    expect(same.rec).toBe(r.rec);
    r = observeSteps(r.rec, list(['a', true], ['b', true], ['c', false]), at(5));
    expect(r.changed).toBe(true);
    expect(r.rec.steps.b).toEqual({ firstSeen: at(0), doneAt: at(5), before: false });
    r = observeSteps(r.rec, list(['a', false], ['b', true], ['c', false]), at(6)); // untick a step that was ticked on arrival
    expect(r.rec.steps.a).toEqual({ firstSeen: at(0), doneAt: null, before: false });
    r = observeSteps(r.rec, list(['a', true], ['b', true], ['d', false]), at(7)); // tick a again, add d, c leaves the list
    expect(r.rec).toEqual({
      firstSeen: at(0),
      steps: { a: { firstSeen: at(0), doneAt: at(7), before: false }, b: { firstSeen: at(0), doneAt: at(5), before: false }, d: { firstSeen: at(7), doneAt: null, before: false } },
    });
    expect(observeSteps(r.rec, list(['a', true], ['b', true]), at(8)).changed).toBe(true); // d dropped
    expect(observeSteps(r.rec, list(['x', false]), at(9))).toEqual({ changed: true, rec: { firstSeen: at(9), steps: { x: { firstSeen: at(9), doneAt: null, before: false } } } });
  });

  it('a list written afresh for a new task is a new list, even when it shares a step with the old one', () => {
    let r = observeSteps(null, list(['Read the code', false], ['Fix it', false]), at(0));
    r = observeSteps(r.rec, list(['Read the code', true], ['Fix it', true]), at(30));
    // The next task's list: nothing ticked, and the old ticks are gone or unticked. Its first step starts now.
    const next = list(['Read the code', false], ['Add the route', false]);
    r = observeSteps(r.rec, next, at(60));
    expect(r).toEqual({ changed: true, rec: { firstSeen: at(60), steps: { 'Read the code': { firstSeen: at(60), doneAt: null, before: false }, 'Add the route': { firstSeen: at(60), doneAt: null, before: false } } } });
    expect(stepTimes(next, r.rec, wall, at(64))[0]).toEqual({ startedAt: at(60), finishedAt: null, workMin: 4, tickedWith: null });
    // Steps added to a list before anything is ticked keep the list (and its first step's start).
    const more = observeSteps(r.rec, list(['Read the code', false], ['Add the route', false], ['Test it', false]), at(62));
    expect(more.rec.firstSeen).toBe(at(60));
    expect(more.rec.steps['Read the code']).toEqual({ firstSeen: at(60), doneAt: null, before: false });
  });

  it('a step named like a built-in property is just a step', () => {
    const r = observeSteps(null, list(['constructor', false], ['__proto__', false]), at(0));
    const t = observeSteps(r.rec, list(['constructor', true], ['__proto__', false]), at(3));
    expect(t.rec.steps.constructor).toEqual({ firstSeen: at(0), doneAt: at(3), before: false });
    expect(Object.keys(JSON.parse(JSON.stringify(t.rec)).steps)).toEqual(['constructor', '__proto__']);
  });
});

describe('stepTimes', () => {
  /** A list seen at minute 0 with four open steps; step 1 ticked at 10, steps 2 and 3 together at 25. */
  function fourSteps(): { rec: ListRecord; steps: Array<{ key: string; done: boolean }> } {
    let rec = observeSteps(null, list(['s1', false], ['s2', false], ['s3', false], ['s4', false]), at(0)).rec;
    rec = observeSteps(rec, list(['s1', true], ['s2', false], ['s3', false], ['s4', false]), at(10)).rec;
    const steps = list(['s1', true], ['s2', true], ['s3', true], ['s4', false]);
    return { rec: observeSteps(rec, steps, at(25)).rec, steps };
  }

  it('times each step from the tick before it; steps ticked together get no time of their own', () => {
    const { rec, steps } = fourSteps();
    expect(stepTimes(steps, rec, wall, at(40))).toEqual([
      { startedAt: at(0), finishedAt: at(10), workMin: 10, tickedWith: null },
      { startedAt: at(10), finishedAt: at(25), workMin: 15, tickedWith: null },
      { startedAt: at(25), finishedAt: at(25), workMin: 0, tickedWith: 2 },
      { startedAt: at(25), finishedAt: null, workMin: 15, tickedWith: null }, // the current step, running since the last tick
    ]);
  });

  it('only the current step of the open ones is timed; steps ticked before CodeWorks saw them are not', () => {
    let rec = observeSteps(null, list(['s1', true], ['s2', false], ['s3', false]), at(0)).rec;
    expect(stepTimes(list(['s1', true], ['s2', false], ['s3', false]), rec, wall, at(7))).toEqual([
      { startedAt: null, finishedAt: null, workMin: null, tickedWith: null },
      { startedAt: at(0), finishedAt: null, workMin: 7, tickedWith: null },
      { startedAt: null, finishedAt: null, workMin: null, tickedWith: null },
    ]);
    // Claude adds a step it already did at 12: the current step starts after it.
    const steps = list(['s1', true], ['s1b', true], ['s2', false], ['s3', false]);
    rec = observeSteps(rec, steps, at(12)).rec;
    expect(stepTimes(steps, rec, wall, at(20)).map((t) => [t.startedAt, t.workMin])).toEqual([[null, null], [null, null], [at(12), 8], [null, null]]);
  });

  it('a step added after the list started starts no earlier than it was added', () => {
    let rec = observeSteps(null, list(['s1', false]), at(0)).rec;
    rec = observeSteps(rec, list(['s1', true]), at(10)).rec;
    rec = observeSteps(rec, list(['s1', true], ['s2', false]), at(15)).rec;
    expect(stepTimes(list(['s1', true], ['s2', false]), rec, wall, at(20))[1]).toEqual({ startedAt: at(15), finishedAt: null, workMin: 5, tickedWith: null });
  });

  it('ticks out of order use the last tick before each step', () => {
    let rec = observeSteps(null, list(['s1', false], ['s2', false], ['s3', false]), at(0)).rec;
    rec = observeSteps(rec, list(['s1', false], ['s2', true], ['s3', false]), at(10)).rec;
    rec = observeSteps(rec, list(['s1', true], ['s2', true], ['s3', false]), at(20)).rec;
    expect(stepTimes(list(['s1', true], ['s2', true], ['s3', false]), rec, wall, at(30))).toEqual([
      { startedAt: at(10), finishedAt: at(20), workMin: 10, tickedWith: null },
      { startedAt: at(0), finishedAt: at(10), workMin: 10, tickedWith: null },
      { startedAt: at(20), finishedAt: null, workMin: 10, tickedWith: null },
    ]);
  });

  it('times the open step being worked on when it is not the first open one (Claude\'s own to-do list)', () => {
    const steps = list(['s1', true], ['s2', false], ['s3', false]);
    let rec = observeSteps(null, list(['s1', false], ['s2', false], ['s3', false]), at(0)).rec;
    rec = observeSteps(rec, steps, at(10)).rec;
    expect(stepTimes(steps, rec, wall, at(25), 2)).toEqual([
      { startedAt: at(0), finishedAt: at(10), workMin: 10, tickedWith: null },
      { startedAt: null, finishedAt: null, workMin: null, tickedWith: null },
      { startedAt: at(10), finishedAt: null, workMin: 15, tickedWith: null },
    ]);
    expect(stepTimes(steps, rec, wall, at(25))[1]).toEqual({ startedAt: at(10), finishedAt: null, workMin: 15, tickedWith: null }); // default: the first open one
  });

  it('counts work time only: a step left overnight took the minutes Claude worked on it', () => {
    const c = new ActivityClock();
    const e = (min: number, kind: string) => c.note({ ts: at(min), session_id: 'A', project: 'demo', agent: 'main', kind, payload: {} });
    e(0, 'prompt'); e(30, 'stop'); // day 1: 09:00-09:30
    e(DAY, 'prompt'); e(DAY + 20, 'stop'); // day 2: 09:00-09:20
    let rec = observeSteps(null, list(['s1', false], ['s2', false]), at(0)).rec;
    rec = observeSteps(rec, list(['s1', true], ['s2', false]), at(30)).rec;
    rec = observeSteps(rec, list(['s1', true], ['s2', true]), at(DAY + 20)).rec;
    const work = (from: number, to: number) => c.workMs(sessionKey('A'), from, to, at(DAY + 21));
    expect(stepTimes(list(['s1', true], ['s2', true]), rec, work, at(DAY + 21)).map((t) => t.workMin)).toEqual([30, 20]);
  });
});

describe('stepPace', () => {
  it('averages the work time of the last (up to) five timed steps', () => {
    expect(stepPace([cur(1)])).toBeNull();
    expect(stepPace([done(1, null), cur(2)])).toBeNull(); // ticked before it was seen: not timed
    expect(stepPace([done(1, 10), done(2, 20), done(3, 30), cur(4)])).toEqual({ min: 20, count: 3 });
    expect(stepPace([done(1, 100), done(2, 10), done(3, 10), done(4, 10), done(5, 10), done(6, 10)])).toEqual({ min: 10, count: 5 });
    expect(stepPace([done(1, 0)])).toEqual({ min: 1, count: 1 });
  });

  it('spreads the work of steps ticked together over all of them', () => {
    expect(stepPace([done(1, 30), done(2, 0, false), done(3, 0, false), cur(4)])).toEqual({ min: 10, count: 3 });
    // The last five steps: 6, 5, and 2-4 (ticked together); step 1 is left out rather than splitting that group.
    expect(stepPace([done(1, 12), done(2, 30), done(3, 0, false), done(4, 0, false), done(5, 8), done(6, 9)])).toEqual({ min: 9, count: 5 });
    // A group bigger than five is taken whole.
    expect(stepPace([done(1, 70), ...[2, 3, 4, 5, 6, 7].map((n) => done(n, 0, false))])).toEqual({ min: 10, count: 7 });
  });
});

describe('taskEta', () => {
  it('all ticked, or everything left waits on the owner', () => {
    expect(taskEta([done(1, 10), done(2, 5), done(3, null)])).toEqual({ minutes: 0, basis: 'all 3 steps ticked' });
    expect(taskEta([done(1, 10), cur(2, { waitsOnOwner: true })])).toEqual({ minutes: null, basis: 'the 1 open step waits on you' });
    expect(taskEta([cur(1, { waitsOnOwner: true }), st(2, { waitsOnOwner: true })])).toEqual({ minutes: null, basis: 'the 2 open steps wait on you' });
    expect(taskEta([])).toEqual({ minutes: null, basis: '' });
  });

  it('says which steps have no ETA line while nothing has been timed', () => {
    expect(taskEta([cur(1)])).toEqual({ minutes: null, basis: 'the step left has no ETA line, and no step has been timed yet' });
    expect(taskEta([cur(1), st(2)])).toEqual({ minutes: null, basis: 'the 2 steps left have no ETA line, and no step has been timed yet' });
    expect(taskEta([cur(1, { estimateMin: 10 }), st(2)])).toEqual({ minutes: null, basis: '1 of the 2 steps left has no ETA line, and no step has been timed yet' });
    expect(taskEta([cur(1, { estimateMin: 10 }), st(2), st(3)])).toEqual({ minutes: null, basis: '2 of the 3 steps left have no ETA line, and no step has been timed yet' });
  });

  it("by Claude's estimates, less the current step's work so far", () => {
    expect(taskEta([done(1, 10), cur(2, { estimateMin: 20, workMin: 5 })])).toEqual({ minutes: 15, basis: "by Claude's estimate for the step left" });
    expect(taskEta([cur(1, { estimateMin: 20, workMin: 5 }), st(2, { estimateMin: 10 })])).toEqual({ minutes: 25, basis: "by Claude's estimates for the 2 steps left" });
  });

  it('at the pace of the last steps', () => {
    expect(taskEta([done(1, 25), cur(2, { workMin: 5 })])).toEqual({ minutes: 20, basis: '1 step left × about 25 min each, the pace of the last 1 step' });
    expect(taskEta([done(1, 20), done(2, 30), done(3, 25), cur(4), st(5)])).toEqual({ minutes: 50, basis: '2 steps left × about 25 min each, the pace of the last 3 steps' });
    expect(taskEta([done(1, 75), cur(2)])).toEqual({ minutes: 75, basis: '1 step left × about 1 h 15 min each, the pace of the last 1 step' });
  });

  it("mixes Claude's estimates with the pace", () => {
    expect(taskEta([done(1, 10), done(2, 14), cur(3, { estimateMin: 30, workMin: 10 }), st(4), st(5)])).toEqual({
      minutes: 44, basis: "Claude's estimates for 1 of the 3 steps left; the other 2 at the pace of the last 2 steps (about 12 min each)",
    });
    expect(taskEta([done(1, 9), cur(2, { estimateMin: 30 }), st(3)])).toEqual({
      minutes: 39, basis: "Claude's estimates for 1 of the 2 steps left; the other 1 at the pace of the last 1 step (about 9 min each)",
    });
  });

  it('says when the current step is past its estimate, and what waits on the owner', () => {
    expect(taskEta([done(1, 10), cur(2, { estimateMin: 10, workMin: 40 }), st(3, { estimateMin: 5 })])).toEqual({
      minutes: 5, basis: "by Claude's estimates for the 2 steps left; step 2 is past its estimate (40 min of work, estimated 10 min), so this may run longer",
    });
    // Only an overrun step left: never 0, which would read as done.
    expect(taskEta([cur(1, { estimateMin: 60, workMin: 125 })])).toEqual({
      minutes: 1, basis: "by Claude's estimate for the step left; step 1 is past its estimate (2 h 5 min of work, estimated 1 h), so this may run longer",
    });
    expect(taskEta([cur(1, { estimateMin: 10, workMin: 14 })]).basis).toBe("by Claude's estimate for the step left"); // within 5 min: not past it
    expect(taskEta([cur(1, { estimateMin: 10 }), st(2, { waitsOnOwner: true })])).toEqual({ minutes: 10, basis: "by Claude's estimate for the step left; 1 more waits on you (not counted)" });
    expect(taskEta([cur(1, { estimateMin: 10 }), st(2, { waitsOnOwner: true }), st(3, { waitsOnOwner: true, estimateMin: 99 })])).toEqual({
      minutes: 10, basis: "by Claude's estimate for the step left; 2 more wait on you (not counted)",
    });
    expect(taskEta([cur(1, { estimateMin: 10, workMin: 20 }), st(2, { waitsOnOwner: true })]).basis).toBe(
      "by Claude's estimate for the step left; step 1 is past its estimate (20 min of work, estimated 10 min), so this may run longer; 1 more waits on you (not counted)",
    );
    expect(taskEta([cur(1), st(2, { waitsOnOwner: true })])).toEqual({ minutes: null, basis: 'the step left has no ETA line, and no step has been timed yet; 1 more waits on you (not counted)' });
  });
});

describe('startsIn', () => {
  const steps = [done(1, 10), cur(2, { estimateMin: 20, workMin: 5 }), st(3, { estimateMin: 10 }), st(4, { estimateMin: 5 })];
  it("adds up what is left of the open steps before it", () => {
    expect(startsIn(steps, 3)).toEqual({ minutes: 15, basis: "by Claude's estimates" });
    expect(startsIn(steps, 4)).toEqual({ minutes: 25, basis: "by Claude's estimates" });
    expect(startsIn(steps, 2)).toEqual({ minutes: 0, basis: '' }); // the current step
    expect(startsIn(steps, 1)).toEqual({ minutes: null, basis: '' }); // done
    expect(startsIn(steps, 9)).toEqual({ minutes: null, basis: '' });
  });
  it('uses the recent pace for steps without an ETA line', () => {
    const s = [done(1, 12), cur(2, { workMin: 2 }), st(3, { estimateMin: 10 }), st(4)];
    expect(startsIn(s, 3)).toEqual({ minutes: 10, basis: 'at the recent pace' });
    expect(startsIn(s, 4)).toEqual({ minutes: 20, basis: "by Claude's estimates and the recent pace" });
  });
  it('a step listed before the one running (Claude\'s own to-do list) starts after it', () => {
    const s = [done(1, 10), st(2, { estimateMin: 5 }), cur(3, { estimateMin: 10, workMin: 4 }), st(4, { estimateMin: 5 })];
    expect(startsIn(s, 2)).toEqual({ minutes: 6, basis: "by Claude's estimates" });
    expect(startsIn(s, 4)).toEqual({ minutes: 11, basis: "by Claude's estimates" });
    expect(startsIn([done(1, 10), st(2, { estimateMin: 5 }), cur(3, { workMin: 4 })], 2)).toEqual({ minutes: 6, basis: 'at the recent pace' });
  });
  it('is unknown behind a step that waits on the owner or has no estimate', () => {
    expect(startsIn([cur(1, { estimateMin: 5 }), st(2, { waitsOnOwner: true }), st(3, { estimateMin: 5 })], 3)).toEqual({ minutes: null, basis: 'step 2 waits on you' });
    expect(startsIn([cur(1), st(2, { estimateMin: 5 })], 2)).toEqual({ minutes: null, basis: 'step 1 has no ETA line' });
  });
});

describe('observePlan', () => {
  const items = (...s: Array<[string, boolean]>) => list(...s);
  it('times only items seen open and then ticked', () => {
    let r = observePlan(null, items(['a', false], ['b', true], ['c', false]), at(0));
    expect(r).toEqual({ changed: true, rec: { open: { a: at(0), c: at(0) }, done: [] } });
    const arrived = observePlan(r.rec, items(['a', false], ['b', true], ['c', false], ['d', true]), at(5)); // d appears already ticked
    expect(arrived).toEqual({ changed: false, rec: r.rec });
    r = observePlan(r.rec, items(['a', true], ['b', true], ['c', false], ['d', true], ['e', false]), at(30));
    expect(r.rec).toEqual({ open: { c: at(0), e: at(30) }, done: [{ key: 'a', at: at(30), since: at(0) }] });
    r = observePlan(r.rec, items(['a', false], ['b', true], ['d', true], ['e', false]), at(40)); // a unticked, c removed
    expect(r).toEqual({ changed: true, rec: { open: { a: at(40), e: at(30) }, done: [{ key: 'a', at: at(30), since: at(0) }] } });
  });

  it('keeps the last 30 completions', () => {
    let rec: PlanRecord | null = null;
    for (let i = 0; i < 40; i++) {
      rec = observePlan(rec, items([`i${i}`, false]), at(i * 10)).rec;
      rec = observePlan(rec, items([`i${i}`, true]), at(i * 10 + 5)).rec;
    }
    expect(rec!.done).toHaveLength(30);
    expect(rec!.done[0]).toEqual({ key: 'i10', at: at(105), since: at(100) });
  });
});

describe('planPace', () => {
  it('work time per item over the last (up to) 8 completions', () => {
    expect(planPace({ open: {}, done: [] }, wall)).toBeNull();
    expect(planPace({ open: {}, done: [{ key: 'a', at: at(60), since: at(0) }] }, wall)).toEqual({ min: 60, count: 1 });
    // 10 completions 10 min apart: the last 8, from the completion before them.
    const done = Array.from({ length: 10 }, (_, i) => ({ key: `k${i}`, at: at((i + 1) * 10), since: at(0) }));
    expect(planPace({ open: {}, done }, wall)).toEqual({ min: 10, count: 8 });
    expect(planPace({ open: {}, done: [done[3], done[1], done[2]] }, wall)).toEqual({ min: 13, count: 3 }); // sorted by time: from since 0 to 40
    // No work recorded in between (an edit by hand while nobody worked): no pace.
    expect(planPace({ open: {}, done: [{ key: 'a', at: at(60), since: at(0) }] }, () => 0)).toBeNull();
  });
});

describe('planEta', () => {
  const item = (o: Partial<{ done: boolean; estimateMin: number | null; waitsOnOwner: boolean }> = {}) => ({ done: false, estimateMin: null, waitsOnOwner: false, ...o });
  const PACE = '(work time of all sessions on this project)';
  it('every basis', () => {
    expect(planEta([item({ done: true }), item({ done: true }), item({ done: true })], null)).toEqual({ minutes: 0, basis: 'all 3 items ticked' });
    expect(planEta([item({ done: true }), item({ waitsOnOwner: true })], null)).toEqual({ minutes: null, basis: 'the 1 open item waits on you' });
    expect(planEta([item({ waitsOnOwner: true }), item({ waitsOnOwner: true })], null)).toEqual({ minutes: null, basis: 'the 2 open items wait on you' });
    expect(planEta([item({ done: true }), item()], null)).toEqual({ minutes: null, basis: 'the open item has no ETA line, and no item has been timed yet' });
    expect(planEta([item(), item()], null)).toEqual({ minutes: null, basis: 'the 2 open items have no ETA line, and no item has been timed yet' });
    expect(planEta([item({ estimateMin: 30 }), item()], null)).toEqual({ minutes: null, basis: '1 of the 2 open items has no ETA line, and no item has been timed yet' });
    expect(planEta([item({ estimateMin: 30 }), item(), item()], null)).toEqual({ minutes: null, basis: '2 of the 3 open items have no ETA line, and no item has been timed yet' });
    expect(planEta([item({ estimateMin: 30 })], null)).toEqual({ minutes: 30, basis: "by Claude's estimate for the open item" });
    expect(planEta([item({ estimateMin: 30 }), item({ estimateMin: 90 })], null)).toEqual({ minutes: 120, basis: "by Claude's estimates for the 2 open items" });
    expect(planEta([item(), item()], { min: 25, count: 4 })).toEqual({ minutes: 50, basis: `2 open items × about 25 min each, the pace of the last 4 items finished ${PACE}` });
    expect(planEta([item()], { min: 25, count: 1 })).toEqual({ minutes: 25, basis: `1 open item × about 25 min each, the pace of the last 1 item finished ${PACE}` });
    expect(planEta([item({ estimateMin: 30 }), item(), item()], { min: 25, count: 4 })).toEqual({
      minutes: 80, basis: `Claude's estimates for 1 of the 3 open items; the other 2 at the pace of the last 4 items finished ${PACE} (about 25 min each)`,
    });
    expect(planEta([item({ estimateMin: 30 }), item({ waitsOnOwner: true })], null)).toEqual({ minutes: 30, basis: "by Claude's estimate for the open item; 1 more waits on you (not counted)" });
  });

  it('regression (the Whole plan ETA stuck at about 12 h for days): items appended already ticked are never a pace', () => {
    // PLAN.md as in this repo: about a hundred ticked items and 2 open ones (the e2e retirement and the phone pairing).
    // Each day Claude appends finished work as ticked items. The old meter stamped every new tick with the time it was
    // seen and averaged the gaps, nights included, so with 2 items open it showed about 12 h, day after day.
    const ticked = Array.from({ length: 100 }, (_, i): [string, boolean] => [`done ${i}`, true]);
    const open: Array<[string, boolean]> = [['End-to-end tests rewritten for 2.0', false], ['First pairing of a real phone', false]];
    const clock = new ActivityClock();
    let rec = observePlan(null, list(...ticked, ...open), at(0)).rec;
    for (let d = 0; d < 3; d++) {
      for (const [h, len] of [[1, 120], [5, 180], [12, 90]]) { // sessions working on the project at 15:00, 19:00 and 02:00 UTC
        const start = d * DAY + h * 60;
        clock.note({ ts: at(start), session_id: `s${d}${h}`, project: 'webapp', agent: 'main', kind: 'prompt', payload: {} });
        clock.note({ ts: at(start + len), session_id: `s${d}${h}`, project: 'webapp', agent: 'main', kind: 'stop', payload: {} });
        ticked.push([`day ${d} at ${h}`, true], [`day ${d} at ${h}, part 2`, true]);
        rec = observePlan(rec, list(...ticked, ...open), at(start + len)).rec;
      }
    }
    expect(rec.done).toEqual([]);
    expect(Object.keys(rec.open)).toEqual(open.map(([k]) => k));
    const pace = planPace(rec, (from, to) => clock.workMs(projectKey('webapp'), from, to, at(3 * DAY)));
    expect(pace).toBeNull();
    const items = [...ticked, ...open].map(([, isDone]) => ({ done: isDone, estimateMin: null as number | null, waitsOnOwner: false }));
    expect(planEta(items, pace)).toEqual({ minutes: null, basis: 'the 2 open items have no ETA line, and no item has been timed yet' });
    // With the lines Claude now writes, the estimate is his, and the item that waits on the owner is left out.
    items[items.length - 2].estimateMin = 45;
    items[items.length - 1].waitsOnOwner = true;
    expect(planEta(items, pace)).toEqual({ minutes: 45, basis: "by Claude's estimate for the open item; 1 more waits on you (not counted)" });
  });

  it('an item seen open and ticked a day later took the work time between, not the night', () => {
    const clock = new ActivityClock();
    const e = (min: number, kind: string) => clock.note({ ts: at(min), session_id: 'A', project: 'webapp', agent: 'main', kind, payload: {} });
    let rec = observePlan(null, list(['a', false], ['b', false], ['c', false]), at(0)).rec;
    e(0, 'prompt'); e(20, 'post_tool_use'); e(40, 'stop'); e(DAY, 'prompt'); e(DAY + 20, 'stop');
    rec = observePlan(rec, list(['a', true], ['b', false], ['c', false]), at(DAY + 20)).rec;
    const pace = planPace(rec, (from, to) => clock.workMs(projectKey('webapp'), from, to, at(DAY + 30)));
    expect(pace).toEqual({ min: 60, count: 1 });
    expect(planEta([{ done: true, estimateMin: null, waitsOnOwner: false }, ...[1, 2].map(() => ({ done: false, estimateMin: null, waitsOnOwner: false }))], pace)).toEqual({
      minutes: 120, basis: '2 open items × about 1 h each, the pace of the last 1 item finished (work time of all sessions on this project)',
    });
  });
});

describe('small helpers', () => {
  it('overEstimate: more than 5 min, or half the estimate, over it', () => {
    expect(overEstimate(15, 10)).toBe(false);
    expect(overEstimate(16, 10)).toBe(true);
    expect(overEstimate(30, 20)).toBe(false);
    expect(overEstimate(31, 20)).toBe(true);
    expect(overEstimate(90, 60)).toBe(false);
    expect(overEstimate(91, 60)).toBe(true);
  });
  it('fmtMinutes', () => {
    expect([0, 1, 25, 59, 60, 65, 125, 59.6, 960].map(fmtMinutes)).toEqual(['0 min', '1 min', '25 min', '59 min', '1 h', '1 h 5 min', '2 h 5 min', '1 h', '16 h']);
  });
  it('modelName', () => {
    expect(['claude-opus-5-5', 'sonnet', 'claude-haiku-4-5-20251001', 'Fable', 'OPUS', 'inherit', '', undefined].map((m) => modelName(m))).toEqual(['Opus', 'Sonnet', 'Haiku', 'Fable', 'Opus', '', '', '']);
  });
});

// The status line's few words for how taskEta's number was worked out ('Step 3 of 7 · about 25 min left (by Claude's estimates)').
describe('taskEtaHow', () => {
  it("by Claude's estimates, at the recent pace, or both, as taskEta counts them", () => {
    expect(taskEtaHow([done(1, 10), cur(2, { estimateMin: 20, workMin: 5 })])).toBe("by Claude's estimates");
    expect(taskEtaHow([done(1, 25), cur(2, { workMin: 5 })])).toBe('at the recent pace');
    expect(taskEtaHow([done(1, 10), done(2, 14), cur(3, { estimateMin: 30, workMin: 10 }), st(4), st(5)])).toBe("by Claude's estimates and the recent pace");
  });
  it("'' when taskEta has no number: a step with no ETA line and no pace, everything left waits on the owner, or all ticked", () => {
    expect(taskEtaHow([cur(1, { estimateMin: 10 }), st(2)])).toBe('');
    expect(taskEtaHow([done(1, 10), cur(2, { waitsOnOwner: true })])).toBe('');
    expect(taskEtaHow([done(1, 10), done(2, 5)])).toBe('');
    expect(taskEtaHow([])).toBe('');
  });
  it('steps that wait on the owner are left out, as taskEta leaves them out', () => {
    expect(taskEtaHow([cur(1, { estimateMin: 10 }), st(2, { waitsOnOwner: true })])).toBe("by Claude's estimates");
  });
});
