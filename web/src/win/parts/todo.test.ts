import { describe, it, expect } from 'vitest';
import {
  capital, chipText, clock, currentStep, dayClock, etaLine, etaText, fmtMin, helperText, howText, normalizeTodo, reminderText, trackEntryText,
  trackEtaBasis, trackEtaText, trackLine, whenText, whoLines,
  type TodoHelper, type TodoStep, type TrackView,
} from './todo';
import { PROFILE } from '../../profile';

const MIN = 60_000;
const T0 = new Date(2026, 9, 12, 13, 0).getTime();
const step = (over: Partial<TodoStep>): TodoStep => ({
  n: 2, text: 'Build the window', state: 'later', claude: { when: '', how: '', who: '', eta: '' }, estimateMin: null, waitsOnOwner: false,
  startedAt: null, finishedAt: null, workMin: null, tickedWith: null, over: false, startsInMin: null, startsInBasis: '', helpers: [], trackMin: null, ...over,
});
const NO_TRACK: TrackView = { count: 0, ratio: null, within: 0, enough: false, etaMin: null, steps: [], reminders: [] };
const helper = (over: Partial<TodoHelper>): TodoHelper => ({ id: 'a1', type: 'general-purpose', description: '', model: '', startedAt: T0, stoppedAt: null, ...over });

