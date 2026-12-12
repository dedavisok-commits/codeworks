import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import modRoutes from '../src/routes/mod.js';
import v2Routes from '../src/routes/v2.js';
import { HOOK_TOKEN } from '../src/config.js';
import { accounts, SECOND } from '../src/services/accounts.js';
import { limitsOf, noteCredits, reportToLimits, restoreAccountLimits, setLimits, startAccountLimitsPoller, type Limits } from '../src/services/accountLimits.js';
import { parseResetTime, parseUsage } from '../src/services/usageReport.js';
import { makeCtx, type TestCtx } from './testctx.js';

const future = (ms = 3_600_000) => new Date(Date.now() + ms).toISOString();
const win = (percent: number, ms?: number) => ({ percent, resetsAt: future(ms) });

let t: TestCtx;
let app: FastifyInstance;
beforeAll(async () => { t = makeCtx(); app = await buildApp(t.ctx, [modRoutes, v2Routes]); });
afterAll(async () => { await app.close(); await t.cleanup(); });

describe('setLimits / limitsOf', () => {
  it('Main keeps snapshot.limits, kv limits and the old broadcast; claude2 has its own key; both broadcast accountLimits', () => {
    const sent: Array<Record<string, unknown>> = [];
    t.ctx.bus.on('broadcast', (m) => sent.push(m));
    const main: Limits = { at: 1, fiveHour: win(20), week: win(30), source: 'mod' };
    const two: Limits = { at: 2, fiveHour: win(60), week: win(5), source: 'mod' };
    setLimits(t.ctx, '1', main);
    setLimits(t.ctx, '2', two);
    t.ctx.bus.removeAllListeners('broadcast');
    expect(t.ctx.snapshot.limits).toEqual(main);
    expect(limitsOf(t.ctx, '1')).toEqual(main);
    expect(limitsOf(t.ctx, '2')).toEqual(two);
    expect(t.ctx.kv.get('limits', null)).toEqual(main);
    expect(t.ctx.kv.get('limits:2', null)).toEqual(two);
    expect(sent.filter((m) => m.t === 'limits')).toEqual([{ t: 'limits', limits: main }]);
    expect(sent.filter((m) => m.t === 'accountLimits')).toEqual([{ t: 'accountLimits', account: '1', limits: main }, { t: 'accountLimits', account: '2', limits: two }]);
  });
  it('counts credits per account', () => {
    setLimits(t.ctx, '2', { at: Date.now(), fiveHour: win(100), week: win(10), source: 'mod' });
    expect(t.ctx.kv.get('credits:2', null)).toMatchObject({ windows: ['fiveHour'] });
    setLimits(t.ctx, '1', { at: Date.now(), fiveHour: win(10), week: win(10), source: 'mod' });
    expect(t.ctx.kv.get('credits', null)).toBeNull();
    expect(t.ctx.kv.get('credits:2', null)).not.toBeNull();
    noteCredits(t.ctx, { fiveHour: win(100), week: null }, Date.now(), '1');
    expect(t.ctx.kv.get('credits', null)).toMatchObject({ windows: ['fiveHour'] });
    setLimits(t.ctx, '2', { at: Date.now(), fiveHour: win(5), week: win(5), source: 'mod' });
    expect(t.ctx.kv.get('credits:2', null)).toBeNull();
    expect(t.ctx.kv.get('credits', null)).not.toBeNull();
  });
  it('a restart brings back both accounts\' readings', () => {
    const c = makeCtx();
    const a: Limits = { at: 5, fiveHour: win(1), week: win(2) };
    const b: Limits = { at: 6, fiveHour: win(100), week: win(3) };
    c.ctx.kv.set('limits', a);
    c.ctx.kv.set('limits:2', b);
    restoreAccountLimits(c.ctx);
    expect(c.ctx.snapshot.limits).toEqual(a);
    expect(limitsOf(c.ctx, '2')).toEqual(b);
    expect(c.ctx.kv.get('credits:2', null)).toMatchObject({ since: 6 });
    expect(c.ctx.kv.get('credits', null)).toBeNull();
    void c.cleanup();
  });
});

