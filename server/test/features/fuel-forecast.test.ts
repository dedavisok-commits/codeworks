import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { profile, setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, stopFeatures, startFeatureServices } from '../../src/features/loader.js';
import { setLimits, type Limits } from '../../src/services/accountLimits.js';
import { HISTORY_KEY, historyOf, nextHistory, observeAccount, parseHistories, pruneHistory, type Sample, HEARTBEAT_MS } from '../../src/services/fuelReadings.js';
import { TokenUsage } from '../../src/services/tokenUsage.js';
import { upNext } from '../../src/services/upNext.js';
import { forecastOf, MIN_WIDTH, STALE_MS } from '../../src/features/fuel-forecast/forecast.js';
import { FuelForecast, forecastFor, howLines } from '../../src/features/fuel-forecast/service.js';
import { feature } from '../../src/features/fuel-forecast/index.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { IN_CLEAN_SOURCE } from '../edition.js';

// The Fuel forecast: the arithmetic, the trusted history, the shares, the hold, the routes and the off state.
const MIN = 60_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 2, 15, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const sample = (minAgo: number, percent: number, resetsAt = T0 + 3 * HOUR): Sample => ({ at: T0 - minAgo * MIN, percent, resetsAt });
const reading = (percent: number, resetsAt = T0 + 3 * HOUR, at = T0, source: 'mod' | 'usage' = 'mod'): Limits => ({ at, fiveHour: { percent, resetsAt: iso(resetsAt) }, week: null, source });