describe('To-do & plan words', () => {
  it('minutes in plain words, 0 said as "under 1 min"', () => {
    expect(fmtMin(0)).toBe('under 1 min');
    expect(fmtMin(0.4)).toBe('under 1 min');
    expect(fmtMin(-3)).toBe('under 1 min');
    expect(fmtMin(Number.NaN)).toBe('under 1 min');
    expect(fmtMin(1)).toBe('1 min');
    expect(fmtMin(25)).toBe('25 min');
    expect(fmtMin(59.6)).toBe('1 h');
    expect(fmtMin(60)).toBe('1 h');
    expect(fmtMin(65)).toBe('1 h 5 min');
    expect(fmtMin(750)).toBe('12 h 30 min');
  });

  it('clock is the browser\'s hours and minutes', () => {
    expect(clock(T0)).toBe(new Date(T0).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    expect(clock(T0)).toMatch(/\d{2}.\d{2}/);
  });

  it('the meter\'s ETA line: no estimate yet, done, or the work left', () => {
    expect(etaLine(null)).toBe('No estimate yet');
    expect(etaLine({ minutes: null, basis: 'the 2 steps left have no ETA line, and no step has been timed yet' })).toBe('No estimate yet');
    expect(etaLine({ minutes: 0, basis: 'all 4 steps ticked' })).toBe('Done');
    // 0 while a step is still open (it ran past its estimate, or it waits on the owner) is not "Done".
    expect(etaLine({ minutes: 0, basis: "by Claude's estimate for the step left" }, 1)).toBe('Under 1 min of work left');
    expect(etaLine({ minutes: 50, basis: '' }, 2)).toBe('About 50 min of work left');
    expect(etaLine({ minutes: 130, basis: '' }, 2)).toBe('About 2 h 10 min of work left');
    expect(capital("by Claude's estimates for the 2 steps left")).toBe("By Claude's estimates for the 2 steps left");
    expect(capital('')).toBe('');
  });

  it('the step chip for every state, with "running 40 min (estimated 10)" for a step past its estimate', () => {
    expect(chipText(step({ state: 'done', finishedAt: T0 + 20 * MIN }))).toBe(`done ${clock(T0 + 20 * MIN)}`);
    expect(chipText(step({ state: 'done' }))).toBe('done');
    expect(chipText(step({ state: 'running', workMin: 40, estimateMin: 10, over: true }))).toBe('running 40 min (estimated 10)');
    expect(chipText(step({ state: 'running', workMin: 75, estimateMin: 30 }))).toBe('running 1 h 15 min (estimated 30 min)');
    expect(chipText(step({ state: 'running', workMin: 20, estimateMin: 90 }))).toBe('running 20 min (estimated 1 h 30 min)');
    expect(chipText(step({ state: 'running', workMin: 0, estimateMin: 10 }))).toBe('running under 1 min (estimated 10 min)');
    expect(chipText(step({ state: 'running', workMin: 12 }))).toBe('running 12 min');
    expect(chipText(step({ state: 'running', estimateMin: 10 }))).toBe('running (estimated 10 min)');
    expect(chipText(step({ state: 'running' }))).toBe('running');
    expect(chipText(step({ state: 'waiting', workMin: 12 }))).toBe('on hold, needs you · 12 min so far');
    expect(chipText(step({ state: 'paused', workMin: 7 }))).toBe('paused · 7 min so far');
    expect(chipText(step({ state: 'paused', workMin: 0 }))).toBe('up next');
    // Later steps: next (right after the current one), when it should start, how long it should take.
    expect(chipText(step({ n: 3, startsInMin: 10, estimateMin: 5 }), 2)).toBe('next · in about 10 min · takes 5 min');
    expect(chipText(step({ n: 3, startsInMin: 0, estimateMin: 5 }), 2)).toBe('next · in under 1 min · takes 5 min');
    expect(chipText(step({ n: 5, startsInMin: 95, estimateMin: 20 }), 2)).toBe('in about 1 h 35 min · takes 20 min');
    expect(chipText(step({ n: 5 }), 2)).toBe('');
    expect(chipText(step({ n: 3, waitsOnOwner: true, startsInMin: 10 }), 2)).toBe('next · waits on you · in about 10 min');
  });

  it('When: done (with the time, or ticked together), running, on hold, paused, and where a later step falls', () => {
    expect(whenText(step({ state: 'done', finishedAt: T0 }))).toBe(`Done at ${clock(T0)}`);
    expect(whenText(step({ n: 3, state: 'done', finishedAt: T0, tickedWith: 2 }))).toBe(`Done at ${clock(T0)} (ticked together with step 2)`);
    expect(whenText(step({ state: 'done' }))).toBe('Done (it was already ticked when CodeWorks first saw the list)');
    expect(whenText(step({ state: 'running', startedAt: T0 }))).toBe(`Running now, since ${clock(T0)}`);
    expect(whenText(step({ state: 'running' }))).toBe('Running now');
    expect(whenText(step({ state: 'waiting' }))).toBe('On hold: Claude is waiting for your answer (see the Conversation window)');
    expect(whenText(step({ state: 'paused' }))).toBe("Up next, when Claude works again (it isn't working right now)");
    expect(whenText(step({ n: 3 }), 2)).toBe('Next, after step 2');
    expect(whenText(step({ n: 1 }), null)).toBe('First');
    expect(whenText(step({ n: 5 }), 2)).toBe('After step 4');
  });

  it('How: Claude\'s How line, or why there is none', () => {
    expect(howText(step({ claude: { when: '', how: 'a bash script scripts/cleanup.sh, run by cron every night at 02:00', who: '', eta: '' } })))
      .toBe('a bash script scripts/cleanup.sh, run by cron every night at 02:00');
    expect(howText(step({}))).toBe("Claude didn't say how (no How line for this step).");
    expect(howText(step({}), 'step checklist')).toBe("Claude didn't say how (no How line for this step).");
    expect(howText(step({}), "Claude's to-do list")).toBe("Claude's own to-do list has no details; the step checklist file has them.");
  });

  it('Who: the helpers CodeWorks saw (from the hooks), then Claude\'s own plan line', () => {
    expect(helperText(helper({ model: 'Opus', description: 'build the route' }), T0 + 12 * MIN)).toBe('An Opus helper (general-purpose): "build the route", running 12 min');
    expect(helperText(helper({ type: 'Explore', stoppedAt: T0 + 3 * MIN }), T0 + 60 * MIN)).toBe('A helper (Explore), took 3 min');
    expect(helperText(helper({ model: 'Haiku', type: 'Explore', stoppedAt: T0 + 20_000 }), T0)).toBe('A Haiku helper (Explore), took under 1 min');
    expect(helperText(helper({ type: '', startedAt: 0 }), T0)).toBe('A helper');
    // Closed out at a turn's end because its own stopped signal never came: no "took", since when it really ended isn't known.
    expect(helperText(helper({ model: 'Opus', description: 'build the route', stoppedAt: T0 + 30 * MIN, noStopSignal: true }), T0 + 60 * MIN))
      .toBe(`An Opus helper (general-purpose): "build the route", ended by ${clock(T0 + 30 * MIN)} at the latest (no stop signal seen)`);

    const opus = helper({ model: 'Opus', description: 'build the route' });
    const explore = helper({ id: 'a2', type: 'Explore', stoppedAt: T0 + 3 * MIN });
    expect(whoLines(step({ state: 'running', helpers: [opus] }), T0 + 12 * MIN)).toEqual(['Claude, with a helper:', 'An Opus helper (general-purpose): "build the route", running 12 min']);
    expect(whoLines(step({ state: 'done', finishedAt: T0 + 30 * MIN, helpers: [opus, explore], claude: { when: '', how: '', who: 'Claude, with an Opus subagent writing its tests', eta: '' } }), T0 + 12 * MIN))
      .toEqual(['Claude, with 2 helpers:', 'An Opus helper (general-purpose): "build the route", running 12 min', 'A helper (Explore), took 3 min', "Claude's plan: Claude, with an Opus subagent writing its tests"]);
    expect(whoLines(step({ state: 'done', finishedAt: T0 }), T0)).toEqual(['Claude itself (no helper ran during this step)']);
    // Ticked before CodeWorks saw it run: CodeWorks can't say who did it.
    expect(whoLines(step({ state: 'done' }), T0)).toEqual(["Not recorded (CodeWorks didn't see this step run)"]);
    // Ticked together with step 2: its helpers (if any) show under step 2.
    expect(whoLines(step({ n: 3, state: 'done', finishedAt: T0, workMin: 0, tickedWith: 2, claude: { when: '', how: '', who: 'Claude', eta: '' } }), T0))
      .toEqual(['See step 2: they were ticked together, so CodeWorks saw them run as one', "Claude's plan: Claude"]);
    for (const state of ['running', 'waiting', 'paused'] as const) expect(whoLines(step({ state }), T0)).toEqual(['Claude itself so far (no helper started during this step)']);
    expect(whoLines(step({ claude: { when: '', how: '', who: 'the owner', eta: '' } }), T0)).toEqual(['Not started yet', "Claude's plan: the owner"]);
  });

  it('ETA: how long a done step took, the current step against its estimate, when a later step starts', () => {
    expect(etaText(step({ state: 'done', estimateMin: 10, startedAt: T0, finishedAt: T0 + 14 * MIN, workMin: 12 })))
      .toBe(`Took 12 min of work (estimated 10 min), ${clock(T0)} to ${clock(T0 + 14 * MIN)}`);
    expect(etaText(step({ state: 'done', startedAt: T0, finishedAt: T0 + 14 * MIN, workMin: 12 })))
      .toBe(`Took 12 min of work (no estimate was written), ${clock(T0)} to ${clock(T0 + 14 * MIN)}`);
    expect(etaText(step({ state: 'done', estimateMin: 10 }))).toBe('Not timed: it was ticked before CodeWorks saw it start');
    // Ticked together with step 2: no time of its own (never "Took under 1 min").
    expect(etaText(step({ n: 3, state: 'done', estimateMin: 10, startedAt: T0, finishedAt: T0, workMin: 0, tickedWith: 2 })))
      .toBe("Estimated 10 min; its work is counted in step 2's time, since they were ticked together");
    expect(etaText(step({ n: 3, state: 'done', startedAt: T0, finishedAt: T0, workMin: 0, tickedWith: 2 })))
      .toBe("Its work is counted in step 2's time, since they were ticked together");

    expect(etaText(step({ state: 'running', estimateMin: 10, workMin: 40, startedAt: T0, over: true })))
      .toBe(`Estimated 10 min (Claude's estimate) · 40 min of work so far since ${clock(T0)} · running past its estimate`);
    expect(etaText(step({ state: 'paused', workMin: 5, startedAt: T0 }))).toBe(`No estimate written · 5 min of work so far since ${clock(T0)}`);
    expect(etaText(step({ state: 'waiting', estimateMin: 10, workMin: 0, startedAt: T0 }))).toBe(`Estimated 10 min (Claude's estimate) · under 1 min of work so far since ${clock(T0)}`);
    expect(etaText(step({ state: 'running', estimateMin: 10 }))).toBe("Estimated 10 min (Claude's estimate)");

    expect(etaText(step({ n: 3, startsInMin: 25, startsInBasis: "by Claude's estimates", estimateMin: 20 })))
      .toBe("Starts in about 25 min of work (by Claude's estimates), then takes about 20 min (Claude's estimate)");
    expect(etaText(step({ n: 3, startsInMin: 0, startsInBasis: "by Claude's estimates", estimateMin: 20 })))
      .toBe("Starts in under 1 min of work (by Claude's estimates), then takes about 20 min (Claude's estimate)");
    expect(etaText(step({ n: 4, startsInBasis: 'step 3 has no ETA line' }))).toBe('Start time unknown (step 3 has no ETA line); no estimate for the step itself yet');
    expect(etaText(step({ n: 4, startsInMin: 40, startsInBasis: 'at the recent pace' }))).toBe('Starts in about 40 min of work (at the recent pace); no estimate for the step itself yet');

    // An ETA line with no length of time in it is not "no estimate written".
    const soon = { when: '', how: '', who: '', eta: 'soon' };
    expect(etaText(step({ state: 'running', claude: soon, workMin: 3, startedAt: T0 }))).toBe(`No time in Claude's ETA line ("soon") · 3 min of work so far since ${clock(T0)}`);
    expect(etaText(step({ claude: soon, startsInMin: 10, startsInBasis: 'at the recent pace' }))).toBe('Starts in about 10 min of work (at the recent pace); its ETA line, "soon", has no time in it');
    expect(etaText(step({ state: 'done', claude: soon, startedAt: T0, finishedAt: T0 + MIN, workMin: 1 }))).toBe(`Took 1 min of work (its ETA line, "soon", has no time in it), ${clock(T0)} to ${clock(T0 + MIN)}`);
  });

  it('the current step is the one running, on hold or paused', () => {
    expect(currentStep([step({ n: 1, state: 'done' }), step({ n: 2, state: 'paused' }), step({ n: 3 })])).toBe(2);
    expect(currentStep([step({ n: 1, state: 'done' }), step({ n: 2, state: 'waiting' })])).toBe(2);
    expect(currentStep([step({ n: 1, state: 'done' })])).toBeNull();
    expect(currentStep([])).toBeNull();
  });
});

describe('normalizeTodo', () => {
  it('an empty or broken answer is the empty view', () => {
    const empty = { now: T0, source: null, file: null, changedAt: null, quietMin: null, task: null, steps: [], plan: null, track: NO_TRACK };
    expect(normalizeTodo({}, T0)).toEqual(empty);
    expect(normalizeTodo(null, T0)).toEqual(empty);
    expect(normalizeTodo('Unknown session', T0)).toEqual(empty);
    expect(normalizeTodo({ source: 'something else', steps: 'x', plan: 3, task: [] }, T0)).toEqual(empty);
  });

  it('fills in what a step, meter or plan item leaves out', () => {
    const v = normalizeTodo({
      now: T0 + MIN, source: 'step checklist', file: '/p/.codeworks/task-1.md', changedAt: T0, quietMin: 3,
      task: { done: 1, total: 2, percent: 50, eta: { minutes: 10 } },
      steps: [{ text: 'a', state: 'done' }, 'junk', { n: 7, text: 'b', state: 'sideways', helpers: [{ id: 'x', model: 'Opus' }, 5, { id: 'y', stoppedAt: T0, noStopSignal: true }, { id: 'z', noStopSignal: 'yes' }] }],
      plan: { done: 1, total: 3, percent: 33, file: '/p/PLAN.md', open: [{ text: 'c', claude: { who: 'the owner' }, waitsOnOwner: true }] },
    }, T0);
    expect(v.now).toBe(T0 + MIN);
    expect(v.task).toEqual({ done: 1, total: 2, percent: 50, eta: { minutes: 10, basis: '' }, source: '' });
    expect(v.steps).toHaveLength(2);
    expect(v.steps[0]).toEqual({
      n: 1, text: 'a', state: 'done', claude: { when: '', how: '', who: '', eta: '' }, estimateMin: null, waitsOnOwner: false,
      startedAt: null, finishedAt: null, workMin: null, tickedWith: null, over: false, startsInMin: null, startsInBasis: '', helpers: [], trackMin: null,
    });
    expect(v.steps[1].n).toBe(7);
    expect(v.steps[1].state).toBe('later');
    expect(v.steps[1].helpers).toEqual([
      { id: 'x', type: '', description: '', model: 'Opus', startedAt: 0, stoppedAt: null },
      { id: 'y', type: '', description: '', model: '', startedAt: 0, stoppedAt: T0, noStopSignal: true },
      { id: 'z', type: '', description: '', model: '', startedAt: 0, stoppedAt: null },
    ]);
    expect(v.plan).toEqual({
      done: 1, total: 3, percent: 33, eta: { minutes: null, basis: '' }, source: '', file: '/p/PLAN.md', sections: [],
      open: [{ n: 1, text: 'c', section: undefined, claude: { when: '', how: '', who: 'the owner', eta: '' }, estimateMin: null, waitsOnOwner: true }],
    });
  });
});

// Home edition only: the clean profile names no old flag (legacyOwnerFields: null), so there is nothing to read.
describe.skipIf(!PROFILE.legacyOwnerFields)('normalizeTodo: the old step flag an older server still sends (profile legacyOwnerFields)', () => {
  it('reads it as waitsOnOwner on a step and an open plan item, and the new name still works', () => {
    const old = PROFILE.legacyOwnerFields!;
    expect(old).toBeTruthy();
    const v = normalizeTodo({
      steps: [{ text: 'a', [old.waits]: true }, { text: 'b', waitsOnOwner: true }, { text: 'c', [old.waits]: false }],
      plan: { done: 0, total: 1, percent: 0, file: '/p/PLAN.md', open: [{ text: 'd', [old.waits]: true }] },
    }, T0);
    expect(v.steps.map((x) => x.waitsOnOwner)).toEqual([true, true, false]);
    expect(v.plan!.open[0].waitsOnOwner).toBe(true);
  });
});

describe("Claude's track record", () => {
  const entry = { id: 'l|a', at: T0, text: 'Build the route', estimateMin: 10, workMin: 16, steps: 1, sessionId: 'S1', project: 'test' };
  const reminder = { at: T0, sessionId: 'S1', project: 'test', kind: 'mid-turn' as const, reasons: ["The checklist hadn't changed for 12 min of work (1 of 3 steps ticked)"] };
  const track = (over: Partial<TrackView>): TrackView => ({ ...NO_TRACK, ...over });

  it('the line under the meter: none yet, one step, many, and the reminders of this session', () => {
    expect(trackLine(NO_TRACK)).toBe('No track record yet: it starts when Claude ticks a step that has an ETA line');
    expect(trackLine(track({ count: 1, ratio: 1.6, within: 0 }))).toBe("Claude's last timed step took 1.6 times its estimate; it ran over it");
    expect(trackLine(track({ count: 1, ratio: 0.8, within: 1 }))).toBe("Claude's last timed step took 0.8 times its estimate; it finished within it");
    expect(trackLine(track({ count: 20, ratio: 1.6, within: 7 }))).toBe("Claude's last 20 timed steps took 1.6 times their estimates; 7 of 20 finished within their estimate");
    expect(trackLine(track({ count: 20, ratio: 1, within: 12 }))).toContain('took 1.0 times their estimates');
    expect(trackLine(track({ count: 3, ratio: 1.2, within: 2, reminders: [reminder] }))).toBe("Claude's last 3 timed steps took 1.2 times their estimates; 2 of 3 finished within their estimate · CodeWorks reminded Claude about its checklist once in this session");
    expect(trackLine(track({ reminders: [reminder, reminder] }))).toContain('No track record yet: it starts when Claude ticks a step that has an ETA line · CodeWorks reminded Claude about its checklist 2 times in this session');
  });

  it("the second figure is labelled as the track record's, only with enough timed steps behind it, and says how it was worked out", () => {
    expect(trackEtaText(track({ count: 4, ratio: 1.5, etaMin: null }))).toBe('');
    expect(trackEtaText(track({ count: 20, ratio: 1.6, enough: true, etaMin: null }))).toBe(''); // a step left has no estimate
    expect(trackEtaText(track({ count: 20, ratio: 1.6, enough: true, etaMin: 16 }))).toBe("At Claude's track record: about 16 min (its estimates × 1.6)");
    expect(trackEtaBasis(track({ count: 20, ratio: 1.6 }))).toBe("Claude's estimates for the steps left × 1.6, since its last 20 timed steps took 1.6 times their estimates. Claude's own figure above stays as it is.");
    expect(trackEtaBasis(NO_TRACK)).toBe('');
  });

  it("a step's ETA keeps Claude's estimate and adds the track record's beside it", () => {
    expect(etaText(step({ state: 'running', estimateMin: 10, workMin: 4, startedAt: T0, trackMin: 16 }))).toBe(`Estimated 10 min (Claude's estimate) · at Claude's track record: about 16 min · 4 min of work so far since ${clock(T0)}`);
    expect(etaText(step({ state: 'later', estimateMin: 10, startsInMin: 5, startsInBasis: "by Claude's estimates", trackMin: 16 })))
      .toBe("Starts in about 5 min of work (by Claude's estimates), then takes about 10 min (Claude's estimate; at its track record: about 16 min)");
    expect(etaText(step({ state: 'later', estimateMin: 10, startsInMin: 5, startsInBasis: "by Claude's estimates" }))).toBe("Starts in about 5 min of work (by Claude's estimates), then takes about 10 min (Claude's estimate)");
  });

  it('the full list: each timed step and each reminder in plain words', () => {
    expect(trackEntryText(entry)).toBe(`Estimated 10 min, took 16 min (1.6 times) · ${dayClock(T0)} · test`);
    expect(trackEntryText({ ...entry, steps: 3, workMin: 0, project: '' })).toBe(`Estimated 10 min, took under 1 min (0.0 times), with 2 more steps ticked together · ${dayClock(T0)}`);
    expect(reminderText(reminder)).toBe(`${dayClock(T0)} · During a turn: The checklist hadn't changed for 12 min of work (1 of 3 steps ticked)`);
    expect(reminderText({ ...reminder, kind: 'end-of-turn', reasons: [] })).toBe(`${dayClock(T0)} · At the end of a turn (sent back to update it)`);
  });

  it('normalizeTodo keeps a well-formed record and drops the rest', () => {
    const v = normalizeTodo({ track: { count: 2, ratio: 1.3, within: 1, enough: true, etaMin: 12, steps: [entry, { id: 'x' }, 'junk'], reminders: [reminder, { at: 1, kind: 'odd' }] } }, T0);
    expect(v.track).toEqual({ count: 2, ratio: 1.3, within: 1, enough: true, etaMin: 12, steps: [entry], reminders: [reminder] });
    expect(normalizeTodo({ track: { enough: true } }, T0).track.enough).toBe(false); // no ratio, no second figure
  });
});
