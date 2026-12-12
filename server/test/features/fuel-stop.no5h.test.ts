import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setLimits, limitsOf, type Limits } from '../../src/services/accountLimits.js';
import { Fuel } from '../../src/features/fuel-stop/fuel.js';
import { standingOf, type Ceiling } from '../../src/features/fuel-stop/standing.js';
import { trustedReading, historyOf } from '../../src/services/fuelReadings.js';
import { noFiveHourLimit, parseWait, fiveHourReset } from '../../src/services/upNext.js';
import { forecastOf } from '../../src/features/fuel-forecast/forecast.js';
import { usedPercent } from '../../src/services/accountChoice.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Anthropic removed the 5-hour window from the higher plans: a reading then has fiveHour null and a weekly window.
// A missing 5-hour window means "no 5-hour limit", never 0% and never "unknown, so wait"; a later reading with one brings it back.
const T0 = Date.UTC(2026, 10, 9, 15, 0);
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const week = (p = 40) => ({ percent: p, resetsAt: iso(T0 + 100 * HOUR) });
const noFive = (at = T0): Limits => ({ at, fiveHour: null, week: week(), source: 'mod' });
const withFive = (p: number, at = T0): Limits => ({ at, fiveHour: { percent: p, resetsAt: iso(T0 + 3 * HOUR) }, week: week(), source: 'mod' });
const acct = (value: number): Ceiling => ({ kind: 'account', account: '1', value });

let t: TestCtx;
let fuel: Fuel;
beforeEach(() => { t = makeCtx([]); fuel = new Fuel(t.ctx, () => T0); });
afterEach(async () => { await t.cleanup(); });

