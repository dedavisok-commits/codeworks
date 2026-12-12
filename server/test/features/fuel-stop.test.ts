import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { HOOK_TOKEN, PROXY_SECRET } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, setFeatureOn, stopFeatures } from '../../src/features/loader.js';
import { setLimits, type Limits } from '../../src/services/accountLimits.js';
import { hold, type GateInput } from '../../src/services/upNext.js';
import { waiting } from '../../src/services/waiting.js';
import { GRACE_CALLS, GRACE_MS, Fuel, fuelFor, setFuelForTests } from '../../src/features/fuel-stop/fuel.js';
import { DEFAULT_ACCOUNT_CEILING, parseState } from '../../src/features/fuel-stop/state.js';
import { standingOf, worst, type Ceiling } from '../../src/features/fuel-stop/standing.js';
import { observe, SAME_WINDOW_MS, WINDOW_MS, REAL_WINDOW_MS, type High } from '../../src/services/fuelReadings.js';
import { launch, riseOf } from '../../src/features/fuel-stop/launch.js';
import { fuelHold } from '../../src/features/fuel-stop/hold.js';
import { feature } from '../../src/features/fuel-stop/index.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Both Claude accounts, on any box: the code reads the second one only while its folder (~/.claude2) exists, which a
// box without it (the clean source's) doesn't have.
vi.mock('../../src/services/accounts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/accounts.js')>();
  return { ...real, accounts: () => real.accounts(() => true) };
});

// The Hard fuel stop: the arithmetic, the brain, Up next's hold, the bridge's answers, the routes, Needs you, the off state.
const T0 = Date.UTC(2026, 10, 2, 15, 0);
const MIN = 60_000;
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const reading = (percent: number, resetsAt = T0 + 3 * HOUR, at = T0): Limits => ({ at, fiveHour: { percent, resetsAt: iso(resetsAt) }, week: null, source: 'mod' });

describe('standingOf: where a ceiling stands against the last reading', () => {
  const acct = (value: number, extra: Partial<Ceiling> = {}): Ceiling => ({ kind: 'account', account: '1', value, ...extra });
  it('an account ceiling is ok, warns at 80% of it, and is over at it', () => {
    expect(standingOf(acct(90), reading(50), T0)).toMatchObject({ state: 'ok', used: 50, ceiling: 90 });
    expect(standingOf(acct(90), reading(71), T0).state).toBe('ok');
    expect(standingOf(acct(90), reading(72), T0).state).toBe('warn');
    expect(standingOf(acct(90), reading(89), T0).state).toBe('warn');
    expect(standingOf(acct(90), reading(90), T0).state).toBe('over');
    expect(standingOf(acct(90), reading(100), T0).state).toBe('over');
  });
  it('no reading is never a false zero: it says it cannot act', () => {
    expect(standingOf(acct(90), null, T0)).toMatchObject({ state: 'no-reading', used: null });
    expect(standingOf(acct(90), { at: T0, fiveHour: null, week: null }, T0).state).toBe('no-reading');
  });
  it('a reading whose window has ended counts the new window as empty', () => {
    expect(standingOf(acct(90), reading(95, T0 - MIN), T0)).toMatchObject({ state: 'ok', used: 0, windowEnded: true });
  });
  it('a lifted ceiling does not stop, until the lift ends', () => {
    expect(standingOf(acct(90, { liftedUntil: T0 + HOUR }), reading(95), T0).state).toBe('lifted');
    expect(standingOf(acct(90, { liftedUntil: T0 - 1 }), reading(95), T0).state).toBe('over');
  });
  it('a session ceiling is the rise from its baseline, and starts over in a new window', () => {
    const b = { percent: 40, resetsAt: T0 + 3 * HOUR };
    const s = (value: number, baseline: Ceiling['baseline'] = b): Ceiling => ({ kind: 'session', account: '1', value, baseline });
    expect(standingOf(s(10), reading(44), T0)).toMatchObject({ state: 'ok', used: 4 });
    expect(standingOf(s(10), reading(48), T0).state).toBe('warn');
    expect(standingOf(s(10), reading(50), T0).state).toBe('over');
    expect(standingOf(s(10), reading(30), T0).used).toBe(0); // never negative
    // a new window (the reset time moved on): the whole percent is this window's use
    expect(standingOf(s(10), reading(12, T0 + 8 * HOUR), T0).state).toBe('over');
    // the same window read from two sources that round the reset differently is still one window
    expect(standingOf(s(10), reading(44, T0 + 3 * HOUR + 30_000), T0).used).toBe(4);
    // no baseline yet: it cannot act
    expect(standingOf({ kind: 'session', account: '1', value: 10 }, reading(44), T0)).toMatchObject({ state: 'no-reading', noBaseline: true });
  });
  it('worst picks over before warn before no-reading', () => {
    const o = standingOf(acct(50), reading(60), T0), w = standingOf(acct(70), reading(60), T0), n = standingOf(acct(70), null, T0);
    expect(worst([w, n, o])?.state).toBe('over');
    expect(worst([n, w])?.state).toBe('warn');
    expect(worst([])).toBeNull();
  });
});