describe('forecastOf: a range, or nothing', () => {
  it('shows nothing with no reading, one reading, a stale newest reading, or a window that has ended', () => {
    expect(forecastOf([], T0)).toEqual({ show: false, why: 'no-readings' });
    expect(forecastOf([sample(0, 50)], T0)).toEqual({ show: false, why: 'one-reading' });
    expect(forecastOf([sample(90, 40), sample(STALE_MS / MIN + 1, 50)], T0)).toEqual({ show: false, why: 'stale' });
    expect(forecastOf([sample(30, 40, T0 - 1), sample(5, 50, T0 - 1)], T0)).toEqual({ show: false, why: 'window-ended' });
  });
  it('shows nothing at 100%, when usage is not rising, or when the window resets before the limit would run out', () => {
    expect(forecastOf([sample(20, 90), sample(0, 100)], T0)).toEqual({ show: false, why: 'full' });
    expect(forecastOf([sample(50, 60), sample(25, 60), sample(0, 60)], T0)).toEqual({ show: false, why: 'not-rising' });
    // 1 point in 30 minutes: 40 points left is 20 hours away, the window resets in 3
    expect(forecastOf([sample(30, 50), sample(0, 51)], T0)).toEqual({ show: false, why: 'resets-first' });
  });
  it('gives a range from the fastest and the slowest of the last 15, 30 and 60 minutes, and says which readings it used', () => {
    // 60 min ago 30%, 30 min ago 50%, 15 min ago 62%, now 70%: 60-min rate 40/60, 30-min 20/30, 15-min 8/15
    const f = forecastOf([sample(60, 30), sample(30, 50), sample(15, 62), sample(0, 70)], T0);
    expect(f.show).toBe(true);
    if (!f.show) return;
    expect(f.rates.map((r) => r.spanMin)).toEqual([15, 30, 60]);
    expect(f.rates[0].perMin).toBeCloseTo(8 / 15, 5);
    // 30 points left: the fastest rate is 2/3 a minute (45 min), the slowest 8/15 (56 min); the range is kept at least 1.5 wide (45 to 67 -> 70)
    expect(f.fromMin).toBe(45);
    expect(f.toMin).toBe(70);
    expect(f.widened).toBe(true);
    expect(f.percent).toBe(70);
    expect(f.resetsAt).toBe(T0 + 3 * HOUR);
  });
  it('keeps the range wide when the rates agree (readings come in steps), and says so', () => {
    const f = forecastOf([sample(30, 40, T0 + 6 * HOUR), sample(0, 50, T0 + 6 * HOUR)], T0); // 10 points in 30 min, 50 left -> 150 min; resets in 6 h
    expect(f).toMatchObject({ show: true, widened: true, capped: false });
    if (!f.show) return;
    expect(f.fromMin).toBe(150);
    expect(f.toMin).toBe(Math.round(150 * MIN_WIDTH / 5) * 5);
    expect(f.rates).toHaveLength(2); // the 30- and 60-minute spans both reach back to the same reading
  });
  it('never ends the range after the reset: the late end is cut there and the forecast says so', () => {
    // 10 points in 30 min, 40 left: early end 120 min, late end 180 min (1.5x); the window resets in 150
    const f = forecastOf([sample(30, 50, T0 + 150 * MIN), sample(0, 60, T0 + 150 * MIN)], T0);
    expect(f).toMatchObject({ show: true, fromMin: 120, toMin: 150, capped: true });
  });
  it('rounding to 5 minutes never puts the range past the reset', () => {
    // 60 points in 30 min, 20 left: early end 10 min, late end 15 (1.5x); the window resets in 13: cut there, not rounded up to 15
    const cut = forecastOf([sample(30, 20, T0 + 13 * MIN), sample(0, 80, T0 + 13 * MIN)], T0);
    expect(cut).toMatchObject({ show: true, fromMin: 10, toMin: 13, capped: true });
    // about to run out with the reset 2 minutes away: not the usual "5 minutes", which is after the reset
    const soon = forecastOf([sample(10, 90, T0 + 2 * MIN), sample(0, 99, T0 + 2 * MIN)], T0);
    expect(soon).toMatchObject({ show: true, fromMin: 2, toMin: 2 });
    // under a minute to the reset: never "about 0 minutes"; nothing shows, and the working says the window resets in under a minute
    const last = forecastOf([sample(10, 90, T0 + 30_000), sample(0, 99.8, T0 + 30_000)], T0);
    expect(last).toEqual({ show: false, why: 'resets-now' });
  });
  it('counts the age of the newest reading against the range', () => {
    const f = forecastOf([sample(40, 50), sample(20, 60)], T0); // 0.5 points a minute, 40 left: 80 min from 20 minutes ago -> 60 from now
    expect(f.show && f.fromMin).toBe(60);
  });
  it('shows "about to run out" as the smallest range rather than hiding it', () => {
    const f = forecastOf([sample(10, 90), sample(0, 99)], T0);
    expect(f).toMatchObject({ show: true, fromMin: 5, toMin: 5 });
  });
  it('how it was worked out names the readings, or why there is nothing', () => {
    const samples = [sample(30, 40), sample(0, 50)];
    const lines = howLines(forecastOf(samples, T0), samples, T0);
    expect(lines[0]).toEqual({ text: expect.stringMatching(/Worked out from 2 readings.*50% at \{0\}/), at: [T0] });
    const rate = lines.find((l) => /Last 30 minutes/.test(l.text))!;
    expect(rate.text).toMatch(/40% at \{0\} to 50% at \{1\}, about .* points a minute/);
    expect(rate.at).toEqual([T0 - 30 * MIN, T0]); // raw times: the browser writes them in its own clock
    expect(lines.map((l) => l.text).join('\n')).toMatch(/estimate/);
    // One stretch: only the late end moves (to half again the early end); the early end stays where the rate puts it.
    const single = [sample(45, 40, T0 + 10 * HOUR), sample(0, 50, T0 + 10 * HOUR)]; // only the 60-minute span reaches back to the older reading
    const one = howLines(forecastOf(single, T0), single, T0).find((l) => /Only one stretch/.test(l.text))!;
    expect(one.text).not.toMatch(/either side/);
    expect(one.text).toMatch(/late end is set to half again the early end/);
    expect(howLines({ show: false, why: 'stale' }, samples, T0)[0].text).toMatch(/more than 30 minutes old/);
  });
});

