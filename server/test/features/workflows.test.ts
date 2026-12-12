import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { normalizeHook } from '../../src/lib/normalize.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { MAX_RUNS, metaOf, readGoal, runsOf } from '../../src/features/workflows/reader.js';
import { MAX_TRIES, runsFrom, setPersonalDirForTests } from '../../src/features/workflows/service.js';
import type { CwEvent } from '../../src/lib/events.js';
import { profile } from '../../src/profile/index.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { TEST_FOLDER } from '../../src/lib/testRuns.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';

// Workflow window and goal card: what is read from a Stop event's list of background work, from a saved workflow's
// meta line and from the log's /goal line; every text masked and cut; and the feature end to end through the loader.

const stop = (ts: number, tasks: unknown, kind = 'stop', agent = 'main'): CwEvent => ({ id: ts, ts, session_id: 's', project: 'p', agent, kind, summary: '', payload: tasks === undefined ? {} : { background_tasks: tasks } });
const wf = (id: string, o: Record<string, unknown> = {}) => ({ id, type: 'local_workflow', status: 'running', name: `flow ${id}`, description: `does ${id}`, ...o });

describe('the list of background work', () => {
  it('keeps running workflows with name, status and description; leaves helpers and ended jobs out', () => {
    const r = runsOf({ background_tasks: [wf('a'), { id: 'h', type: 'subagent', status: 'running' }, wf('b', { status: 'completed' }), wf('c', { name: undefined })] });
    expect(r).toEqual([{ id: 'a', name: 'flow a', status: 'running', description: 'does a' }, { id: 'c', name: '', status: 'running', description: 'does c' }]);
  });
  it('no list at all is null (an older Claude Code), not an empty list', () => {
    expect(runsOf({})).toBeNull();
    expect(runsOf({ background_tasks: 'x' })).toBeNull();
    expect(runsOf(null)).toBeNull();
    expect(runsOf({ background_tasks: [] })).toEqual([]);
  });
  it('odd entries are skipped, texts masked and cut, and the count is capped', () => {
    const many = Array.from({ length: 100 }, (_, i) => wf(`w${i}`));
    expect(runsOf({ background_tasks: many })!.length).toBe(MAX_RUNS);
    const r = runsOf({ background_tasks: [5, null, 'x', { id: 7 }, wf('k', { name: 'n\u0000\u001b[31m' + 'x'.repeat(500), description: 'token sk-ant-api03-' + 'A1b2C3d4'.repeat(8) })] })!;
    expect(r).toHaveLength(1);
    expect(r[0].name.length).toBeLessThanOrEqual(80);
    expect(r[0].name).not.toMatch(/[\u0000-\u001f]/);
    expect(r[0].description).not.toContain('A1b2C3d4A1b2C3d4');
  });
  it('how long a run has been listed: the unbroken row of turn ends back from the latest', () => {
    const a = runsFrom([stop(1, [wf('x')]), stop(2, []), stop(3, [wf('x')]), stop(4, [wf('x'), wf('y')])]);
    expect(a.asOf).toBe(4);
    expect(a.runs.map((r) => [r.id, r.since])).toEqual([['x', 3], ['y', null]]);
  });
  it('a helper\'s stop and a turn end with no list are not turn ends that count', () => {
    const a = runsFrom([stop(1, [wf('x')]), stop(2, undefined), stop(3, [], 'stop', 'sub-1'), stop(4, [wf('x')])]);
    expect(a.runs.map((r) => [r.id, r.since])).toEqual([['x', 1]]);
    expect(runsFrom([])).toEqual({ asOf: null, runs: [] });
    expect(runsFrom([stop(1, undefined)])).toEqual({ asOf: null, runs: [] });
  });
});