describe('observe: which window the stop believes', () => {
  const usage = (percent: number, resetsAt: number, at = T0): Limits => ({ ...reading(percent, resetsAt, at), source: 'usage' });
  const old: High = { percent: 95, resetsAt: T0 - MIN, at: T0 - 10 * MIN };
  const now = T0;
  it('a new window may reset at most a little over 5 hours ahead: strictly under the real window plus the same-window tolerance', () => {
    expect(WINDOW_MS).toBeLessThan(REAL_WINDOW_MS + SAME_WINDOW_MS);
    expect(WINDOW_MS).toBeGreaterThanOrEqual(REAL_WINDOW_MS);
    expect(observe(old, reading(2, now + REAL_WINDOW_MS), now)?.resetsAt).toBe(now + REAL_WINDOW_MS);
    expect(observe(old, reading(2, now + REAL_WINDOW_MS + SAME_WINDOW_MS - 1), now)).toBe(old);
  });
  it('a window a session opened is a candidate; a trusted reading that disagrees replaces it, one that agrees confirms it', () => {
    const cand = observe(old, reading(1, now + 5 * HOUR), now)!;
    expect(cand).toMatchObject({ percent: 1, candidate: true });
    const real = observe(cand, usage(40, now + 5 * HOUR - 20 * MIN), now)!;
    expect(real).toEqual({ percent: 40, resetsAt: now + 5 * HOUR - 20 * MIN, at: T0 }); // replaced, and no longer a candidate
    const confirmed = observe(cand, usage(3, now + 5 * HOUR + 30_000), now)!;
    expect(confirmed.candidate).toBeUndefined();
    expect(confirmed.percent).toBe(3);
  });
  it('between two session readings that disagree the higher percent wins; a lower one never replaces', () => {
    const cand = observe(old, reading(30, now + 5 * HOUR), now)!;
    expect(observe(cand, reading(10, now + 4 * HOUR), now)).toBe(cand);
    expect(observe(cand, reading(60, now + 4 * HOUR), now)).toMatchObject({ percent: 60, candidate: true });
  });
  it('a window that is not new (the old one has not passed) is never replaced, trusted or not', () => {
    const live: High = { percent: 95, resetsAt: now + 2 * HOUR, at: now };
    expect(observe(live, usage(1, now + 5 * HOUR), now)).toBe(live);
    expect(observe(live, reading(1, now + 5 * HOUR), now)).toBe(live);
  });
});

describe('the saved state is read defensively', () => {
  it('drops anything wrong and keeps the rest', () => {
    const s = parseState({ v: 1, accounts: { '1': { ceiling: 80 }, '2': { ceiling: 400 }, '3': { ceiling: 5 } }, sessions: { a: { rise: 10, account: '1', setAt: 5 }, b: { rise: 0, account: '1', setAt: 5 }, '': { rise: 5, account: '1', setAt: 1 } }, paused: { a: { at: 5, how: 'x', kind: 'account', account: '1', text: 't' } } });
    expect(s.accounts).toEqual({ '1': { ceiling: 80 } });
    expect(Object.keys(s.sessions)).toEqual(['a']);
    expect(s.paused).toEqual({});
    expect(parseState('garbage')).toEqual({ v: 1, accounts: {}, sessions: {}, paused: {} });
    expect(parseState({ accounts: { '1': { ceiling: null } } }).accounts['1']).toEqual({ ceiling: null });
  });
});

let t: TestCtx;
let now = T0;
let fuel: Fuel;
/** A fresh Ctx and a Fuel on a clock of its own for each test of the describes that ask for it (the route tests share one app). */
function freshFuel() {
  beforeEach(() => {
    now = T0;
    t = makeCtx([]);
    fuel = new Fuel(t.ctx, () => now);
    // The launch part and the hold reach the brain through fuelFor(ctx); give them this Fuel, so they read the test's clock
    // (T0) and not the real one, whose readings pinned at T0 go stale once the calendar passes T0's window.
    setFuelForTests(t.ctx, fuel);
    setLimits(t.ctx, '1', reading(10));
    setLimits(t.ctx, '2', reading(10));
  });
  afterEach(async () => { await t.cleanup(); });
}

