import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setLimits } from '../../src/services/accountLimits.js';
import { tokenUsage } from '../../src/services/tokenUsage.js';
import featureRoutes from '../../src/routes/features.js';
import { featureOn, loadFeatures, setFeatureOnForTests, stopFeatures } from '../../src/features/loader.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { feature } from '../../src/features/repeats/index.js';
import { warningsFor, approvalOf, checkInput, MAX_PER_PROJECT, MIN_INTERVAL_MS, nextDue, promptFor, scheduleOf, type RepeatJob } from '../../src/features/repeats/job.js';
import { jobOf, listJobs, saveJobs } from '../../src/features/repeats/store.js';
import { LATE_GRACE_MS, Repeater, STUCK_MS } from '../../src/features/repeats/run.js';
import { fuelFor } from '../../src/features/fuel-stop/fuel.js';
import { browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Repeating jobs: what a job is and every check on one, the owner-only routes, and the runner's skip rules.
// Invented projects in a throwaway folder; Sessions.start and the token count are stood in for.
const HOUR = 3_600_000;
let t: TestCtx;
let root: string;
let proj: string;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrep-')));
  proj = path.join(root, 'demo');
  fs.mkdirSync(proj);
  t = makeCtx([root]);
});
afterAll(async () => { await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

const input = (o: Record<string, unknown> = {}) => ({ project: proj, name: 'Weekly check', schedule: 'weekdays at 6am', text: 'Check for security updates and report.', ...o });

it('warns that an accept-edits run is unattended and may edit files, and says nothing of the kind for the other modes', () => {
  const ctx = { snapshot: {} } as never;
  expect(warningsFor(ctx, '1', true, 'acceptEdits').some((w) => /accept-edits mode.*edit files without asking/.test(w))).toBe(true);
  for (const m of ['plan', 'manual', undefined] as const) expect(warningsFor(ctx, '1', true, m).some((w) => /accept-edits/.test(w))).toBe(false);
});

describe('the schedule and the checks on a job', () => {
  it('holds a schedule to no faster than hourly', () => {
    expect(scheduleOf('hourly', Date.now()).cron).toBe('0 * * * *');
    expect(() => scheduleOf('*/30 * * * *', Date.now())).toThrow(/at most once an hour/);
    expect(() => scheduleOf('0,10 6 * * *', Date.now())).toThrow(/at most once an hour/);
    expect(() => scheduleOf('nonsense', Date.now())).toThrow(/not a schedule/);
    expect(MIN_INTERVAL_MS).toBe(HOUR);
  });

  it('accepts a good job and fills the defaults; refuses bad values in plain words', () => {
    const f = checkInput(t.ctx, input(), Date.now());
    expect(f).toMatchObject({ project: proj, name: 'Weekly check', cron: '0 6 * * 1-5', model: 'sonnet', mode: 'manual', account: '1', maxAccountPercent: 50 });
    const bad = (o: Record<string, unknown>, re: RegExp) => expect(() => checkInput(t.ctx, input(o), Date.now())).toThrow(re);
    bad({ name: '' }, /name/);
    bad({ name: 'a"b' }, /name/);
    bad({ text: '   ' }, /Write the message/);
    bad({ text: 'x'.repeat(8001) }, /at most/);
    bad({ text: 'hello\u0007' }, /control character/);
    bad({ mode: 'bypassPermissions' }, /never runs in Bypass/);
    bad({ mode: 'auto' }, /mode/);
    bad({ model: 'gpt' }, /model/);
    bad({ tokenCap: 5 }, /token limit/);
    bad({ maxAccountPercent: 0 }, /account level/);
    bad({ project: path.join(root, 'nothere') }, /no longer exists/);
    bad({ project: root }, /not one/);
  });

  it('no place or name is refused by an off-limits section any more (the rule was removed, 2026-12-05)', () => {
    const rule = path.join(root, 'CLAUDE.md');
    fs.writeFileSync(rule, '## HARD RULE: Secretplace is OFF LIMITS\n\n**Off limits:**\n- **Secretplace on this box**: `' + proj + '`, its database `hiddendb`.\n');
    try {
      expect(checkInput(t.ctx, input(), Date.now()).project).toBe(proj);
      expect(checkInput(t.ctx, input({ text: 'look in hiddendb please' }), Date.now()).text).toBe('look in hiddendb please');
    } finally { fs.rmSync(rule); }
  });

  it('the approval is a fingerprint of exactly what is sent and when', () => {
    const f = checkInput(t.ctx, input(), Date.now());
    expect(approvalOf(f)).toBe(approvalOf({ ...f }));
    for (const change of [{ text: f.text + '.' }, { cron: '0 7 * * 1-5' }, { tokenCap: f.tokenCap + 1 }, { model: 'opus' }, { project: '/elsewhere' }]) expect(approvalOf({ ...f, ...change })).not.toBe(approvalOf(f));
    expect(promptFor(f)).toContain(f.text);
    expect(promptFor(f)).toContain('Nobody is watching');
  });

  it('a stored record is rebuilt field by field: a damaged one loses what is wrong and never throws', () => {
    expect(jobOf(null)).toBeNull();
    expect(jobOf({ id: 'x' })).toBeNull();
    const f = checkInput(t.ctx, input(), Date.now());
    const j = jobOf({ ...f, id: 'a1', addedAt: 1, nextAt: 5, paused: false, mode: 'bypassPermissions', tokenCap: 1, maxAccountPercent: 900, runs: [{ at: 1, status: 'weird' }, { at: 2, status: 'done', tokens: 4 }] });
    expect(j).toMatchObject({ mode: 'manual', tokenCap: 100_000, maxAccountPercent: 1 });
    expect(j?.runs).toEqual([{ at: 2, status: 'done', tokens: 4 }]);
  });
});

describe('the routes: the owner only', () => {
  let app: FastifyInstance;
  let restore: (() => void) | null = null;
  let rt: TestCtx;
  const h = () => browserHeaders(rt);
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers: h() });

  beforeAll(async () => {
    rt = makeCtx([root]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(rt.ctx);
    expect(f.problems.filter((p) => /repeats/.test(p))).toEqual([]);
    app = await buildApp(rt.ctx, [featureRoutes, f.routes]);
  });
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore?.(); await app.close(); await rt.cleanup(); });
  beforeEach(() => saveJobs(rt.ctx, []));

  it('is declared as the contract asks: Sessions and cost, both editions, on to start with, owner-only data', () => {
    expect(feature).toMatchObject({ id: 'repeats', group: 'sess', edition: 'both', defaultOn: { home: true, clean: true }, idea: 18 });
    expect(feature.stores?.[0]).toMatchObject({ perProject: true, where: 'kv' });
  });

  it('shows the next run from the stored due time, so a time just taken is not shown as next', async () => {
    const now = Date.now();
    const f = checkInput(rt.ctx, input(), now);
    const taken = nextDue(f.cron, now)!; // as if the timer had just claimed this slot and moved nextAt on
    const after = nextDue(f.cron, taken)!;
    saveJobs(rt.ctx, [{ id: 'n1', ...f, paused: false, addedAt: 1, nextAt: after, runs: [{ at: taken, status: 'running', sessionId: 'S1' }] }]);
    const j = (await call('GET', '/api/repeats')).json().jobs[0];
    expect(j.next[0]).toBe(after);
    expect(j.next).toHaveLength(3);
    expect(j.next[1]).toBeGreaterThan(after);
  });
  it('previews exactly what it would send, then adds only with that approval', async () => {
    const pre = await call('POST', '/api/repeats/preview', input());
    expect(pre.statusCode).toBe(200);
    const p = pre.json();
    expect(p.sends).toContain('Check for security updates and report.');
    expect(p.next).toHaveLength(5);
    expect(listJobs(rt.ctx)).toEqual([]); // a preview adds nothing
    expect((await call('POST', '/api/repeats', input())).statusCode).toBe(409); // no approval
    expect((await call('POST', '/api/repeats', { ...input({ text: 'Something else' }), approval: p.approval })).statusCode).toBe(409); // changed after the preview
    const added = await call('POST', '/api/repeats', { ...input(), approval: p.approval });
    expect(added.statusCode).toBe(200);
    expect(added.json()).toMatchObject({ name: 'Weekly check', paused: false, sends: p.sends });
    expect(listJobs(rt.ctx)).toHaveLength(1);
    const list = (await call('GET', `/api/repeats?project=${encodeURIComponent(proj)}`)).json();
    expect(list.jobs).toHaveLength(1);
    expect(list).toMatchObject({ maxPerProject: MAX_PER_PROJECT, minIntervalMinutes: 60 });
  });

  it('caps jobs per project', async () => {
    for (let i = 0; i < MAX_PER_PROJECT; i++) {
      const o = input({ name: `Job ${i}` });
      const p = (await call('POST', '/api/repeats/preview', o)).json();
      expect((await call('POST', '/api/repeats', { ...o, approval: p.approval })).statusCode).toBe(200);
    }
    const o = input({ name: 'One too many' });
    const p = (await call('POST', '/api/repeats/preview', o)).json();
    const r = await call('POST', '/api/repeats', { ...o, approval: p.approval });
    expect(r.statusCode).toBe(429);
    expect(r.json().error).toMatch(/at most 5/);
  });

  it('pauses, resumes and deletes; a resume does not run a time that passed', async () => {
    const o = input();
    const p = (await call('POST', '/api/repeats/preview', o)).json();
    const id = (await call('POST', '/api/repeats', { ...o, approval: p.approval })).json().id as string;
    expect((await call('PATCH', `/api/repeats/${id}`, { paused: true })).json()).toMatchObject({ paused: true, next: [] });
    saveJobs(rt.ctx, listJobs(rt.ctx).map((j) => ({ ...j, nextAt: 1 })));
    const back = (await call('PATCH', `/api/repeats/${id}`, { paused: false })).json();
    expect(back.paused).toBe(false);
    expect(back.nextAt).toBeGreaterThan(Date.now());
    expect((await call('PATCH', `/api/repeats/${id}`, { paused: 'yes' })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/repeats/nope', { paused: true })).statusCode).toBe(404);
    expect((await call('DELETE', `/api/repeats/${id}`)).statusCode).toBe(200);
    expect(listJobs(rt.ctx)).toEqual([]);
  });

  it('the preview says which guards will not act; the list matches a project by its real path', async () => {
    const pre = (await call('POST', '/api/repeats/preview', input())).json();
    expect(pre.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/no 5-hour usage reading/), expect.stringMatching(/fuel stop is off/), 'Runs use the Main account.']));
    const p2 = (await call('POST', '/api/repeats/preview', input())).json();
    await call('POST', '/api/repeats', { ...input(), approval: p2.approval });
    const link = path.join(root, 'demolink');
    try { fs.symlinkSync(proj, link); } catch { /* made already */ }
    expect((await call('GET', `/api/repeats?project=${encodeURIComponent(link)}`)).json().jobs).toHaveLength(1);
  });

  it('Delete presses Escape in an open run of that job', async () => {
    const sent: Array<[string, string[]]> = [];
    vi.spyOn(rt.ctx.tmux, 'sendKeys').mockImplementation(async (n: string, k: string[]) => { sent.push([n, k]); });
    vi.spyOn(rt.ctx.sessions, 'get').mockReturnValue({ id: 'S9', tmux: 'cw-demo-9', status: 'working' } as never);
    vi.spyOn(rt.ctx.sessions, 'starterOf').mockReturnValue({ repeat: { id: 'j9' } } as never);
    saveJobs(rt.ctx, [{ id: 'j9', ...checkInput(rt.ctx, input(), Date.now()), paused: false, addedAt: 1, nextAt: null, runs: [{ at: 1, status: 'running', sessionId: 'S9' }] }]);
    expect((await call('DELETE', '/api/repeats/j9')).statusCode).toBe(200);
    expect(sent).toEqual([['cw-demo-9', ['Escape']]]);
    expect(listJobs(rt.ctx)).toEqual([]);
    vi.restoreAllMocks();
  });

  it('only the person: a Claude session, a call without the browser stamp or without the token is refused, on every route', async () => {
    const o = input();
    const p = (await call('POST', '/api/repeats/preview', o)).json();
    const routes: Array<['GET' | 'POST' | 'PATCH' | 'DELETE', string, unknown?]> = [['GET', '/api/repeats'], ['POST', '/api/repeats/preview', o], ['POST', '/api/repeats', { ...o, approval: p.approval }], ['PATCH', '/api/repeats/x', { paused: true }], ['DELETE', '/api/repeats/x']];
    for (const [method, url, payload] of routes) {
      setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
      try { const r = await call(method, url, payload); expect(r.statusCode, `${method} ${url} session`).toBe(403); expect(r.json().error).toMatch(/Only you can/); } finally { setCallingPane(null); }
      const mk = (headers: Record<string, string>) => app.inject({ method, url, ...(payload !== undefined ? { payload: payload as object } : {}), headers });
      expect((await mk({})).statusCode, `${method} ${url} no login`).toBe(401);
      expect((await mk({ cookie: rt.cookie, 'x-csrf-token': rt.csrf })).statusCode, `${method} ${url} no stamp`).toBe(403);
      const { 'x-csrf-token': _drop, ...noToken } = h();
      expect((await mk(noToken)).statusCode, `${method} ${url} no csrf`).toBe(403);
    }
    expect(listJobs(rt.ctx)).toEqual([]);
  });
});