describe('the shared history: only the trusted record, never a single low reading', () => {
  const rec = (percent: number, at = T0, resetsAt = T0 + 3 * HOUR, candidate?: boolean) => ({ percent, at, resetsAt, ...(candidate ? { candidate } : {}) });
  it('grows when the record rises, starts afresh in a new window, and ignores candidates', () => {
    let h = nextHistory([], rec(10, T0 - 40 * MIN), reading(10, T0 + 3 * HOUR, T0 - 40 * MIN), T0);
    h = nextHistory(h, rec(25, T0 - 20 * MIN), reading(25, T0 + 3 * HOUR, T0 - 20 * MIN), T0);
    expect(h.map((s) => s.percent)).toEqual([10, 25]);
    expect(nextHistory(h, rec(5, T0, T0 + 9 * HOUR, true), reading(5, T0 + 9 * HOUR), T0)).toBe(h); // a candidate adds nothing
    const fresh = nextHistory(h, rec(3, T0, T0 + 8 * HOUR), reading(3, T0 + 8 * HOUR), T0);
    expect(fresh).toEqual([{ at: T0, percent: 3, resetsAt: T0 + 8 * HOUR }]);
  });
  it('a lower or odd raw reading adds nothing; a reading that agrees adds a "still the same" sample after 5 minutes', () => {
    const h = [sample(20, 40)];
    expect(nextHistory(h, rec(40, T0 - 20 * MIN), reading(2, T0 + 3 * HOUR, T0), T0)).toBe(h); // lower than the record
    expect(nextHistory(h, rec(40, T0 - 20 * MIN), reading(40, T0 + 3 * HOUR, T0 - 10 * MIN), T0).length).toBe(2); // agrees, 10 min after
    expect(nextHistory(h, rec(40, T0 - 20 * MIN), reading(40, T0 + 40 * HOUR, T0), T0)).toBe(h); // another window's reading
    expect(HEARTBEAT_MS).toBe(5 * MIN);
    const near = [{ at: T0 - 3 * MIN, percent: 40, resetsAt: T0 + 3 * HOUR }];
    expect(nextHistory(near, rec(40, T0 - 3 * MIN), reading(40, T0 + 3 * HOUR, T0), T0)).toBe(near); // only 3 minutes later: no new sample
  });
  it('drops samples older than 6 hours and a bad saved value', () => {
    const old = [{ at: T0 - 7 * HOUR, percent: 1, resetsAt: T0 + 3 * HOUR }, { at: T0 - 30 * MIN, percent: 40, resetsAt: T0 + 3 * HOUR }];
    expect(nextHistory(old, rec(45, T0), reading(45), T0).map((s) => s.percent)).toEqual([40, 45]);
    expect(parseHistories({ '1': [{ at: 1, percent: 500, resetsAt: 2 }, { at: 'x' }, { at: 1, percent: 5, resetsAt: 2 }], '3': [] })).toEqual({ '1': [{ at: 1, percent: 5, resetsAt: 2 }] });
    expect(parseHistories('junk')).toEqual({});
  });
  describe('on a Ctx', () => {
    let t: TestCtx;
    beforeEach(() => { t = makeCtx([]); });
    afterEach(async () => { await t.cleanup(); });
    it('builds from readings as they arrive, ignores a false low one, and starts again after the reset', () => {
      const obs = (now: number) => observeAccount(t.ctx, '1', now);
      setLimits(t.ctx, '1', reading(20, T0 + 3 * HOUR, T0 - 40 * MIN)); obs(T0 - 40 * MIN);
      setLimits(t.ctx, '1', reading(35, T0 + 3 * HOUR, T0 - 20 * MIN)); obs(T0 - 20 * MIN);
      setLimits(t.ctx, '1', reading(0, T0 + 3 * HOUR, T0 - 10 * MIN)); obs(T0 - 10 * MIN); // a session's false low
      setLimits(t.ctx, '1', reading(1, T0 - MIN, T0 - 5 * MIN)); obs(T0 - 5 * MIN); // a past reset time
      expect(historyOf(t.ctx, '1').map((s) => s.percent)).toEqual([20, 35]);
      setLimits(t.ctx, '1', reading(50, T0 + 3 * HOUR, T0)); obs(T0);
      expect(historyOf(t.ctx, '1').map((s) => s.percent)).toEqual([20, 35, 50]);
      const after = T0 + 3 * HOUR + MIN;
      setLimits(t.ctx, '1', reading(2, after + 5 * HOUR, after, 'usage')); obs(after);
      expect(historyOf(t.ctx, '1').map((s) => s.percent)).toEqual([2]);
      expect(historyOf(t.ctx, '2')).toEqual([]);
      expect(pruneHistory(t.ctx, after + 7 * HOUR)).toBe(1);
      expect(t.ctx.kv.get<unknown>(HISTORY_KEY, null)).toMatchObject({ '1': [] });
    });
  });
});