function session(account?: '1' | '2', cwd = '/srv/projects/demo', c: TestCtx = t): string {
  const id = crypto.randomUUID();
  c.ctx.sessions.ingest({ ts: now, session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  const v = c.ctx.sessions.get(id)!;
  v.tmux = `cw-demo-${id.slice(0, 4)}`;
  if (account) v.account = account;
  return id;
}

describe('the brain', () => {
  freshFuel();
  it('has a default account ceiling of 90, and nothing happens below it', () => {
    const id = session();
    expect(fuel.status().accounts[0]).toMatchObject({ id: '1', ceiling: DEFAULT_ACCOUNT_CEILING });
    expect(fuel.check(id, 'prompt')).toEqual({ action: 'ok' });
    expect(fuel.check(id, 'tool')).toEqual({ action: 'ok' });
    expect(fuel.hold(t.ctx.sessions.get(id)!, true)).toBeNull();
  });

  it('blocks the next prompt with a plain reason, holds Up next until the reset, and records one pause', () => {
    const id = session();
    setLimits(t.ctx, '1', reading(91));
    const r = fuel.check(id, 'prompt');
    expect(r).toMatchObject({ action: 'block' });
    expect((r as { text: string }).text).toMatch(/Paused by CodeWorks' fuel stop: over budget/);
    expect((r as { text: string }).text).toMatch(/91%/);
    expect(fuel.check(id, 'prompt')).toMatchObject({ action: 'block' });
    const h = fuel.hold(t.ctx.sessions.get(id)!, true);
    expect(h).toMatchObject({ until: T0 + 3 * HOUR });
    expect(h!.text).toMatch(/ceiling is 90%/);
    expect(fuel.paused().map((p) => p.sessionId)).toEqual([id]);
    const evs = t.ctx.events.query({ session: id, kind: 'cw_fuel_paused', limit: 10 });
    expect(evs).toHaveLength(1); // once per pause, not per ask
    // the window resets: nothing holds, the pause is forgotten
    now = T0 + 4 * HOUR;
    expect(fuel.hold(t.ctx.sessions.get(id)!, true)).toBeNull();
    expect(fuel.paused()).toEqual([]);
  });

  it('in a running turn: a note first, then a stop after a few more tool calls or the grace time, never at once', () => {
    const id = session();
    expect(fuel.check(id, 'tool').action).toBe('ok');
    setLimits(t.ctx, '1', reading(92));
    const note = fuel.check(id, 'tool');
    expect(note).toMatchObject({ action: 'note' });
    expect((note as { text: string }).text).toMatch(/Finish the step you are on/);
    for (let i = 1; i < GRACE_CALLS; i++) expect(fuel.check(id, 'tool').action).toBe('ok');
    const stop = fuel.check(id, 'tool');
    expect(stop).toMatchObject({ action: 'stop' });
    expect((stop as { text: string }).text).toMatch(/Stopped by CodeWorks' fuel stop after this step/);
    expect(fuel.paused()).toHaveLength(1);
    // by time: a fresh turn gets the note, then the stop when the grace time is up
    const id2 = session();
    expect(fuel.check(id2, 'tool').action).toBe('note');
    now += GRACE_MS;
    expect(fuel.check(id2, 'tool').action).toBe('stop');
  });

  it('raising by ten points lets it go on, and a lift lasts until the window resets', () => {
    const id = session();
    setLimits(t.ctx, '1', reading(91));
    expect(fuel.check(id, 'prompt').action).toBe('block');
    expect(fuel.raise('account', { account: '1' }, 'step')).toMatch(/from 90% to 100%/);
    expect(fuel.check(id, 'prompt').action).toBe('ok');
    expect(fuel.paused()).toEqual([]);
    setLimits(t.ctx, '1', reading(100));
    expect(fuel.check(id, 'prompt').action).toBe('block');
    expect(fuel.raise('account', { account: '1' }, 'lift')).toMatch(/until the 5-hour window resets/);
    expect(fuel.check(id, 'prompt').action).toBe('ok');
    expect(fuel.state().accounts['1']?.liftedUntil).toBe(T0 + 3 * HOUR);
    now = T0 + 4 * HOUR; // the window is over: the ceiling is back, the new window is empty
    expect(fuel.check(id, 'prompt').action).toBe('ok');
    setLimits(t.ctx, '1', reading(100, T0 + 9 * HOUR, now));
    expect(fuel.check(id, 'prompt').action).toBe('block');
  });

  it('no ceiling on the account, or no reading, stops nothing (it fails open) and says so', () => {
    const id = session();
    fuel.setAccountCeiling('1', null);
    setLimits(t.ctx, '1', reading(99));
    expect(fuel.check(id, 'prompt').action).toBe('ok');
    fuel.setAccountCeiling('1', 50);
    expect(fuel.check(id, 'prompt').action).toBe('block');
    // a CodeWorks that has never had a reading
    const bare = makeCtx([]);
    const f2 = new Fuel(bare.ctx, () => now);
    const id2 = session(undefined, undefined, bare);
    expect(f2.check(id2, 'prompt').action).toBe('ok');
    const st = f2.status();
    expect(st.accounts[0].standing?.state).toBe('no-reading');
    expect(st.accounts[0].text).toMatch(/can't act/);
    expect(fuel.check('nobody', 'prompt').action).toBe('ok');
    void bare.cleanup();
  });

  it('a claude2 session is measured on claude2, not Main', () => {
    const id = session('2');
    setLimits(t.ctx, '1', reading(99));
    expect(fuel.check(id, 'prompt').action).toBe('ok');
    setLimits(t.ctx, '2', reading(95));
    expect(fuel.check(id, 'prompt').action).toBe('block');
    fuel.setAccountCeiling('2', 99);
    expect(fuel.check(id, 'prompt').action).toBe('ok');
  });

  it("a session ceiling is the account's rise since it began, and counts other sessions too", () => {
    const id = session();
    fuel.setAccountCeiling('1', null);
    fuel.setSessionCeiling(id, 10);
    expect(fuel.state().sessions[id].baseline).toEqual({ percent: 10, resetsAt: T0 + 3 * HOUR });
    setLimits(t.ctx, '1', reading(18));
    expect(fuel.check(id, 'prompt').action).toBe('ok');
    expect(fuel.verdict(id)?.state).toBe('warn');
    setLimits(t.ctx, '1', reading(21));
    const r = fuel.check(id, 'prompt');
    expect(r).toMatchObject({ action: 'block' });
    expect((r as { text: string }).text).toMatch(/this session has used 11/i);
    expect(fuel.raise('session', { sessionId: id }, 'step')).toMatch(/from 10 to 20 points/);
    expect(fuel.check(id, 'prompt').action).toBe('ok');
    // a window reset: measured from empty
    setLimits(t.ctx, '1', reading(25, T0 + 9 * HOUR, T0 + 5 * HOUR));
    now = T0 + 5 * HOUR;
    expect(fuel.verdict(id)?.state).toBe('over');
  });

  it('a session ceiling set with no reading takes its baseline from the first reading after', () => {
    const id = session();
    fuel.setAccountCeiling('1', null);
    t.ctx.snapshot.limitsByAccount = {};
    t.ctx.snapshot.limits = null;
    fuel.setSessionCeiling(id, 10);
    expect(fuel.verdict(id)?.state).toBe('no-reading');
    setLimits(t.ctx, '1', reading(60));
    expect(fuel.verdict(id)).toMatchObject({ state: 'ok', used: 0 });
    expect(fuel.state().sessions[id].baseline?.percent).toBe(60);
  });

  it('the New session row: a ceiling starts with the session, stays through a restart, and comes back from what was carried', () => {
    const id = session();
    const input = (o: Partial<Parameters<typeof launch>[0]> = {}) => ({ sessionId: id, cwd: '/x', project: '/x', kind: 'project' as const, account: '1' as const, resume: false, restart: false, coordinator: false, options: undefined, carried: undefined, ...o });
    expect(launch(input(), t.ctx)).toBeNull();
    expect(launch(input({ options: { rise: 'lots' } }), t.ctx)).toBeNull();
    expect(launch(input({ options: { rise: 150 } }), t.ctx)).toBeNull();
    expect(launch(input({ options: { rise: 15 } }), t.ctx)).toEqual({ carry: { rise: 15 } });
    expect(fuel.state().sessions[id]).toMatchObject({ rise: 15, account: '1', baseline: { percent: 10 } });
    setLimits(t.ctx, '1', reading(30));
    launch(input({ restart: true, carried: { rise: 15 } }), t.ctx);
    expect(fuel.state().sessions[id].baseline?.percent).toBe(10); // a restart does not start over
    const lost = session();
    launch(input({ sessionId: lost, restart: true, carried: { rise: 5 } }), t.ctx);
    expect(fuel.state().sessions[lost]?.rise).toBe(5);
    expect(riseOf({ rise: 20 })).toBe(20);
    expect(riseOf(null)).toBeNull();
  });

  it('a launch can create a ceiling or tighten one, never loosen or replace it: a session cannot relaunch itself out of its limit', () => {
    const id = session();
    const input = (o: Partial<Parameters<typeof launch>[0]> = {}) => ({ sessionId: id, cwd: '/x', project: '/x', kind: 'project' as const, account: '1' as const, resume: false, restart: false, coordinator: false, options: undefined, carried: undefined, ...o });
    launch(input({ options: { rise: 10 } }), t.ctx);
    const base = fuel.state().sessions[id].baseline;
    launch(input({ options: { rise: 100 } }), t.ctx); // a fresh launch of the same session id asking for more
    launch(input({ restart: true, carried: { rise: 90 } }), t.ctx);
    expect(fuel.state().sessions[id]).toMatchObject({ rise: 10, baseline: base });
    launch(input({ options: { rise: 5 } }), t.ctx);
    expect(fuel.state().sessions[id].rise).toBe(5); // tighter is fine
    // only the person's raise loosens it
    expect(fuel.raise('session', { sessionId: id }, 'step')).toMatch(/from 5 to 15/);
  });

  it('asking at prompts never gives a session a fresh grace: it is stopped once the grace has passed, however it is asked', () => {
    const id = session();
    setLimits(t.ctx, '1', reading(95));
    expect(fuel.check(id, 'prompt').action).toBe('block');
    now += GRACE_MS / 2;
    expect(fuel.check(id, 'prompt').action).toBe('block'); // asking again does not restart the clock
    now += GRACE_MS / 2;
    expect(fuel.check(id, 'prompt').action).toBe('block');
    expect(fuel.check(id, 'tool')).toMatchObject({ action: 'stop' }); // the grace ran from the first time it was seen over
    // a fresh session, asked at a prompt and then in a turn within the grace, still gets its note first
    const id2 = session();
    expect(fuel.check(id2, 'prompt').action).toBe('block');
    expect(fuel.check(id2, 'tool').action).toBe('note');
    // interleaved prompt asks while the turn goes on don't reset the count either
    for (let i = 1; i < GRACE_CALLS; i++) { fuel.check(id2, 'prompt'); expect(fuel.check(id2, 'tool').action).toBe('ok'); }
    expect(fuel.check(id2, 'tool').action).toBe('stop');
  });

  it('the grace starts afresh only when the session is no longer over, or the person raises', () => {
    const id = session();
    setLimits(t.ctx, '1', reading(95));
    expect(fuel.check(id, 'tool').action).toBe('note');
    // the window ends and a new one begins: under the ceiling again
    now = T0 + 4 * HOUR;
    setLimits(t.ctx, '1', reading(20, T0 + 8 * HOUR, now));
    expect(fuel.check(id, 'tool').action).toBe('ok');
    setLimits(t.ctx, '1', reading(95, T0 + 8 * HOUR, now));
    expect(fuel.check(id, 'tool').action).toBe('note'); // a new time over: a new note
    now += GRACE_MS;
    expect(fuel.check(id, 'tool').action).toBe('stop');
    fuel.raise('account', { account: '1' }, 'lift');
    expect(fuel.check(id, 'tool').action).toBe('ok');
  });

  it("a raise gives a fresh grace only to the sessions it affects: another account's session keeps its own", () => {
    const a = session('1'), b = session('2');
    setLimits(t.ctx, '1', reading(95));
    setLimits(t.ctx, '2', reading(95));
    expect(fuel.check(a, 'tool').action).toBe('note');
    expect(fuel.check(b, 'tool').action).toBe('note');
    now += GRACE_MS - 1;
    fuel.raise('account', { account: '1' }, 'lift'); // only Main
    now += 1;
    expect(fuel.check(a, 'tool').action).toBe('ok'); // lifted
    expect(fuel.check(b, 'tool').action).toBe('stop'); // claude2's grace was not reset
  });

  it('a false low reading posted by a session cannot empty the window: the highest percent seen in a window stays', () => {
    const id = session();
    setLimits(t.ctx, '1', reading(95));
    expect(fuel.check(id, 'prompt').action).toBe('block');
    fuel.observe('1');
    setLimits(t.ctx, '1', reading(0)); // the same window, a lower percent
    expect(fuel.check(id, 'prompt').action).toBe('block');
    setLimits(t.ctx, '1', reading(3, T0 - MIN, T0)); // a reset time already past
    expect(fuel.check(id, 'prompt').action).toBe('block');
    setLimits(t.ctx, '1', reading(1, T0 + 40 * HOUR)); // a new window that is not within 5 hours and 10 minutes
    expect(fuel.check(id, 'prompt').action).toBe('block');
    setLimits(t.ctx, '1', reading(1, T0 + 9 * HOUR)); // plausible, but the old window has not passed yet
    expect(fuel.check(id, 'prompt').action).toBe('block');
    expect(fuel.status().accounts[0].standing).toMatchObject({ used: 95, state: 'over' });
    // without anything having looked in between, the true reading still stands: a low one is only taken as the window's start once the old one is over
    now = T0 + 3 * HOUR + MIN; // the old window has passed
    setLimits(t.ctx, '1', reading(2, now + 5 * HOUR, now)); // a real new window
    expect(fuel.check(id, 'prompt').action).toBe('ok');
    expect(fuel.status().accounts[0].standing).toMatchObject({ used: 2 });
    setLimits(t.ctx, '1', reading(1, now + 5 * HOUR, now)); // still never lowered inside the window
    expect(fuel.status().accounts[0].standing?.used).toBe(2);
  });

  it('one low reading right after a reset does not lift a stop the next real reading would keep', () => {
    const id = session();
    setLimits(t.ctx, '1', reading(95));
    fuel.observe('1');
    expect(fuel.check(id, 'prompt').action).toBe('block');
    now = T0 + 3 * HOUR + MIN; // the window is over; the real new window has not been read yet
    setLimits(t.ctx, '1', reading(1, now + 5 * HOUR, now)); // a session's odd reading opens a fresh-looking window
    expect(fuel.check(id, 'prompt').action).toBe('ok'); // (until a real reading arrives: said in the Help topic)
    // the next real reading, from CodeWorks' own /usage poll, disagrees with it and is kept
    setLimits(t.ctx, '1', { at: now, fiveHour: { percent: 93, resetsAt: iso(now + 4 * HOUR + 50 * MIN) }, week: null, source: 'usage' });
    expect(fuel.check(id, 'prompt').action).toBe('block');
    expect(fuel.status().accounts[0].standing).toMatchObject({ used: 93 });
    // and a session reading in the same real window cannot lower it again
    setLimits(t.ctx, '1', reading(0, now + 4 * HOUR + 50 * MIN, now));
    expect(fuel.status().accounts[0].standing?.used).toBe(93);
  });

  it('a session reading with a higher percent also beats a lone low candidate', () => {
    const id = session();
    setLimits(t.ctx, '1', reading(95));
    fuel.observe('1');
    now = T0 + 3 * HOUR + MIN;
    setLimits(t.ctx, '1', reading(1, now + 5 * HOUR, now));
    fuel.observe('1');
    setLimits(t.ctx, '1', reading(92, now + 4 * HOUR + 40 * MIN, now));
    expect(fuel.check(id, 'prompt').action).toBe('block');
  });

  it('a rebind onto an id that already has a rule never lowers what is counted: the smaller rise, the earlier baseline, the most spent', () => {
    const a = session(), b = session();
    fuel.setAccountCeiling('1', null);
    setLimits(t.ctx, '1', reading(10));
    fuel.setSessionCeiling(a, 30); // baseline 10
    fuel.observe('1');
    setLimits(t.ctx, '1', reading(40));
    fuel.setSessionCeiling(b, 20); // baseline 40, a later one
    const before = fuel.verdict(a)!.used!;
    expect(before).toBe(30);
    const st = fuel.state();
    st.sessions[b].spent = { points: 7, until: T0 + 3 * HOUR };
    t.ctx.kv.set('fuel-stop:state', st);
    fuel.rebind(a, b);
    const merged = fuel.state().sessions[b];
    expect(fuel.state().sessions[a]).toBeUndefined();
    expect(merged).toMatchObject({ rise: 20, baseline: { percent: 10 }, spent: { points: 7 } });
    expect(fuel.verdict(b)!.used!).toBeGreaterThanOrEqual(before);
    // the other way round gives the same result
    const c = session(), d = session();
    fuel.setSessionCeiling(c, 20);
    const sc = fuel.state(); sc.sessions[c].baseline = { percent: 10, resetsAt: T0 + 3 * HOUR }; t.ctx.kv.set('fuel-stop:state', sc);
    fuel.setSessionCeiling(d, 30);
    const sd = fuel.state(); sd.sessions[d].baseline = { percent: 40, resetsAt: T0 + 3 * HOUR }; sd.sessions[d].spent = { points: 9, until: T0 + 3 * HOUR }; t.ctx.kv.set('fuel-stop:state', sd);
    fuel.rebind(d, c);
    expect(fuel.state().sessions[c]).toMatchObject({ rise: 20, baseline: { percent: 10 }, spent: { points: 9 } });
  });

  it('a reading from another source with no reset time can only raise the window it belongs to', () => {
    const id = session();
    setLimits(t.ctx, '1', reading(50));
    fuel.observe('1'); // (the feature's service does this when a reading arrives)
    setLimits(t.ctx, '1', { at: T0, fiveHour: { percent: 95, resetsAt: '' }, week: null, source: 'usage' });
    expect(fuel.check(id, 'prompt').action).toBe('block');
    setLimits(t.ctx, '1', { at: T0, fiveHour: { percent: 1, resetsAt: '' }, week: null, source: 'usage' });
    expect(fuel.check(id, 'prompt').action).toBe('block');
  });

  it('a session carrying on under a new id (/clear) keeps its ceiling, what it used, its pause and its grace', () => {
    const old = session();
    fuel.setAccountCeiling('1', null);
    fuel.setSessionCeiling(old, 10);
    setLimits(t.ctx, '1', reading(25));
    expect(fuel.check(old, 'tool').action).toBe('note');
    const next = session();
    fuel.rebind(old, next);
    expect(fuel.state().sessions[old]).toBeUndefined();
    expect(fuel.state().sessions[next]).toMatchObject({ rise: 10, baseline: { percent: 10 } });
    expect(fuel.paused().map((p) => p.sessionId)).toEqual([]); // nothing was recorded for the old id's note yet
    now += GRACE_MS;
    expect(fuel.check(next, 'tool').action).toBe('stop'); // the grace went with it: no fresh note
    expect(fuel.paused().map((p) => p.sessionId)).toEqual([next]);
    fuel.rebind(next, 'third');
    expect(fuel.state().paused.third).toBeDefined();
    expect(fuel.state().paused[next]).toBeUndefined();
  });

  it('moving a session to the other account never gives its points back', () => {
    const id = session('1');
    fuel.setAccountCeiling('1', null);
    fuel.setAccountCeiling('2', null);
    fuel.setSessionCeiling(id, 20);
    setLimits(t.ctx, '1', reading(26)); // it used 16 of 20 on Main
    expect(fuel.verdict(id)).toMatchObject({ used: 16, ceiling: 20 });
    t.ctx.sessions.get(id)!.account = '2'; // the move
    setLimits(t.ctx, '2', reading(40, T0 + 2 * HOUR));
    const st = fuel.verdict(id)!;
    expect(st).toMatchObject({ ceiling: 4, used: 0, account: '2' }); // 20 less the 16 spent
    expect(fuel.state().sessions[id].spent).toMatchObject({ points: 16, until: T0 + 3 * HOUR });
    setLimits(t.ctx, '2', reading(45, T0 + 2 * HOUR));
    expect(fuel.verdict(id)?.state).toBe('over');
    // moving back and forth keeps adding up, never resets
    t.ctx.sessions.get(id)!.account = '1';
    expect(fuel.verdict(id)!.ceiling).toBe(0); // spent 16 + 5, over the 20
    expect(fuel.check(id, 'prompt').action).toBe('block');
    // once the old window is over, the spent points are forgotten
    now = T0 + 6 * HOUR;
    setLimits(t.ctx, '1', reading(5, now + 4 * HOUR, now));
    expect(fuel.verdict(id)).toMatchObject({ ceiling: 20, used: 5, state: 'ok' }); // the new window's 5 points; the 21 spent before are forgotten
  });

  it('a move through a restart (the launch part with the new account) keeps what was spent too', () => {
    const id = session('1');
    fuel.setAccountCeiling('1', null);
    fuel.setAccountCeiling('2', null);
    fuel.setSessionCeiling(id, 20);
    setLimits(t.ctx, '1', reading(28));
    launch({ sessionId: id, cwd: '/x', project: '/x', kind: 'project', account: '2', resume: true, restart: true, coordinator: false, options: undefined, carried: { rise: 20 } }, t.ctx);
    expect(fuel.state().sessions[id]).toMatchObject({ account: '2', spent: { points: 18 } });
    expect(fuel.state().sessions[id].baseline).toBeUndefined();
  });

  it("a new window's baseline starts from 0, not from the old window's percent", () => {
    const id = session();
    fuel.setAccountCeiling('1', null);
    fuel.setSessionCeiling(id, 10);
    setLimits(t.ctx, '1', reading(60));
    fuel.verdict(id);
    now = T0 + 4 * HOUR;
    setLimits(t.ctx, '1', reading(3, T0 + 8 * HOUR, now));
    expect(fuel.verdict(id)).toMatchObject({ used: 3 });
    expect(fuel.state().sessions[id].baseline).toEqual({ percent: 0, resetsAt: T0 + 8 * HOUR });
  });

  it('at the end of a turn (phase stop) an over-budget session is told to end for good, once under it is not', () => {
    const id = session();
    expect(fuel.check(id, 'stop')).toEqual({ action: 'ok' });
    setLimits(t.ctx, '1', reading(95));
    expect(fuel.check(id, 'stop')).toMatchObject({ action: 'stop', text: expect.stringMatching(/Stopped by CodeWorks' fuel stop: over budget/) });
    expect(fuel.paused().map((p) => p.sessionId)).toEqual([id]);
  });

  it('Raise by 10 at a ceiling of 100 says so and points to Lift', () => {
    fuel.setAccountCeiling('1', 100);
    expect(fuel.raise('account', { account: '1' }, 'step')).toMatch(/already 100%.*Lift until the window resets/);
    expect(fuel.state().accounts['1']?.ceiling).toBe(100);
    const id = session();
    fuel.setSessionCeiling(id, 100);
    expect(fuel.raise('session', { sessionId: id }, 'step')).toMatch(/already 100 points.*Lift/);
  });

  it('prune also forgets the grace records of sessions that ended', () => {
    const id = session();
    setLimits(t.ctx, '1', reading(95));
    expect(fuel.check(id, 'tool').action).toBe('note');
    t.ctx.sessions.get(id)!.status = 'done';
    fuel.prune();
    now += GRACE_MS * 10;
    t.ctx.sessions.get(id)!.status = 'idle';
    expect(fuel.check(id, 'tool').action).toBe('note'); // a record that had been kept would stop it at once
  });

  it('prune forgets sessions CodeWorks no longer knows', () => {
    const id = session();
    fuel.setSessionCeiling(id, 10);
    fuel.setSessionCeiling('gone-session', 10);
    now += 8 * 24 * HOUR;
    expect(fuel.prune()).toBe(1);
    expect(Object.keys(fuel.state().sessions)).toEqual([id]);
  });
});

describe("Up next's hold()", () => {
  const J = { id: 'j1', text: 'go', addedAt: T0, status: 'waiting' as const, paused: false };
  const g = (o: Partial<GateInput> = {}) => hold({ v: { status: 'idle', tmux: 'cw-x-1' }, jobs: [J], now: T0, unchecked: 0, limits: null, ...o });
  it('holds with the fuel code, after "not running" and before waits and turn checks', () => {
    expect(g({ fuel: { until: T0 + HOUR, text: 'over' } })).toEqual({ code: 'fuel', text: 'over', until: T0 + HOUR, job: 'j1' });
    expect(g({ fuel: { text: 'over' } })).toEqual({ code: 'fuel', text: 'over', job: 'j1' });
    expect(g({ v: { status: 'done', tmux: 'cw-x-1' }, fuel: { text: 'over' } })?.code).toBe('not-running');
    expect(g({ v: { status: 'working', tmux: 'cw-x-1' }, fuel: { text: 'over' } })?.code).toBe('fuel');
    expect(g({ fuel: null })).toBeNull();
    expect(g()).toBeNull();
  });
});

describe('through the feature loader and the routes', () => {
  let app: FastifyInstance;
  let restoreEdition: (() => void) | null = null;
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: auth() });
  const mod = (body: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/mod/fuel-stop/check', payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });

  beforeAll(async () => {
    t = makeCtx([]);
    restoreEdition = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /fuel-stop/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); });

  it('is declared as the contract asks: Safety, both editions, off at home and on in clean', () => {
    expect(feature).toMatchObject({ id: 'fuel-stop', group: 'safety', edition: 'both', defaultOn: { home: false, clean: true } });
    expect(feature.stores?.every((s) => s.perProject === false)).toBe(true);
  });

  it('off (the home default): its routes answer the marked 404, Up next is not held and Needs you has no row', async () => {
    expect(featureOn('fuel-stop')).toBe(false);
    const r = await mod({ sessionId: session() });
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('fuel-stop');
    expect((await get('/api/fuel-stop')).statusCode).toBe(404);
    const id = session();
    setLimits(t.ctx, '1', reading(99, Date.now() + 3 * HOUR, Date.now()));
    expect(fuelHold(t.ctx, t.ctx.sessions.get(id)!, true)).toBeNull();
    expect(waiting(t.ctx).list().items.filter((i) => i.kind === 'fuel')).toEqual([]);
  });

  it('on: the bridge is told ok, then block over the ceiling; the hook key and the session are checked', async () => {
    await setFeatureOn('fuel-stop', true);
    const id = session();
    const soon = Date.now() + 3 * HOUR;
    setLimits(t.ctx, '1', reading(40, soon, Date.now()));
    expect((await app.inject({ method: 'POST', url: '/api/mod/fuel-stop/check', payload: { sessionId: id } })).statusCode).toBe(401);
    expect((await mod({ sessionId: 'nobody' })).statusCode).toBe(403);
    expect((await mod({ sessionId: id, phase: 'prompt' })).json()).toEqual({ action: 'ok' });
    setLimits(t.ctx, '1', reading(93, soon, Date.now()));
    expect((await mod({ sessionId: id, phase: 'prompt' })).json()).toMatchObject({ action: 'block', text: expect.stringContaining('over budget') });
    expect((await mod({ sessionId: id, phase: 'tool' })).json()).toMatchObject({ action: 'note' });
  });

  it('Up next holds and Needs you shows a row for the paused session; raising clears both', async () => {
    const id = session();
    const soon = Date.now() + 3 * HOUR;
    setLimits(t.ctx, '1', reading(95, soon, Date.now()));
    const h = fuelHold(t.ctx, t.ctx.sessions.get(id)!, true);
    expect(Math.abs((h?.until ?? 0) - soon)).toBeLessThan(10_000); // the window's reset as first seen
    const rows = waiting(t.ctx).list().items.filter((i) => i.kind === 'fuel');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({ basis: 'paused', text: expect.stringMatching(/^Paused: over budget/) });
    expect((await post('/api/fuel-stop/raise', { scope: 'account', account: '1', mode: 'lift' })).statusCode).toBe(200);
    expect(fuelHold(t.ctx, t.ctx.sessions.get(id)!, true)).toBeNull();
    expect(waiting(t.ctx).list().items.filter((i) => i.kind === 'fuel')).toEqual([]);
  });

  it('only the person raises or sets: a call from a Claude session, or without proof of the browser, is refused', async () => {
    const id = session();
    for (const [url, body] of [['/api/fuel-stop/raise', { scope: 'account', account: '1', mode: 'step' }], ['/api/fuel-stop/ceiling', { scope: 'account', account: '1', value: 100 }], ['/api/fuel-stop/ceiling', { scope: 'session', sessionId: id, value: 100 }]] as const) {
      setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
      try {
        const r = await post(url, body);
        expect(r.statusCode, url).toBe(403);
        expect(r.json().error).toMatch(/Only you can/);
      } finally { setCallingPane(null); }
      expect((await app.inject({ method: 'POST', url, payload: body })).statusCode, `${url} no login`).toBe(401);
      const noStamp = await app.inject({ method: 'POST', url, payload: body, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
      expect(noStamp.statusCode, `${url} no stamp`).toBe(403);
      const noToken = await app.inject({ method: 'POST', url, payload: body, headers: { cookie: t.cookie, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' } });
      expect(noToken.statusCode, `${url} no csrf`).toBe(403);
    }
    expect(new Fuel(t.ctx).state().accounts['1']?.ceiling ?? 90).not.toBe(100);
  });

  it('a person sets and removes ceilings, with plain errors for bad input', async () => {
    const id = session();
    expect((await post('/api/fuel-stop/ceiling', { scope: 'account', account: '1', value: 60 })).json().accounts[0]).toMatchObject({ ceiling: 60 });
    expect((await post('/api/fuel-stop/ceiling', { scope: 'account', account: '1', value: 0 })).statusCode).toBe(400);
    expect((await post('/api/fuel-stop/ceiling', { scope: 'account', account: '1', value: 12.5 })).statusCode).toBe(400);
    expect((await post('/api/fuel-stop/ceiling', { scope: 'account', account: '9', value: 5 })).statusCode).toBe(400);
    expect((await post('/api/fuel-stop/ceiling', { scope: 'planet', value: 5 })).statusCode).toBe(400);
    expect((await post('/api/fuel-stop/ceiling', { scope: 'session', sessionId: 'nobody', value: 5 })).statusCode).toBe(404);
    const s = (await post('/api/fuel-stop/ceiling', { scope: 'session', sessionId: id, value: 15 })).json();
    expect(s.session).toMatchObject({ rise: 15 });
    expect((await get(`/api/fuel-stop?session=${id}`)).json().session.rise).toBe(15);
    expect((await post('/api/fuel-stop/ceiling', { scope: 'session', sessionId: id, value: null })).json().session.rise).toBeNull();
    expect((await post('/api/fuel-stop/raise', { scope: 'session', sessionId: id, mode: 'step' })).json().said).toMatch(/no ceiling to raise/);
    expect((await post('/api/fuel-stop/raise', { scope: 'account', account: '1', mode: 'sideways' })).statusCode).toBe(400);
    await post('/api/fuel-stop/ceiling', { scope: 'account', account: '1', value: 90 });
  });

  it('while on, its service takes a reading in the moment it arrives and follows a session to its new id', async () => {
    const f = fuelFor(t.ctx);
    const soon = Date.now() + 4 * HOUR;
    setLimits(t.ctx, '2', reading(80, soon, Date.now()));
    setLimits(t.ctx, '2', reading(0, soon, Date.now())); // a session's false low reading, with nobody asking in between
    expect(f.status().accounts.find((a) => a.id === '2')?.standing?.used).toBe(80);
    const old = session('2');
    f.setSessionCeiling(old, 15);
    const next = session('2');
    t.ctx.bus.emit('broadcast', { t: 'rebind', from: old, to: next, tmux: 'cw-x' });
    expect(f.state().sessions[old]).toBeUndefined();
    expect(f.state().sessions[next]).toMatchObject({ rise: 15 });
    f.setSessionCeiling(next, null);
  });

  it('turning it off again stops the routes at once', async () => {
    await setFeatureOn('fuel-stop', false);
    expect((await mod({ sessionId: session() })).statusCode).toBe(404);
    expect(fuelHold(t.ctx, t.ctx.sessions.get(session())!, true)).toBeNull();
  });
});