describe('a saved workflow\'s meta line', () => {
  it('reads name and description as text, in any quote', () => {
    expect(metaOf('a.js', "export const meta = { name: 'audit', description: \"Audits files\" }\nexport default async () => {}")).toEqual({ file: 'a.js', name: 'audit', description: 'Audits files' });
    expect(metaOf('b.js', 'export const meta = {\n  name: `tidy`,\n  description: \'it\\\'s\',\n};')).toEqual({ file: 'b.js', name: 'tidy', description: "it's" });
  });
  it('a file without it, or with a huge one, gives nothing or a cut text, and takes little time', () => {
    expect(metaOf('c.js', 'console.log(1)')).toBeNull();
    const big = 'export const meta = { name: "' + 'x'.repeat(1_000_000) + '" }';
    const t0 = Date.now();
    const r = metaOf('d.js', big);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(r === null || r.name.length <= 80).toBe(true);
    const t1 = Date.now();
    metaOf('e.js', 'export const meta = {' + ' name: '.repeat(100_000));
    expect(Date.now() - t1).toBeLessThan(500);
  });
});

describe('the goal in the log', () => {
  let t: TestCtx;
  beforeAll(() => { t = makeCtx(); });
  afterAll(async () => { await t.cleanup(); });
  const cmd = (args: string, ts: string) => userLine(`<command-name>/goal</command-name>\n<command-message>goal</command-message>\n<command-args>${args}</command-args>`, {}, ts);
  const file = (name: string, body: string) => putTranscript(t, 'proj', name, body);

  it('the last /goal with a condition, with when it was set', () => {
    const f = file('g1', cmd('all tests pass', '2026-11-01T10:00:00.000Z') + userLine('hello') + cmd('the build is green', '2026-11-01T11:00:00.000Z'));
    const g = readGoal(f)!;
    expect(g.goal).toEqual({ condition: 'the build is green', setAt: Date.parse('2026-11-01T11:00:00.000Z') });
    expect(g.more).toBe(false);
  });
  it('/goal clear ends it; /goal alone changes nothing', () => {
    expect(readGoal(file('g2', cmd('x', '2026-11-01T10:00:00.000Z') + cmd('clear', '2026-11-01T11:00:00.000Z')))!.goal).toBeNull();
    expect(readGoal(file('g3', cmd('x', '2026-11-01T10:00:00.000Z') + userLine('<command-name>/goal</command-name>\n<command-args></command-args>')))!.goal?.condition).toBe('x');
  });
  it('prose that merely mentions /goal is not a goal; a helper\'s line is not either; broken lines are skipped', () => {
    const f = file('g4', userLine('please use /goal to finish') + userLine('<command-name>/goal</command-name><command-args>sidechain</command-args>', { isSidechain: true }) + 'not json /goal\n');
    expect(readGoal(f)!.goal).toBeNull();
  });
  it('the condition is masked; a missing file reads as nothing', () => {
    const g = readGoal(file('g5', cmd('deploy with sk-ant-api03-' + 'Zq9Xw8Er7Ty6'.repeat(6), '2026-11-01T10:00:00.000Z')))!;
    expect(g.goal!.condition).not.toContain('Zq9Xw8Er7Ty6Zq9Xw8Er7Ty6');
    expect(readGoal(path.join(t.dir, 'nope.jsonl'))).toBeNull();
  });
  it('only the end of a long log is read, and it says so', () => {
    const filler = userLine('x'.repeat(10_000)).repeat(260);
    const g = readGoal(file('g6', cmd('old goal', '2026-11-01T10:00:00.000Z') + filler))!;
    expect(g.more).toBe(true);
    expect(g.goal).toBeNull();
  });
});