describe('a run is a helper of its job', () => {
  it('is recorded as opened by the job, which no session id equals, and shows as "helper of repeat <name>"', () => {
    const x = makeCtx([root]);
    try {
      const id = '11111111-2222-3333-4444-555555555555';
      (x.ctx.sessions as unknown as { noteStarter(id: string, o: unknown): void }).noteStarter(id, { repeat: { id: 'j1', name: 'Weekly check' } });
      expect(x.ctx.sessions.starterOf(id)).toMatchObject({ by: 'repeat Weekly check', byId: 'repeat:j1', repeat: { id: 'j1', name: 'Weekly check' } });
      expect(x.ctx.sessions.helperMark(id)).toEqual({ of: 'repeat Weekly check' });
      // a start with neither a starter nor a repeat leaves no record: the session is the owner's
      (x.ctx.sessions as unknown as { noteStarter(id: string, o: unknown): void }).noteStarter('22222222-2222-3333-4444-555555555555', {});
      expect(x.ctx.sessions.starterOf('22222222-2222-3333-4444-555555555555')).toBeUndefined();
    } finally { void x.cleanup(); }
  });
});

describe('the runner', () => {
  const T0 = Date.UTC(2026, 10, 9, 11, 0); // inside a due minute
  let rt: TestCtx;
  let now = T0;
  let starts: Array<Record<string, unknown>>;
  let views: Record<string, Record<string, unknown>>;
  let recs: Record<string, { at: number; repeat?: { id: string } }>;
  let tokens: number;
  let keys: Array<[string, string[]]>;
  let helpers: Array<Record<string, unknown>>;
  const job = (o: Partial<RepeatJob> = {}): RepeatJob => ({ id: 'j1', ...checkInput(rt.ctx, input(), T0), paused: false, addedAt: T0 - 5 * HOUR, nextAt: T0 - 1000, runs: [], ...o });
  const repeater = () => new Repeater(rt.ctx, () => now);

  beforeEach(() => {
    rt = makeCtx([root]);
    now = T0; starts = []; views = {}; recs = {}; tokens = 0; keys = []; helpers = [];
    vi.spyOn(rt.ctx.sessions, 'start').mockImplementation(async (o) => { starts.push(o as never); return { tmux: 'cw-demo-9', sessionId: 'sess-1' }; });
    vi.spyOn(rt.ctx.sessions, 'get').mockImplementation(((id: string) => views[id]) as never);
    vi.spyOn(rt.ctx.sessions, 'starterOf').mockImplementation(((id: string) => recs[id]) as never);
    vi.spyOn(rt.ctx.sessions, 'runningHelpers').mockImplementation((() => helpers) as never);
    vi.spyOn(rt.ctx.sessions, 'ingest').mockImplementation((() => ({})) as never);
    vi.spyOn(rt.ctx.tmux, 'sendKeys').mockImplementation(async (n: string, k: string[]) => { keys.push([n, k]); });
    vi.spyOn(tokenUsage, 'forProject').mockImplementation((async () => ({ session: { total: tokens } })) as never);
  });
  afterEach(async () => { vi.restoreAllMocks(); await rt.cleanup(); });

  it('runs a due job once as a helper of the job, with the exact text, in its project, never in Bypass or with a snapshot', async () => {
    saveJobs(rt.ctx, [job()]);
    await repeater().tick();
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ project: proj, model: 'sonnet', permissionMode: 'manual', snapshot: false, allowBypass: false, account: '1', repeat: { id: 'j1', name: 'Weekly check' } });
    expect(starts[0].prompt).toBe(promptFor(job()));
    expect(starts[0].starter).toBeUndefined();
    const j = listJobs(rt.ctx)[0];
    expect(j.runs).toMatchObject([{ status: 'running', sessionId: 'sess-1' }]);
    expect(j.nextAt).toBeGreaterThan(now);
    await repeater().tick(); // not due again
    expect(starts).toHaveLength(1);
  });

  it('does nothing for a paused job, a job not yet due, or a job in the future', async () => {
    saveJobs(rt.ctx, [job({ id: 'a', paused: true }), job({ id: 'b', nextAt: now + 1000 })]);
    await repeater().tick();
    expect(starts).toEqual([]);
  });

  it('leaves out a run CodeWorks missed instead of running it late', async () => {
    saveJobs(rt.ctx, [job({ nextAt: now - LATE_GRACE_MS - 1000 })]);
    await repeater().tick();
    expect(starts).toEqual([]);
    expect(listJobs(rt.ctx)[0].runs).toMatchObject([{ status: 'missed', why: expect.stringMatching(/^CodeWorks was not running/) }]);
    expect(listJobs(rt.ctx)[0].nextAt).toBeGreaterThan(now);
  });

  it('a time that passed while CodeWorks ran but the feature was switched off is missed for that reason', async () => {
    rt.ctx.health.startedAt = T0 - 5 * HOUR;
    saveJobs(rt.ctx, [job({ nextAt: now - LATE_GRACE_MS - 1000 })]);
    await repeater().tick();
    expect(starts).toEqual([]);
    expect(listJobs(rt.ctx)[0].runs).toMatchObject([{ status: 'missed', why: expect.stringMatching(/^Repeating jobs was switched off at that time/) }]);
  });

  it('skips while its last run is open, and while another job runs (one at a time)', async () => {
    const open = { at: T0 - 1000, status: 'running' as const, sessionId: 'sess-0' };
    views['sess-0'] = { id: 'sess-0', status: 'working', project: 'demo', tmux: 'cw-demo-1' };
    recs['sess-0'] = { at: T0 - 1000, repeat: { id: 'a' } };
    saveJobs(rt.ctx, [job({ id: 'a', runs: [open] }), job({ id: 'b', project: proj })]);
    await repeater().tick();
    expect(starts).toEqual([]);
    const [a, b] = listJobs(rt.ctx);
    expect(a.runs.map((r) => r.status)).toEqual(['running', 'skipped']); // still open, and the due time is left out
    expect(b.runs).toMatchObject([{ status: 'skipped', why: expect.stringMatching(/only one runs at a time/) }]);
  });

  it('skips while the account window is above the job level, and runs again under it', async () => {
    setLimits(rt.ctx, '1', { at: now, fiveHour: { percent: 62, resetsAt: new Date(now + HOUR).toISOString() }, week: null, source: 'mod' });
    saveJobs(rt.ctx, [job()]);
    await repeater().tick();
    expect(starts).toEqual([]);
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'skipped', why: expect.stringMatching(/62%.*50%/) });
    setLimits(rt.ctx, '1', { at: now, fiveHour: { percent: 10, resetsAt: new Date(now + HOUR).toISOString() }, week: null, source: 'mod' });
    saveJobs(rt.ctx, [job()]);
    await repeater().tick();
    expect(starts).toHaveLength(1);
  });

  it('skips when the window is exactly at the job level, and says "at or above"', async () => {
    setLimits(rt.ctx, '1', { at: now, fiveHour: { percent: 50, resetsAt: new Date(now + HOUR).toISOString() }, week: null, source: 'mod' });
    saveJobs(rt.ctx, [job()]);
    await repeater().tick();
    expect(starts).toEqual([]);
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'skipped', why: "The account's 5-hour window is at 50%, at or above this job's level of 50%." });
  });

  it('is paused by the fuel stop like Up next, and not when that feature is off', async () => {
    const restore = setEditionForTests('clean'); // the fuel stop is on to start with in the clean edition
    try {
      await loadFeatures(rt.ctx);
      expect(featureOn('fuel-stop')).toBe(true);
      vi.spyOn(fuelFor(rt.ctx), 'holdAccount').mockReturnValue({ text: 'Your 5-hour limit is at 95%; your ceiling is 90%.' });
      saveJobs(rt.ctx, [job()]);
      await repeater().tick();
      expect(starts).toEqual([]);
      expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'skipped', why: expect.stringMatching(/^Paused by the fuel stop\. Your 5-hour limit is at 95%/) });
    } finally { await stopFeatures(); restore(); }
  });

  it('skips the weekly security pass while the Security lane is off, and runs it again once it is on; other jobs are not held', async () => {
    let lane = false;
    const was = setFeatureOnForTests((id) => (id === 'security-lane' ? lane : undefined));
    try {
      saveJobs(rt.ctx, [job({ id: 'w', name: 'Weekly security pass', tag: 'security-weekly' })]);
      await repeater().tick();
      expect(starts).toEqual([]);
      expect(listJobs(rt.ctx)[0]).toMatchObject({ paused: false, runs: [{ status: 'skipped', why: expect.stringMatching(/Security lane is off/) }] });
      saveJobs(rt.ctx, [job({ id: 'o' })]);
      await repeater().tick();
      expect(starts).toHaveLength(1);
      lane = true;
      starts = [];
      saveJobs(rt.ctx, [job({ id: 'w', name: 'Weekly security pass', tag: 'security-weekly' })]);
      await repeater().tick();
      expect(starts).toHaveLength(1);
    } finally { setFeatureOnForTests(was); }
  });

  it('checks the record again before a run: a project that is no longer one pauses the job', async () => {
    saveJobs(rt.ctx, [job({ project: path.join(root, 'gone') })]);
    await repeater().tick();
    expect(starts).toEqual([]);
    expect(listJobs(rt.ctx)[0]).toMatchObject({ paused: true, pausedWhy: expect.stringMatching(/^Paused:/) });
  });

  it('a start that fails is a failed run, never a crash', async () => {
    (rt.ctx.sessions.start as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('claude2 is signed out'));
    saveJobs(rt.ctx, [job()]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'failed', why: expect.stringMatching(/did not start: claude2 is signed out/) });
  });

  it('follows an open run: notes the report, keeps counting, and ends it when the session closes', async () => {
    const run = { at: T0 - 1000, status: 'running' as const, sessionId: 'sess-1', tmux: 'cw-demo-9' };
    views['sess-1'] = { id: 'sess-1', status: 'idle', project: 'demo', tmux: 'cw-demo-9', turnEndedAt: T0 - 500 };
    recs['sess-1'] = { at: T0 - 1000, repeat: { id: 'j1' } };
    tokens = 12345;
    saveJobs(rt.ctx, [job({ runs: [run], nextAt: now + HOUR })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'running', reportedAt: T0 - 500, tokens: 12345 });
    expect(rt.ctx.sessions.ingest).toHaveBeenCalledWith(expect.objectContaining({ kind: 'cw_repeat_done' }));
    // still counted after the report: over the limit now, Escape is pressed
    tokens = 20_000_000;
    await repeater().tick();
    expect(keys).toEqual([['cw-demo-9', ['Escape']]]);
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'stopped' });
  });

  it('a reported run is done once its session closes', async () => {
    views['sess-1'] = { id: 'sess-1', status: 'done', project: 'demo' };
    saveJobs(rt.ctx, [job({ runs: [{ at: T0 - 1000, status: 'running', sessionId: 'sess-1', reportedAt: T0 - 500 }], nextAt: now + HOUR })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'done' });
  });

  it('a run whose session reported back and closed while nobody followed it (the feature was off) is done, not failed', async () => {
    views['sess-1'] = { id: 'sess-1', status: 'done', project: 'demo', turnEndedAt: T0 - 500 };
    recs['sess-1'] = { at: T0 - 1000, repeat: { id: 'j1' } };
    saveJobs(rt.ctx, [job({ runs: [{ at: T0 - 1000, status: 'running', sessionId: 'sess-1' }], nextAt: now + HOUR })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'done', reportedAt: T0 - 500, endedAt: T0 - 500 });
    expect(rt.ctx.sessions.ingest).not.toHaveBeenCalledWith(expect.objectContaining({ payload: expect.objectContaining({ status: 'failed' }) }));
    // The session's timeline gets the same "done" event a report seen live gets.
    expect(rt.ctx.sessions.ingest).toHaveBeenCalledWith(expect.objectContaining({ kind: 'cw_repeat_done', session_id: 'sess-1', payload: expect.objectContaining({ status: 'done' }) }));
  });

  it('Escape goes only to a pane that is still this job\'s helper', async () => {
    views['sess-1'] = { id: 'sess-1', status: 'working', project: 'demo', tmux: 'cw-demo-9' };
    recs['sess-1'] = { at: T0 - 1000, repeat: { id: 'someone-else' } };
    tokens = 100_000;
    saveJobs(rt.ctx, [job({ runs: [{ at: T0 - 1000, status: 'running', sessionId: 'sess-1' }], nextAt: now + HOUR, tokenCap: 100_000 })]);
    await repeater().tick();
    expect(keys).toEqual([]);
    expect(listJobs(rt.ctx)[0].runs[0].status).toBe('stopped');
  });

  it('presses Escape and marks the run stopped at its token limit', async () => {
    const run = { at: T0 - 1000, status: 'running' as const, sessionId: 'sess-1', tmux: 'cw-demo-9' };
    views['sess-1'] = { id: 'sess-1', status: 'working', project: 'demo', tmux: 'cw-demo-9' };
    recs['sess-1'] = { at: T0 - 1000, repeat: { id: 'j1' } };
    tokens = 100_000;
    saveJobs(rt.ctx, [job({ runs: [run], nextAt: now + HOUR, tokenCap: 100_000 })]);
    await repeater().tick();
    expect(keys).toEqual([['cw-demo-9', ['Escape']]]);
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'stopped', why: expect.stringMatching(/100,000 tokens/) });
  });

  it('an owner\'s Delete made while a session starts is not undone, and that session is stopped', async () => {
    saveJobs(rt.ctx, [job(), job({ id: 'keep', name: 'Other', nextAt: now + HOUR })]);
    (rt.ctx.sessions.start as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      saveJobs(rt.ctx, listJobs(rt.ctx).filter((j) => j.id !== 'j1')); // the owner deletes it while the start waits
      return { tmux: 'cw-demo-9', sessionId: 'sess-1' };
    });
    await repeater().tick();
    expect(listJobs(rt.ctx).map((j) => j.id)).toEqual(['keep']);
    expect(keys).toEqual([['cw-demo-9', ['Escape']]]);
  });

  it('a Pause made while a session starts stays, and the time is written before the start (a crash cannot run it twice)', async () => {
    saveJobs(rt.ctx, [job()]);
    let seen: RepeatJob | undefined;
    (rt.ctx.sessions.start as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      seen = listJobs(rt.ctx)[0];
      saveJobs(rt.ctx, listJobs(rt.ctx).map((j) => ({ ...j, paused: true })));
      return { tmux: 'cw-demo-9', sessionId: 'sess-1' };
    });
    await repeater().tick();
    expect(seen?.nextAt).toBeGreaterThan(now);
    expect(seen?.runs).toMatchObject([{ status: 'running' }]);
    expect(seen?.runs[0].sessionId).toBeUndefined();
    expect(listJobs(rt.ctx)[0]).toMatchObject({ paused: true, runs: [{ status: 'running', sessionId: 'sess-1' }] });
  });

  it('after a restart mid-start: the helper is found by its record, else the run fails; nothing starts twice', async () => {
    const run = { at: T0 - 1000, status: 'running' as const };
    saveJobs(rt.ctx, [job({ runs: [run], nextAt: now + HOUR })]);
    helpers = [{ v: { id: 'sess-7', tmux: 'cw-demo-7' }, rec: { repeat: { id: 'j1' }, born: T0 - 500 } }];
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'running', sessionId: 'sess-7' });
    helpers = [];
    saveJobs(rt.ctx, [job({ runs: [{ ...run, at: T0 - 20 * 60_000 }], nextAt: now + HOUR })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'failed', why: expect.stringMatching(/never recorded/) });
    expect(starts).toEqual([]);
  });

  it('a start that throws after its pane was made keeps the run and its limit', async () => {
    (rt.ctx.sessions.start as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      helpers = [{ v: { id: 'sess-8', tmux: 'cw-demo-8' }, rec: { repeat: { id: 'j1' }, born: now } }];
      throw new Error('late failure');
    });
    saveJobs(rt.ctx, [job()]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'running', sessionId: 'sess-8', tmux: 'cw-demo-8' });
  });

  it('three failed runs in a row pause the job', async () => {
    const failed = (at: number) => ({ at, status: 'failed' as const, why: 'x' });
    (rt.ctx.sessions.start as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('no'));
    saveJobs(rt.ctx, [job({ runs: [failed(1), failed(2)] })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0]).toMatchObject({ paused: true, pausedWhy: expect.stringMatching(/3 failed runs/) });
  });

  it('three runs in a row that fail after they started (session ended before it reported back) pause the job too', async () => {
    const failed = (at: number) => ({ at, status: 'failed' as const, why: 'The session ended before it reported back.' });
    saveJobs(rt.ctx, [job({ runs: [failed(1), failed(2), { at: T0 - 1000, status: 'running', sessionId: 'gone' }], nextAt: now + HOUR })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0]).toMatchObject({ paused: true, pausedWhy: expect.stringMatching(/3 failed runs/) });
    saveJobs(rt.ctx, [job({ runs: [failed(1), failed(2), { at: T0 - 20 * 60_000, status: 'running' }], nextAt: now + HOUR })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0]).toMatchObject({ paused: true, runs: [{}, {}, { why: expect.stringMatching(/never recorded/) }] });
    saveJobs(rt.ctx, [job({ runs: [{ at: 1, status: 'done' }, failed(2), { at: T0 - 1000, status: 'running', sessionId: 'gone' }], nextAt: now + HOUR })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].paused).toBe(false);
  });

  it('a run CodeWorks itself could not run counts toward three in a row', async () => {
    const failed = (at: number) => ({ at, status: 'failed' as const, why: 'x' });
    saveJobs(rt.ctx, [job({ runs: [failed(1), failed(2)] })]);
    // The account reading throws while the job is looked at: tick() records the failed run itself.
    Object.defineProperty(rt.ctx.snapshot, 'limits', { configurable: true, get: () => { throw new Error('boom'); } });
    await repeater().tick();
    expect(starts).toEqual([]);
    expect(listJobs(rt.ctx)[0]).toMatchObject({ paused: true, runs: [{}, {}, { status: 'failed', why: expect.stringMatching(/^CodeWorks could not run it/) }] });
  });

  it('runs the real path that was approved: a project swapped for a link to another is paused, not run', async () => {
    const other = path.join(root, 'other');
    fs.mkdirSync(other, { recursive: true });
    const link = path.join(root, 'linked');
    fs.symlinkSync(other, link);
    saveJobs(rt.ctx, [job({ project: link })]);
    await repeater().tick();
    expect(starts).toEqual([]);
    expect(listJobs(rt.ctx)[0]).toMatchObject({ paused: true, pausedWhy: 'Paused: The project folder is not the one approved.' });
  });

  it('skips above the weekly level, and does nothing about a level for a window the account does not report', async () => {
    setLimits(rt.ctx, '1', { at: now, fiveHour: null, week: { percent: 95, resetsAt: new Date(now + 48 * HOUR).toISOString() }, source: 'mod' });
    saveJobs(rt.ctx, [job()]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'skipped', why: expect.stringMatching(/weekly window is at 95%.*90%/) });
    setLimits(rt.ctx, '1', { at: now, fiveHour: null, week: null, source: 'mod' });
    saveJobs(rt.ctx, [job()]);
    await repeater().tick();
    expect(starts).toHaveLength(1);
  });

  it('on a home CodeWorks with no off-limits rule anywhere, a due job starts (it no longer needs one to read)', async () => {
    const restore = setEditionForTests('home');
    try {
      saveJobs(rt.ctx, [job()]);
      await repeater().tick();
      expect(starts).toHaveLength(1);
    } finally { restore(); }
  });

  it('gives up on a run open for hours and pauses the job; a session that ended before reporting is failed', async () => {
    views['sess-1'] = { id: 'sess-1', status: 'working', project: 'demo', tmux: 'cw-demo-9' };
    recs['sess-1'] = { at: T0 - STUCK_MS - 1000, repeat: { id: 'j1' } };
    saveJobs(rt.ctx, [job({ runs: [{ at: T0 - STUCK_MS - 1000, status: 'running', sessionId: 'sess-1' }], nextAt: now + HOUR })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0]).toMatchObject({ paused: true, runs: [{ status: 'failed', why: expect.stringMatching(/^Still open/) }] });
    saveJobs(rt.ctx, [job({ runs: [{ at: T0 - 1000, status: 'running', sessionId: 'gone' }], nextAt: now + HOUR })]);
    await repeater().tick();
    expect(listJobs(rt.ctx)[0].runs[0]).toMatchObject({ status: 'failed', why: expect.stringMatching(/ended before it reported/) });
  });
});
