import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setFeature } from '../helpers/featureSwitch.js';
import restoreRoutes from '../../src/routes/restore.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { PROXY_SECRET } from '../../src/config.js';
import { restorePoints, type ListedPoint, type RestorePoints } from '../../src/services/restorePoints.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { MATCH_MS, isCommand, matchPoints, pointTextOf, shown } from '../../src/features/rewind/rail.js';
import { setRetentionSource } from '../../src/lib/retention.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';

// Rewind rail (the files part): matching messages to their restore points (text, then time, never a neighbour),
// masking, and the feature end to end: the rail of a session, putting files back through the Restore points' own restore,
// and the gates on it (only the owner, never while a session works, refused folders, off: the marked 404).

const KEY = 'sk-ant-api03-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';
const pt = (id: number, text: string, sessionId = 'S', reason: ListedPoint['reason'] = 'prompt'): ListedPoint => ({ id: String(id), at: id, reason, text, changed: 0, sessionId });

describe('matching messages to points', () => {
  it('only a point within MATCH_MS (plus its lateness) can be a message\'s; closest first, matching text first; never a neighbour', () => {
    const msgs = [
      { ts: 10_000, text: 'rewrite   the\nlogin' },
      { ts: 20_000, text: 'typed mid-turn' },
      { ts: 30_000, text: '[an image]' },
      { ts: 40_000, text: 'rewrite the login' },
    ];
    const points = [
      pt(9_500, 'rewrite the login'), pt(39_900, 'rewrite the login'),
      pt(30_000 + MATCH_MS - 1, 'something else entirely'),
      pt(20_500, 'typed mid-turn', 'OTHER'), pt(19_000, 'a step', 'S', 'step'),
    ];
    const m = matchPoints(msgs, points, 'S');
    expect(m.get(0)?.id).toBe('9500');
    expect(m.get(3)?.id).toBe('39900');
    expect(m.get(2)?.id).toBe(String(30_000 + MATCH_MS - 1));
    expect(m.has(1)).toBe(false); // the other session's point and a step point are never used
  });
  it('the same words an hour apart: each message keeps its own point, and one without a point takes none', () => {
    const H = 3_600_000;
    const msgs = [{ ts: 1000, text: 'continue' }, { ts: 1000 + H, text: 'continue' }, { ts: 1000 + 2 * H, text: 'continue' }];
    // (Matched by text alone, as an earlier version did, the first message took the second's point.)
    const m = matchPoints(msgs, [pt(1000 + H - 200, 'continue'), pt(1000 + 2 * H + 100, 'continue')], 'S');
    expect(m.has(0)).toBe(false);
    expect(m.get(1)?.id).toBe(String(1000 + H - 200));
    expect(m.get(2)?.id).toBe(String(1000 + 2 * H + 100));
  });
  it("a message sent while nothing had changed takes the point that holds its files; a skipped message keeps its skip's reason", () => {
    const msgs = [{ ts: 1000, text: 'one' }, { ts: 60_000, text: 'two' }, { ts: 120_000, text: 'three' }, { ts: 180_000, text: 'four' }];
    const skip: ListedPoint = { id: 'skip-120000', at: 120_000, reason: 'prompt', text: 'three', changed: null, skipped: 'Skipped: the restore points store is full.', sessionId: 'S' };
    const theirs: ListedPoint = { ...skip, id: 'skip-180000', at: 180_000, text: 'four', sessionId: 'OTHER' };
    const m = matchPoints(msgs, [pt(1000, 'one'), skip, theirs], 'S', [{ at: 60_100, sessionId: 'S', text: 'two', point: '1000' }, { at: 180_000, sessionId: 'OTHER', text: 'four', point: '1000' }]);
    expect(m.get(0)?.id).toBe('1000');
    expect(m.get(1)).toMatchObject({ id: '1000' });
    expect(m.get(1)?.skipped).toBeUndefined();
    expect(m.get(2)?.skipped).toMatch(/store is full/);
    expect(m.has(3)).toBe(false); // another session's skip and link are never used
  });
  it("a message linked to an earlier point (nothing had changed) doesn't take that point's lateness", () => {
    const late: ListedPoint = { ...pt(10_000 + MATCH_MS + 4000, 'go'), lateMs: 5000 };
    const m = matchPoints([{ ts: 10_000, text: 'go' }, { ts: 90_000, text: 'again' }], [late], 'S', [{ at: 90_000, sessionId: 'S', text: 'again', point: late.id }]);
    expect(m.get(0)).toMatchObject({ id: late.id, lateMs: 5000 });
    expect(m.get(1)?.id).toBe(late.id);
    expect(m.get(1)?.lateMs).toBeUndefined();
  });
  it('a point that started late still pairs within its own lateness', () => {
    const late: ListedPoint = { ...pt(10_000 + MATCH_MS + 4000, 'go'), lateMs: 5000 };
    expect(matchPoints([{ ts: 10_000, text: 'go' }], [late], 'S').get(0)?.id).toBe(late.id);
    expect(matchPoints([{ ts: 10_000, text: 'go' }], [{ ...late, lateMs: 0 }], 'S').has(0)).toBe(false);
  });
  it('slash commands are not messages', () => {
    expect(isCommand('/clear')).toBe(true);
    expect(isCommand('/rewind now')).toBe(true);
    expect(isCommand('<command-name>/model</command-name>')).toBe(true);
    expect(isCommand('use /tmp for it')).toBe(false);
    expect(isCommand('a/b test')).toBe(false);
  });
  it("a point's text is the message folded, masked and cut as restorePoints keeps it", () => {
    expect(pointTextOf('a\n\n b')).toBe('a b');
    expect(pointTextOf('x'.repeat(400))).toHaveLength(300);
  });
  it('what goes to the browser is masked whole, then folded and cut', () => {
    const s = shown(`use\n${KEY}\nnow`);
    expect(s).not.toMatch(/sk-ant-a/);
    expect(s.startsWith('use ')).toBe(true);
    expect(shown('y '.repeat(400)).length).toBe(300);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let tmp: string;
  let proj: string;
  let real: string;
  let rp: RestorePoints;
  const sid = crypto.randomUUID();
  /** A call as the browser of one of the person's devices makes it: the login, its CSRF token, Apache's stamp and connection. */
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: auth(), payload: payload as object });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
    cwd: proj, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  let pointId = '';

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrewind-')));
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });
    t = makeCtx([root]);
    // The one RestorePoints of this ctx, with its repositories in the test's own folder.
    rp = restorePoints(t.ctx, { dir: path.join(tmp, 'store') });
    real = fs.realpathSync(proj);
    rp.setEnabled(real, true);
    fs.writeFileSync(path.join(proj, 'login.js'), 'old login\n');
    git('init', '-q');
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    t.ctx.sessions.get(sid)!.status = 'idle';
    const at = Date.now();
    const r = await rp.take(real, { reason: 'prompt', text: pointTextOf('rewrite the login\nto use sessions'), sessionId: sid });
    if (!('id' in r)) throw new Error(r.skipped);
    pointId = r.id;
    fs.writeFileSync(path.join(proj, 'login.js'), 'new login\n');
    // A commit during the session: after the first message (whose log time is 1.5 s before the point, inside MATCH_MS).
    git('add', '.');
    git('commit', '-qm', `first commit ${KEY}`);
    putTranscript(t, '-tmp-demo', sid,
      userLine('rewrite the login\nto use sessions', { cwd: proj, sessionId: sid }, new Date(at - 1500).toISOString())
      + userLine('/clear', { cwd: proj, sessionId: sid }, new Date(at + 30_000).toISOString())
      + userLine(`and here is my key ${KEY}`, { cwd: proj, sessionId: sid }, new Date(at + 60_000).toISOString()));
    restore = setEditionForTests('home');
    // inject() has no real connection to look up: a request counts as Apache's when it says so (as done-gate.test.ts does).
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, restoreRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); rp.stop(); await rp.idle(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('is on at home and in clean (an Engineering tool that keeps nothing)', () => { expect(featureOn('rewind')).toBe(true); });

  it("builds the rail: messages with their points, newest first, masked; the commit placed; restore points' state", async () => {
    const r = (await get(`/api/rewind?session=${sid}`)).json();
    expect(r).toMatchObject({ session: sid, folder: real, enabled: true, working: false, others: [], messages: 2 });
    const kinds = r.moments.map((m: { kind: string; n: number }) => `${m.kind}:${m.n}`);
    expect(kinds).toContain('message:1');
    expect(kinds).toContain('message:2');
    const m1 = r.moments.find((m: { kind: string; n: number }) => m.kind === 'message' && m.n === 1);
    expect(m1.point).toMatchObject({ id: pointId, changed: 1 });
    expect(r.moments.find((m: { kind: string; n: number }) => m.kind === 'message' && m.n === 2).point).toBeUndefined();
    expect(JSON.stringify(r)).not.toMatch(/sk-ant-a/);
    // The commit was made after the first message (whose time the log gives a minute earlier), so it is on the rail under it; the
    // message still has its point by its text, a minute apart.
    expect(r.moments.find((m: { kind: string }) => m.kind === 'commit')).toMatchObject({ n: 1, text: expect.stringMatching(/^first commit /) });
    // The slash command is left out, and each message says where it is from the newest.
    expect(m1.fromNewest).toBe(2);
    expect(JSON.stringify(r)).not.toContain('/clear');
    const ats = r.moments.map((m: { at: number }) => m.at);
    expect(ats).toEqual([...ats].sort((a, b) => b - a));
    expect((await get('/api/rewind?session=nope')).statusCode).toBe(400);
    expect((await get(`/api/rewind?session=${crypto.randomUUID()}`)).statusCode).toBe(404);
  });

  it('keeps copies as long as the Restore points period in Data and retention says, not a fixed 48 hours', async () => {
    setRetentionSource(() => ({ restoreHours: 168 }));
    try { expect((await get(`/api/rewind?session=${sid}`)).json().keepMs).toBe(168 * 3600_000); } finally { setRetentionSource(null); }
  });

  it('puts the confirmed files back through restore points, with an undo point and a timeline event', async () => {
    const changes = (await get(`/api/restore/changes?folder=${encodeURIComponent(real)}&id=${pointId}`)).json().changes;
    expect(changes).toEqual([{ path: 'login.js', status: 'changed' }]);
    const r = await post('/api/rewind/restore', { session: sid, folder: real, point: pointId, paths: changes });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ restored: [{ path: 'login.js' }] });
    expect(r.json().undoId).toMatch(/^\d+$/);
    expect(fs.readFileSync(path.join(proj, 'login.js'), 'utf8')).toBe('old login\n');
    const ev = t.ctx.db.prepare("SELECT summary FROM events WHERE kind = 'cw_rewind_files' AND session_id = ?").get(sid) as { summary: string };
    expect(ev.summary).toMatch(/^Rewind: put 1 file back from CodeWorks' copy of [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d\d [AP]M; the conversation didn't move$/);
    // Nothing to put back: no event.
    const again = await post('/api/rewind/restore', { session: sid, folder: real, point: pointId, paths: changes });
    expect(again.json().restored).toEqual([]);
    expect((t.ctx.db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'cw_rewind_files' AND session_id = ?").get(sid) as { n: number }).n).toBe(1);
  });

  it('only the person: refuses a Claude session, a call that did not come through Apache, no stamp, no CSRF', async () => {
    const body = { session: sid, folder: real, point: pointId, paths: [{ path: 'login.js', status: 'changed' }] };
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: sid }));
    const fromSession = await post('/api/rewind/restore', body);
    expect(fromSession.statusCode).toBe(403);
    expect(fromSession.json().error).toMatch(/^Only you can put files back.*came from a Claude session/);
    setCallingPane(null);
    const call = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/rewind/restore', headers, payload: body });
    // The stamp, the login and the token, but the connection's other end isn't Apache's (a session reading them from the data folder).
    const notApache = await call({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET });
    expect(notApache.statusCode).toBe(403);
    expect(notApache.json().error).toMatch(/not Apache's/);
    expect((await call({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-test-via': 'apache' })).statusCode).toBe(403);
    expect((await call({ cookie: t.cookie, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' })).statusCode).toBe(403);
  });

  it('refuses a working session, another session working in the folder, a moved folder, a copy not its own, and bad input', async () => {
    const body = { session: sid, folder: real, point: pointId, paths: [{ path: 'login.js', status: 'changed' }] };
    fs.writeFileSync(path.join(proj, 'login.js'), 'newer login\n');
    t.ctx.sessions.get(sid)!.status = 'working';
    expect((await post('/api/rewind/restore', body)).json().error).toMatch(/Claude is working in this session/);
    t.ctx.sessions.get(sid)!.status = 'idle';
    const other = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: other, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    t.ctx.sessions.get(other)!.status = 'working';
    const busy = await post('/api/rewind/restore', body);
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error).toMatch(/Another session .* is working in this project folder/);
    expect((await get(`/api/rewind?session=${sid}`)).json().others).toHaveLength(1);
    t.ctx.sessions.get(other)!.status = 'done';
    // A copy taken by another session's prompt: not this tab's to put back.
    const theirs = await rp.take(real, { reason: 'prompt', text: 'theirs', sessionId: other });
    if (!('id' in theirs)) throw new Error(theirs.skipped);
    const notMine = await post('/api/rewind/restore', { ...body, point: theirs.id });
    expect(notMine.statusCode).toBe(409);
    expect(notMine.json().error).toMatch(/isn't one of this session's/);
    expect(fs.readFileSync(path.join(proj, 'login.js'), 'utf8')).toBe('newer login\n');
    expect((await post('/api/rewind/restore', { ...body, folder: '/elsewhere' })).statusCode).toBe(409);
    expect((await post('/api/rewind/restore', { ...body, paths: [] })).statusCode).toBe(400);
    expect((await post('/api/rewind/restore', { ...body, paths: ['login.js'] })).statusCode).toBe(400);
    expect((await post('/api/rewind/restore', { ...body, paths: [{ path: 'login.js', status: 'gone' }] })).statusCode).toBe(400);
    expect((await post('/api/rewind/restore', { ...body, point: '../x' })).statusCode).toBe(400);
  });

  it("checks again in the folder's queue just before writing: restore() stops when the caller's check says no", async () => {
    let seen: { reason: string; sessionId?: string } | null = null;
    await expect(rp.restore(real, pointId, [{ path: 'login.js', status: 'changed' }], { stillOk: (p) => { seen = p; return 'Someone started working.'; } }))
      .rejects.toMatchObject({ statusCode: 409, message: 'Someone started working.' });
    expect(seen).toMatchObject({ reason: 'prompt', sessionId: sid });
    expect(fs.readFileSync(path.join(proj, 'login.js'), 'utf8')).toBe('newer login\n');
  });

  it('refuses a session outside every project folder, and its rail says why', async () => {
    const outside = crypto.randomUUID();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwrewind-out-'));
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: outside, project: 'x', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: dir } });
    const r = await post('/api/rewind/restore', { session: outside, folder: '/x', point: pointId, paths: [{ path: 'a', status: 'changed' }] });
    expect(r.statusCode).toBe(400);
    expect((await get(`/api/rewind?session=${outside}`)).json()).toMatchObject({ folder: null, note: expect.stringMatching(/isn't in a project folder/) });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('off: its routes answer the marked 404', async () => {
    expect((await setFeature(app, t, 'rewind', false)).statusCode).toBe(200);
    const r = await get(`/api/rewind?session=${sid}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('rewind');
    await setFeature(app, t, 'rewind', true);
  });
});