describe('the goal text, more cases', () => {
  let t: TestCtx;
  beforeAll(() => { t = makeCtx(); });
  afterAll(async () => { await t.cleanup(); });
  const cmd = (args: string, ts: string) => userLine(`<command-name>/goal</command-name>\n<command-args>${args}</command-args>`, {}, ts);
  const file = (name: string, body: string) => putTranscript(t, 'proj2', name, body);

  it('a condition with "<" in it is kept, and a newer one replaces the older', () => {
    const g = readGoal(file('h1', cmd('old', '2026-11-01T10:00:00.000Z') + cmd('count < 5 and a<b', '2026-11-01T11:00:00.000Z')))!;
    expect(g.goal!.condition).toBe('count < 5 and a<b');
  });
  it('a very long condition is cut, not lost', () => {
    const g = readGoal(file('h2', cmd('old', '2026-11-01T10:00:00.000Z') + cmd('y'.repeat(9000), '2026-11-01T11:00:00.000Z')))!;
    // The newer goal replaces the older one; a line that long is hidden by the masking, never shown whole.
    expect(g.goal!.condition).not.toBe('old');
    expect(g.goal!.condition.length).toBeLessThanOrEqual(600);
  });
  it('the same unchanged log is not read twice, and a changed one is', () => {
    const f = file('h3', cmd('first', '2026-11-01T10:00:00.000Z'));
    const a = readGoal(f)!;
    expect(readGoal(f)).toBe(a);
    fs.appendFileSync(f, cmd('second', '2026-11-01T11:00:00.000Z'));
    expect(readGoal(f)!.goal!.condition).toBe('second');
  });
  it('a link in place of the log is not followed', () => {
    const real = file('h4', cmd('x', '2026-11-01T10:00:00.000Z'));
    const link = path.join(t.dir, 'link.jsonl');
    fs.symlinkSync(real, link);
    expect(readGoal(link)).toBeNull();
  });
});

describe('the meta line read in order', () => {
  it('a key written inside a value is not taken for the key', () => {
    expect(metaOf('a.js', "export const meta = { description: 'runs name: fake', name: 'real' }")).toEqual({ file: 'a.js', name: 'real', description: 'runs name: fake' });
    expect(metaOf('b.js', 'export const meta = { name: "a", name2: "b", description: "d" }')).toMatchObject({ name: 'a', description: 'd' });
  });
});