describe('/api/mod/usage picks the account from configDir', () => {
  const post = (body: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/mod/usage', payload: { sessionId: 's1', ...body }, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
  const rl = (p: number) => ({ rateLimits: [{ kind: 'five_hour', percentUsed: p, resetsAt: future() }, { kind: 'seven_day', percentUsed: p + 1, resetsAt: future(86_400_000) }] });
  it('claude2\'s folder lands on claude2 only', async () => {
    const before = limitsOf(t.ctx, '1');
    await post({ ...rl(42), configDir: SECOND.dir });
    expect(limitsOf(t.ctx, '2')).toMatchObject({ fiveHour: { percent: 42 }, week: { percent: 43 }, source: 'mod' });
    expect(limitsOf(t.ctx, '1')).toEqual(before);
  });
  it('an empty folder or ~/.claude is Main', async () => {
    await post({ ...rl(11), configDir: '' });
    expect(limitsOf(t.ctx, '1')).toMatchObject({ fiveHour: { percent: 11 } });
    await post({ ...rl(12), configDir: SECOND.dir.replace('.claude2', '.claude') });
    expect(limitsOf(t.ctx, '1')).toMatchObject({ fiveHour: { percent: 12 } });
  });
  it('any other folder is dropped, never written to Main', async () => {
    const before = limitsOf(t.ctx, '1');
    const two = limitsOf(t.ctx, '2');
    const r = await post({ ...rl(99), configDir: '/tmp/somewhere-else' });
    expect(r.statusCode).toBe(200);
    await post({ ...rl(98), configDir: 7 });
    expect(limitsOf(t.ctx, '1')).toEqual(before);
    expect(limitsOf(t.ctx, '2')).toEqual(two);
  });
  it('an old mod (no configDir) goes by the session\'s account', async () => {
    const spy = vi.spyOn(t.ctx.sessions, 'get').mockImplementation(((id: string) => (id === 's1' ? { id, account: '2' } : undefined)) as never);
    await post(rl(55));
    expect(limitsOf(t.ctx, '2')).toMatchObject({ fiveHour: { percent: 55 } });
    spy.mockImplementation((() => undefined) as never);
    await post(rl(13));
    expect(limitsOf(t.ctx, '1')).toMatchObject({ fiveHour: { percent: 13 } });
    spy.mockRestore();
  });
});

describe('/api/limits and /api/usage/credits', () => {
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie }, remoteAddress: '127.0.0.1' });
  it('answers Main\'s as before plus byAccount', async () => {
    const j = (await get('/api/limits')).json() as { limits: Limits; credits: unknown; byAccount: Record<string, { limits: Limits | null; credits: unknown }> };
    expect(j.limits).toEqual(limitsOf(t.ctx, '1'));
    expect(j.byAccount['1'].limits).toEqual(j.limits);
    if (accounts().length > 1) expect(j.byAccount['2'].limits).toEqual(limitsOf(t.ctx, '2'));
    else expect(j.byAccount['2']).toBeUndefined();
  });
  it('credits per account, with no token count when there are two accounts', async () => {
    t.ctx.kv.set('credits:2', { since: Date.now() - 1000, windows: ['week'], until: Date.now() + 100_000 });
    t.ctx.kv.set('credits', null);
    const two = (await get('/api/usage/credits?account=2')).json() as { credits: Record<string, unknown> | null };
    expect(two.credits).toMatchObject({ windows: ['week'] });
    if (accounts().length > 1) expect(two.credits).not.toHaveProperty('tokensSince');
    expect(((await get('/api/usage/credits')).json() as { credits: unknown }).credits).toBeNull();
  });
});