describe('no 5-hour window', () => {
  it('a weekly-only reading is "no 5-hour limit", told apart from no reading at all', () => {
    expect(noFiveHourLimit(noFive())).toBe(true);
    expect(noFiveHourLimit(withFive(10))).toBe(false);
    expect(noFiveHourLimit(null)).toBe(false);
    expect(noFiveHourLimit({ fiveHour: null, week: null })).toBe(false);
  });

  it('the fuel stop never acts on it, and says the plan has no 5-hour limit', () => {
    setLimits(t.ctx, '1', noFive());
    expect(fuel.reading('1')).toBeNull();
    const st = (fuel as unknown as { stand(c: Ceiling, n: number): ReturnType<typeof standingOf> & { noWindow?: boolean } }).stand(acct(50), T0);
    expect(st).toMatchObject({ state: 'no-reading', used: null, noWindow: true });
    expect(fuel.describe(st)).toContain('no 5-hour limit');
    // not a stop: nothing is held for it
    expect(st.state).not.toBe('over');
  });

  it('with no reading at all it keeps the old "no reading yet" words', () => {
    const st = (fuel as unknown as { stand(c: Ceiling, n: number): { noWindow?: boolean } & ReturnType<typeof standingOf> }).stand(acct(50), T0);
    expect(st.noWindow).toBeUndefined();
    expect(fuel.describe(st)).toContain('No reading of your 5-hour limit yet');
  });

  it('Up next: waiting for the 5-hour reset says there is none, not "not known yet"', () => {
    expect(fiveHourReset(noFive(), T0)).toBeNull();
    expect(() => parseWait({ kind: 'reset' }, noFive(), T0)).toThrow(/no 5-hour limit/);
    expect(() => parseWait({ kind: 'reset' }, null, T0)).toThrow(/doesn't know/);
    expect(parseWait({ kind: 'reset' }, withFive(10), T0)).toMatchObject({ kind: 'reset' });
  });

  it('the forecast shows nothing without 5-hour samples', () => {
    setLimits(t.ctx, '1', noFive());
    trustedReading(t.ctx, '1', T0);
    expect(historyOf(t.ctx, '1')).toEqual([]);
    expect(forecastOf([], T0)).toMatchObject({ show: false });
  });

  it('account choice measures room on the weekly window alone', () => {
    expect(usedPercent({ fiveHour: null, week: week(33) })).toBe(33);
  });

  it('a 5-hour reading comes back by itself and the stop acts again; at 100% it still stops', () => {
    setLimits(t.ctx, '1', noFive());
    expect(fuel.reading('1')).toBeNull();
    setLimits(t.ctx, '1', withFive(100, T0 + 1000));
    expect(limitsOf(t.ctx, '1')?.fiveHour?.percent).toBe(100);
    expect(fuel.reading('1')?.fiveHour?.percent).toBe(100);
    const st = standingOf(acct(90), fuel.reading('1'), T0);
    expect(st.state).toBe('over');
    expect((st as { noWindow?: boolean }).noWindow).toBeUndefined();
  });

  it('a later weekly-only reading never lowers a real window still going (the latest reading decides what is shown; the record is kept until it resets)', () => {
    setLimits(t.ctx, '1', withFive(95));
    expect(fuel.reading('1')?.fiveHour?.percent).toBe(95);
    setLimits(t.ctx, '1', noFive(T0 + 1000));
    expect(fuel.reading('1')?.fiveHour?.percent).toBe(95);
  });
  it('an old 5-hour record whose window ended, then weekly-only readings: "no 5-hour limit", not "0%, resets at <past time>"', () => {
    let now = T0;
    const f = new Fuel(t.ctx, () => now);
    type Stand = { stand(c: Ceiling, n: number): ReturnType<typeof standingOf> & { noWindow?: boolean } };
    setLimits(t.ctx, '1', { at: T0, fiveHour: { percent: 30, resetsAt: iso(T0 + 2 * HOUR) }, week: week(10), source: 'usage' });
    f.reading('1');
    now = T0 + 24 * HOUR;
    setLimits(t.ctx, '1', { at: now, fiveHour: null, week: week(12), source: 'mod' });
    const st = (f as unknown as Stand).stand(acct(90), now);
    expect(st).toMatchObject({ state: 'no-reading', used: null, resetsAt: null, windowEnded: false, noWindow: true });
    expect(f.describe(st)).toBe('Your plan has no 5-hour limit, so there is nothing for this ceiling to act on.');
    expect(f.describe(st)).not.toMatch(/0%|resets at/);
    // a session ceiling on the same account says the same
    const ss = (f as unknown as Stand).stand({ kind: 'session', account: '1', value: 10, baseline: { percent: 5, resetsAt: T0 + 2 * HOUR } }, now);
    expect(ss).toMatchObject({ state: 'no-reading', noWindow: true });
  });

  it('an ended old window with a 5-hour latest reading keeps the normal words (only a weekly-only reading means no limit)', () => {
    let now = T0;
    const f = new Fuel(t.ctx, () => now);
    setLimits(t.ctx, '1', { at: T0, fiveHour: { percent: 30, resetsAt: iso(T0 + 2 * HOUR) }, week: week(10), source: 'usage' });
    f.reading('1');
    now = T0 + 24 * HOUR;
    setLimits(t.ctx, '1', { at: now, fiveHour: { percent: 20, resetsAt: iso(now + 3 * HOUR) }, week: week(12), source: 'mod' });
    const st = (f as unknown as { stand(c: Ceiling, n: number): ReturnType<typeof standingOf> & { noWindow?: boolean } }).stand(acct(90), now);
    expect(st.noWindow).toBeUndefined();
    expect(st).toMatchObject({ state: 'ok', used: 20 });
  });

  it('a real 95% window still going holds its stop through a weekly-only reading until it resets', () => {
    let now = T0;
    const f = new Fuel(t.ctx, () => now);
    type Stand = { stand(c: Ceiling, n: number): ReturnType<typeof standingOf> & { noWindow?: boolean } };
    setLimits(t.ctx, '1', withFive(95));
    f.reading('1');
    now = T0 + HOUR;
    setLimits(t.ctx, '1', noFive(now));
    const st = (f as unknown as Stand).stand(acct(90), now);
    expect(st).toMatchObject({ state: 'over', used: 95 });
    expect(st.noWindow).toBeUndefined();
    now = T0 + 4 * HOUR; // past the window's reset (T0 + 3h)
    setLimits(t.ctx, '1', noFive(now));
    expect((f as unknown as Stand).stand(acct(90), now)).toMatchObject({ state: 'no-reading', noWindow: true });
  });
});