describe('the list of turn ends', () => {
  it('a failed turn end counts as a turn end', () => {
    const a = runsFrom([stop(1, [wf('x')], 'stop'), stop(2, [wf('x')], 'stop_failure')]);
    expect(a.runs.map((r) => [r.id, r.since])).toEqual([['x', 1]]);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let root: string;
  const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
  const id = crypto.randomUUID();
  const other = crypto.randomUUID();

  beforeAll(async () => {
    t = makeCtx();
    root = fs.mkdtempSync(path.join(t.dir, 'roots-'));
    const proj = path.join(root, 'demo');
    fs.mkdirSync(path.join(proj, '.claude', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.claude', 'workflows', 'audit.js'), "export const meta = { name: 'audit', description: 'Audits files' }\nthrow new Error('must never run')\n");
    fs.writeFileSync(path.join(proj, '.claude', 'workflows', 'notes.txt'), 'not a workflow');
    const personal = path.join(t.dir, 'acct');
    fs.mkdirSync(path.join(personal, 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(personal, 'workflows', 'mine.js'), 'export const meta = { name: "mine", description: "Personal" }\n');
    setPersonalDirForTests(personal);
    t.ctx.settings.update({ projectRoots: [root] });
    restore = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: other, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    t.ctx.sessions.ingest(normalizeHook({ hook_event_name: 'Stop', session_id: id, cwd: proj, background_tasks: [wf('w1', { name: 'audit all', description: 'Audit 400 files' })] }, [], Date.now()));
    putTranscript(t, 'demo', id, userLine('<command-name>/goal</command-name><command-args>every file audited</command-args>', {}, '2026-11-01T10:00:00.000Z'));
  }, 60_000);
  afterAll(async () => { setPersonalDirForTests(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app?.close(); await t.cleanup(); }, 60_000);

  it('is on at home and in clean', () => { expect(featureOn('workflows')).toBe(true); });

  it('answers the running workflow, the goal and both saved lists', async () => {
    const r = await get(`/api/workflows?session=${id}`);
    expect(r.statusCode).toBe(200);
    const a = r.json();
    expect(a.readable).toBe(true);
    expect(a.runs).toEqual([{ id: 'w1', name: 'audit all', status: 'running', description: 'Audit 400 files', since: null }]);
    expect(a.goal.condition).toBe('every file audited');
    expect(a.saved.project).toEqual([{ file: 'audit.js', name: 'audit', description: 'Audits files' }]);
    expect(a.saved.personal).toEqual([{ file: 'mine.js', name: 'mine', description: 'Personal' }]);
  });

  it('a session with nothing running has empty lists, not an error', async () => {
    const a = (await get(`/api/workflows?session=${other}`)).json();
    expect(a.runs).toEqual([]);
    expect(a.goal).toBeNull();
    expect(a.asOf).toBeNull();
  });

  it('an unknown session says it can\'t be read; a bad id is refused', async () => {
    const a = (await get(`/api/workflows?session=${crypto.randomUUID()}`)).json();
    expect(a.readable).toBe(false);
    expect((await get('/api/workflows')).statusCode).toBe(400);
    expect((await get('/api/workflows?session=a&session=b')).statusCode).toBe(400);
    expect((await get(`/api/workflows?session=${'x'.repeat(100)}`)).statusCode).toBe(400);
  });

  it('an automatic desk and a test session are refused before anything is read', async () => {
    const desk = crypto.randomUUID(), test = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: desk, project: 'x', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: path.join(profile().automaticFolders[0] ?? '/nowhere', 'desk') } });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: test, project: 'x', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: TEST_FOLDER } });
    if (profile().automaticFolders[0]) expect((await get(`/api/workflows?session=${desk}`)).statusCode).toBe(403); // desks: the profile's (home only)
    expect((await get(`/api/workflows?session=${test}`)).statusCode).toBe(403);
  });

  it('a locked folder: no log read, no saved workflows listed, and it says why', async () => {
    const locked = path.join(root, 'demo2', '.ssh');
    fs.mkdirSync(locked, { recursive: true });
    const sid = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo2', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: locked } });
    putTranscript(t, 'demo2', sid, userLine('<command-name>/goal</command-name><command-args>secret goal</command-args>'));
    const a = (await get(`/api/workflows?session=${sid}`)).json();
    expect(a.goal).toBeNull();
    expect(a.goalNote).toMatch(/doesn't read/);
    expect(a.saved.project).toEqual([]);
  });

  it('only MAX_TRIES saved-workflow files are opened per folder', async () => {
    const proj = path.join(root, 'many');
    const dir = path.join(proj, '.claude', 'workflows');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 260; i++) fs.writeFileSync(path.join(dir, `f${String(i).padStart(3, '0')}.js`), '// no meta');
    fs.writeFileSync(path.join(dir, 'zz.js'), "export const meta = { name: 'late' }");
    const sid = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'many', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    const a = (await get(`/api/workflows?session=${sid}`)).json();
    expect(MAX_TRIES).toBe(200);
    expect(a.saved.project).toEqual([]); // 'zz.js' sorts after the 200th file
  });

  it('is for the person only: a call from a Claude session is refused even with a valid login, and an unclear caller is too', async () => {
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id }));
    try {
      const r = await get(`/api/workflows?session=${id}`);
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toMatch(/Only you can see this/);
      // No Apache stamp (a session-style call with the login and its token): refused too.
      const bare = await app.inject({ method: 'GET', url: `/api/workflows?session=${id}`, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
      expect([401, 403]).toContain(bare.statusCode);
    } finally { setCallingPane(null); }
    // Without the CSRF token the call is refused as well.
    expect((await app.inject({ method: 'GET', url: `/api/workflows?session=${id}`, headers: { cookie: t.cookie, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' } })).statusCode).toBe(403);
    expect((await get(`/api/workflows?session=${id}`)).statusCode).toBe(200);
  });

  it('is behind the login', async () => {
    expect((await app.inject({ method: 'GET', url: `/api/workflows?session=${id}`, headers: { 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' } })).statusCode).toBe(401);
  });

  it('off: the route answers the marked 404', async () => {
    expect((await app.inject({ method: 'PUT', url: '/api/features', headers: auth(), payload: { id: 'workflows', on: false } })).statusCode).toBe(200);
    const r = await get(`/api/workflows?session=${id}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('workflows');
    await app.inject({ method: 'PUT', url: '/api/features', headers: auth(), payload: { id: 'workflows', on: true } });
  });
});