describe('parseResetTime', () => {
  // A fixed zone that is not UTC (the tests' own zone), so a reading that slipped to UTC would fail.
  let now = 0;
  let tz: string | undefined;
  beforeAll(() => { tz = process.env.TZ; process.env.TZ = 'Asia/Tokyo'; now = new Date(2026, 9, 18, 12, 0).getTime(); });
  afterAll(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  it('reads "Oct 18, 6:45pm (Asia/Tokyo)" in this box\'s local time', () => {
    expect(parseResetTime('Oct 18, 6:45pm (Asia/Tokyo)', now)).toBe(new Date(2026, 9, 18, 18, 45).toISOString());
    expect(parseResetTime('Oct 19, 12:20am (Asia/Tokyo)', now)).toBe(new Date(2026, 9, 19, 0, 20).toISOString());
    expect(parseResetTime('Oct 20, 12pm', now)).toBe(new Date(2026, 9, 20, 12, 0).toISOString());
    expect(parseResetTime('Nov 2, 3pm (Asia/Tokyo)', now)).toBe(new Date(2026, 10, 2, 15, 0).toISOString());
  });
  it('goes to next year when this year\'s date is more than a day gone', () => {
    expect(parseResetTime('Jan 3, 9am (Asia/Tokyo)', now)).toBe(new Date(2027, 0, 3, 9, 0).toISOString());
    expect(parseResetTime('Oct 17, 9pm', now)).toBe(new Date(2026, 9, 17, 21, 0).toISOString()); // within a day: still this year
  });
  it('a time with no date is today, or tomorrow once past; junk is empty', () => {
    expect(parseResetTime('7pm (Asia/Tokyo)', now)).toBe(new Date(2026, 9, 18, 19, 0).toISOString());
    expect(parseResetTime('9am', now)).toBe(new Date(2026, 9, 19, 9, 0).toISOString());
    expect(parseResetTime('soon', now)).toBe('');
    expect(parseResetTime('Foo 3, 9am', now)).toBe('');
    expect(parseResetTime('Oct 18, 13pm', now)).toBe('');
  });
  it('a time that only just passed is still today; a time in another zone is not read', () => {
    const at = new Date(2026, 9, 18, 15, 20).getTime();
    expect(parseResetTime('3pm', at)).toBe(new Date(2026, 9, 18, 15, 0).toISOString());
    expect(parseResetTime('Oct 18, 6:45pm (Europe/London)', at)).toBe('');
  });
  it('a used-up window whose reset time could not be read is no reading', () => {
    expect(reportToLimits({ text: '', windows: [{ label: 'Current session', percent: 100, resets: '??' }], contributors: [], fetchedAt: 0 })).toBeNull();
    expect(reportToLimits({ text: '', windows: [{ label: 'Current session', percent: 40, resets: '??' }], contributors: [], fetchedAt: 0 })?.fiveHour).toEqual({ percent: 40, resetsAt: '' });
  });
  it('parseUsage adds resetsAt to each window', () => {
    const r = parseUsage('Current session: 12% used · resets Oct 18, 6:45pm (Asia/Tokyo)\nCurrent week (all models): 33% used · resets Oct 24, 9am (Asia/Tokyo)\n', now);
    expect(r.windows[0]).toMatchObject({ percent: 12, resets: 'Oct 18, 6:45pm (Asia/Tokyo)', resetsAt: new Date(2026, 9, 18, 18, 45).toISOString() });
    expect(r.windows[1].resetsAt).toBe(new Date(2026, 9, 24, 9, 0).toISOString());
  });
});

describe('the idle fallback', () => {
  const report = (s: number, w: number) => ({ text: '', contributors: [], fetchedAt: 0, windows: [
    { label: 'Current session', percent: s, resets: 'x', resetsAt: future() },
    { label: 'Current week (all models)', percent: w, resets: 'y', resetsAt: future(86_400_000) },
    { label: 'Current week (Sonnet only)', percent: 99, resets: 'z', resetsAt: future() },
  ] });
  const setup = () => {
    const c = makeCtx();
    let clock = 1_000_000_000_000;
    const run = vi.fn(async (a: string) => (a === '2' ? report(8, 9) : report(1, 2)) as never);
    const signedIn = vi.fn(async (a: string) => a !== '2' || true);
    const p = startAccountLimitsPoller(c.ctx, { run: run as never, signedIn: signedIn as never, accountIds: () => ['1', '2'], now: () => clock, firstMs: 1e9, intervalMs: 1e9 });
    return { c, p, run, signedIn, advance: (ms: number) => { clock += ms; }, clock: () => clock };
  };
  it('reportToLimits takes the session and all-models week windows', () => {
    const l = reportToLimits(report(8, 9), 5)!;
    expect(l).toMatchObject({ at: 5, source: 'usage', fiveHour: { percent: 8 }, week: { percent: 9 } });
    expect(reportToLimits({ text: '', windows: [], contributors: [], fetchedAt: 0 })).toBeNull();
  });
  it('fills in an account with no reading, with source usage', async () => {
    const { c, p, run } = setup();
    await p.tick();
    expect(run).toHaveBeenCalledTimes(2);
    expect(limitsOf(c.ctx, '2')).toMatchObject({ source: 'usage', fiveHour: { percent: 8 }, week: { percent: 9 } });
    expect(limitsOf(c.ctx, '1')).toMatchObject({ source: 'usage', fiveHour: { percent: 1 } });
    p.stop(); void c.cleanup();
  });
  it('leaves a fresh reading alone, and asks again once it is older than 10 minutes', async () => {
    const { c, p, run, advance, clock } = setup();
    setLimits(c.ctx, '2', { at: clock() - 60_000, fiveHour: win(50), week: win(50), source: 'mod' });
    setLimits(c.ctx, '1', { at: clock() - 60_000, fiveHour: win(50), week: win(50), source: 'mod' });
    await p.tick();
    expect(run).not.toHaveBeenCalled();
    advance(11 * 60_000);
    await p.tick();
    expect(run).toHaveBeenCalledTimes(2);
    expect(limitsOf(c.ctx, '2')).toMatchObject({ source: 'usage', fiveHour: { percent: 8 } });
    p.stop(); void c.cleanup();
  });
  it('a signed-out account, and a failed or empty report, change nothing', async () => {
    const { c, p, run, signedIn } = setup();
    signedIn.mockImplementation(async (a: string) => a === '1');
    run.mockImplementation((async (a: string) => (a === '1' ? null : report(1, 1))) as never);
    await p.tick();
    expect(limitsOf(c.ctx, '1')).toBeNull();
    expect(limitsOf(c.ctx, '2')).toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
    run.mockImplementation((async () => ({ text: '', windows: [], contributors: [], fetchedAt: 0 })) as never);
    signedIn.mockImplementation(async () => true);
    await p.tick();
    expect(limitsOf(c.ctx, '1')).toBeNull();
    run.mockImplementation((async () => { throw new Error('boom'); }) as never);
    await p.tick(); // does not throw
    p.stop(); void c.cleanup();
  });
  it('never overwrites a mod reading that lands while the report runs', async () => {
    const { c, p, run, clock } = setup();
    run.mockImplementation((async (a: string) => { if (a === '1') setLimits(c.ctx, '1', { at: clock(), fiveHour: win(77), week: win(1), source: 'mod' }); return report(1, 1); }) as never);
    await p.tick();
    expect(limitsOf(c.ctx, '1')).toMatchObject({ source: 'mod', fiveHour: { percent: 77 } });
    p.stop(); void c.cleanup();
  });
});

describe('Up next uses the job\'s session\'s account', () => {
  it('limitsOf by account gives each its own windows', () => {
    const c = makeCtx();
    setLimits(c.ctx, '1', { at: 1, fiveHour: win(100), week: null });
    setLimits(c.ctx, '2', { at: 1, fiveHour: win(3), week: null });
    expect(limitsOf(c.ctx, '1')?.fiveHour?.percent).toBe(100);
    expect(limitsOf(c.ctx, '2')?.fiveHour?.percent).toBe(3);
    void c.cleanup();
  });
});