describe('the service: who is using the fuel, and holding a queue', () => {
  let t: TestCtx;
  let dir: string;
  let ff: FuelForecast;
  beforeEach(() => { t = makeCtx([]); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwff-')); ff = new FuelForecast(t.ctx, () => Date.now()); ff.usage = new TokenUsage(dir); });
  afterEach(async () => { await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });

  const view = (account?: '1' | '2', project = 'demo') => {
    const id = crypto.randomUUID();
    const cwd = fs.mkdtempSync(path.join(dir, 'proj-'));
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project, agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
    const v = t.ctx.sessions.get(id)!;
    fs.mkdirSync(path.join(cwd, '.codeworks'));
    v.taskFile = path.join(cwd, '.codeworks', `task-${id.slice(0, 8)}.md`);
    v.tmux = `cw-ff-${id.slice(0, 4)}`;
    v.status = 'idle';
    if (account) v.account = account;
    return v;
  };
  const reply = (id: string, sessionId: string, out: number, minAgo = 5, extra: Record<string, number> = {}) => JSON.stringify({ type: 'assistant', cwd: '/srv/x', sessionId, timestamp: new Date(Date.now() - minAgo * MIN).toISOString(), message: { id, usage: { input_tokens: 0, output_tokens: out, ...extra } } });
  const transcript = (name: string, ...lines: string[]) => { fs.mkdirSync(path.join(dir, 'p'), { recursive: true }); fs.writeFileSync(path.join(dir, 'p', `${name}.jsonl`), lines.join('\n') + '\n'); };

  it("shares: each account counts only its own sessions, a subagent counts for its parent, and cached re-reads do not count", async () => {
    const a = view('1', 'alpha'), b = view('1', 'beta'), c = view('2', 'gamma');
    transcript(a.id, reply('a1', a.id, 300), reply('a2', a.id, 100, 90)); // the second is older than the hour
    fs.mkdirSync(path.join(dir, 'p', a.id, 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'p', a.id, 'subagents', 'agent-1.jsonl'), reply('s1', a.id, 100) + '\n');
    transcript(b.id, reply('b1', b.id, 200, 5, { cache_read_input_tokens: 900000 }));
    transcript(c.id, reply('c1', c.id, 999));
    const m = await ff.shares('1');
    expect(m.shares.map((s) => [s.project, s.tokens, Math.round(s.share * 100)])).toEqual([['alpha', 400, 67], ['beta', 200, 33]]);
    expect(m.shares.every((s) => s.hidden === false && s.handsOff === false)).toBe(true);
    t.ctx.sessions.setHidden(b.id, true);
    expect((await ff.shares('1')).shares.find((s) => s.project === 'beta')?.hidden).toBe(true); // the browser leaves it out unless it shows hidden ones
    t.ctx.sessions.setHidden(b.id, false);
    expect((await ff.shares('2')).shares.map((s) => s.project)).toEqual(['gamma']);
    expect(m.note).toMatch(/estimate.*not verified/);
    // a session that ended, or runs on another box, is not asked about
    a.status = 'done';
    expect((await ff.shares('1')).shares.map((s) => s.project)).toEqual(['beta']);
  });

  it.skipIf(IN_CLEAN_SOURCE)("an automatic desk is listed for its share but gets no button, and its queue is never held from here", async () => {
    const desk = view('1', 'desk-project');
    desk.tmux = `${profile().automaticSessionPrefix}desk-a`; // an automatic session's name, as this edition names them
    transcript(desk.id, reply('d1', desk.id, 100));
    const row = (await ff.shares('1')).shares.find((s) => s.sessionId === desk.id);
    expect(row).toMatchObject({ handsOff: true });
    expect(() => ff.holdQueue(desk)).toThrow(/automatic desks/);
  });

  it('holds every waiting job of a session (and only those), and says how many; another box has no list', () => {
    const v = view();
    const u = upNext(t.ctx);
    u.add(v, { text: 'one' }); u.add(v, { text: 'two' }); u.add(v, { text: 'three', paused: true });
    expect(ff.holdQueue(v)).toBe(2);
    expect(u.list(v).list!.every((j) => j.paused)).toBe(true);
    expect(ff.holdQueue(v)).toBe(0);
    const other = view();
    (other as { host?: string }).host = 'box1';
    expect(() => ff.holdQueue(other)).toThrow(/another box/);
  });

  it('status: nothing to show with no history; a real forecast, its shares and its working with a rising history', async () => {
    const now = Date.now();
    const s = await ff.status();
    expect(s.accounts[0].forecast).toEqual({ show: false, why: 'no-readings' });
    expect(s.accounts[0].shares).toEqual([]);
    const v = view('1', 'alpha');
    transcript(v.id, reply('a1', v.id, 300));
    const resets = now + 3 * HOUR;
    for (const [minAgo, p] of [[40, 40], [20, 55], [1, 68]] as const) {
      setLimits(t.ctx, '1', reading(p, resets, now - minAgo * MIN));
      observeAccount(t.ctx, '1', now - minAgo * MIN);
    }
    const r = await ff.status();
    const a1 = r.accounts.find((a) => a.id === '1')!;
    expect(a1.forecast.show).toBe(true);
    expect(a1.shares[0]).toMatchObject({ project: 'alpha' });
    expect(a1.how.map((l) => l.text).join(' ')).toMatch(/Worked out from 3 readings/);
  });
});

describe('through the loader and the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restoreEdition: (() => void) | null = null;
  let dir: string;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  const post = (url: string, payload: unknown, headers = browserHeaders(t)) => app.inject({ method: 'POST', url, payload: payload as object, headers });

  beforeAll(async () => {
    t = makeCtx([]);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwffr-'));
    restoreEdition = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /fuel-forecast/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    forecastFor(t.ctx).usage = new TokenUsage(dir);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('is declared as the contract asks: Sessions and cost, both editions, on in both, one store that holds no project data', () => {
    expect(feature).toMatchObject({ id: 'fuel-forecast', group: 'sess', edition: 'both', defaultOn: { home: true, clean: true }, idea: 28 });
    expect(feature.stores?.every((s) => s.perProject === false)).toBe(true);
    expect(featureOn('fuel-forecast')).toBe(true);
  });

  it('on: the status needs a login; the service takes a reading into the history the moment it arrives', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/fuel-forecast' })).statusCode).toBe(401);
    setLimits(t.ctx, '1', reading(30, Date.now() + 3 * HOUR, Date.now() - 20 * MIN));
    setLimits(t.ctx, '1', reading(45, Date.now() + 3 * HOUR, Date.now()));
    expect(historyOf(t.ctx, '1').map((s) => s.percent)).toEqual([30, 45]);
    const r = (await get('/api/fuel-forecast')).json();
    expect(r.accounts[0]).toMatchObject({ id: '1', forecast: { show: true } });
  });

  it('holding a queue is the person\'s: refused from a Claude session, without the stamp or the token, and for an unknown session', async () => {
    const id = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: dir } });
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    try {
      const r = await post('/api/fuel-forecast/hold', { sessionId: id });
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toMatch(/Only you can hold/);
    } finally { setCallingPane(null); }
    expect((await post('/api/fuel-forecast/hold', { sessionId: id }, {})).statusCode).toBe(401);
    const { cookie, 'x-csrf-token': csrf } = browserHeaders(t);
    expect((await post('/api/fuel-forecast/hold', { sessionId: id }, { cookie, 'x-csrf-token': csrf })).statusCode).toBe(403); // no Apache stamp
    expect((await post('/api/fuel-forecast/hold', { sessionId: 'nobody' })).statusCode).toBe(404);
    expect((await post('/api/fuel-forecast/hold', { sessionId: id })).statusCode).toBe(409); // no Up next list for a session CodeWorks did not start
  });

  it('off: every route answers the marked 404 and the history stops growing', async () => {
    expect((await setFeature(app, t, 'fuel-forecast', false)).statusCode).toBe(200);
    const r = await get('/api/fuel-forecast');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('fuel-forecast');
    expect((await post('/api/fuel-forecast/hold', { sessionId: 'x' })).statusCode).toBe(404);
    // Its own service has stopped. The shared record is kept current by whichever of the two features is on, so the claim is
    // made for the case where the other one (the Hard fuel stop, off at home) is off too, and the opposite is shown after it.
    expect(featureOn('fuel-stop')).toBe(false);
    const n = historyOf(t.ctx, '1').length;
    setLimits(t.ctx, '1', reading(60, Date.now() + 3 * HOUR, Date.now() + 1000));
    expect(historyOf(t.ctx, '1').length).toBe(n);
    expect((await setFeature(app, t, 'fuel-stop', true)).statusCode).toBe(200);
    setLimits(t.ctx, '1', reading(65, Date.now() + 3 * HOUR, Date.now() + 2000));
    expect(historyOf(t.ctx, '1').length).toBe(n + 1); // the fuel stop's service takes the reading into the same history
    expect((await setFeature(app, t, 'fuel-stop', false)).statusCode).toBe(200);
    expect((await setFeature(app, t, 'fuel-forecast', true)).statusCode).toBe(200);
    expect((await get('/api/fuel-forecast')).statusCode).toBe(200);
  });
});
