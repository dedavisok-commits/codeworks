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
import { loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { TABLE } from '../../src/features/work-health/store.js';
import { MAX_ITEMS } from '../../src/features/work-health/report.js';
import { weekName, weekStart } from '../../src/features/work-health/calc.js';
import { CURSOR_KEY, startWorkHealth, workHealthReady } from '../../src/features/work-health/service.js';
import { resetGitCache } from '../../src/features/work-health/git.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { fakeOwnCopy } from '../helpers/ownCopy.js';
import { saveRecords } from '../../src/features/own-copies/record.js';

// Work health as CodeWorks runs it: filling from stored events, live events, a restore, the routes and their gates, git, the off state.
let t: TestCtx;
let app: FastifyInstance;
let root: string;
let project: string;
let restoreEdition: (() => void) | null = null;
const MIN = 60_000;
const NOW = Date.now();

const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
const q = (extra = '') => `/api/work-health?project=${encodeURIComponent(project)}${extra}`;
const rows = (): Array<{ kind: string; ref: string; value: number; at: number }> => t.ctx.db.prepare(`SELECT kind, ref, value, at FROM ${TABLE} ORDER BY at`).all() as never;
const sum = (r: Array<{ n: number }>) => r.reduce((a, b) => a + b.n, 0);

function session(cwd = project, extra: Record<string, unknown> = {}): string {
  const id = crypto.randomUUID();
  t.ctx.sessions.ingest({ ts: NOW - 5 * 86_400_000, session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd, ...extra } });
  return id;
}
function turn(sid: string, start: number, opts: { minutes?: number; test?: 'pass' | 'fail'; prompt?: string; cwd?: string } = {}) {
  const e = (ts: number, kind: string, payload: Record<string, unknown> = {}) => { t.ctx.sessions.ingest({ ts, session_id: sid, project: 'demo', agent: 'main', kind, summary: '', payload: { cwd: opts.cwd ?? project, ...payload } }); };
  e(start, 'prompt', { prompt: opts.prompt ?? 'secret prompt text' });
  for (let m = 8; m < (opts.minutes ?? 10); m += 8) { e(start + m * MIN, 'pre_tool_use', { tool_name: 'Read', tool_input: { file_path: '/x' } }); e(start + m * MIN + 1000, 'post_tool_use', { tool_name: 'Read', tool_input: { file_path: '/x' } }); } // Claude keeps working, so the clock keeps counting
  if (opts.test) e(start + MIN, opts.test === 'pass' ? 'post_tool_use' : 'tool_failure', { tool_name: 'Bash', tool_input: { command: 'npm test' }, ...(opts.test === 'fail' ? { error: 'Exit code 1\nFAIL x' } : {}) });
  e(start + (opts.minutes ?? 10) * MIN, 'stop');
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwwh-'));
  project = fs.realpathSync(fs.mkdirSync(path.join(root, 'demo'), { recursive: true }) as string);
  t = makeCtx([root]);
  restoreEdition = setEditionForTests('home');
  // Stored before the feature's service starts: it reads them when it starts.
  const a = session();
  for (let i = 0; i < 6; i++) turn(a, NOW - 3 * 86_400_000 + i * 90 * MIN, { minutes: 10 + i * 10, test: i % 3 === 2 ? 'fail' : 'pass' });
  const f = await loadFeatures(t.ctx);
  expect(f.problems.filter((p) => /work-health/.test(p))).toEqual([]);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  await startFeatureServices(t.ctx);
  await workHealthReady(t.ctx); // the fill runs in the background
});
afterAll(async () => { await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

describe('filling from the stored events, then live', () => {
  it('reads the stored events when it starts: six turns, working time, tests, waiting; and keeps no text', async () => {
    const k = (kind: string) => rows().filter((r) => r.kind === kind);
    expect(k('done')).toHaveLength(6);
    expect(k('done').map((r) => r.value / MIN).sort((a, b) => a - b)).toEqual([10, 20, 30, 40, 50, 60]);
    expect(k('tests-pass')).toHaveLength(4);
    expect(k('tests-fail')).toHaveLength(2);
    expect(JSON.stringify(rows())).not.toMatch(/secret/);
    const r = (await get(q())).json();
    expect(sum(r.rework.restores)).toBe(0);
    expect(r.timeToDone.rows.reduce((a: number, x: { n: number }) => a + x.n, 0)).toBe(6);
  });

  it('shows a number only for a week with enough items, and says how many there were otherwise', async () => {
    const r = (await get(q())).json();
    const withNumber = r.timeToDone.rows.filter((x: { median: number | null }) => x.median !== null);
    for (const x of r.timeToDone.rows) expect(x.median === null).toBe(x.n < r.minItems);
    expect(r.timeToDone.trend).toBeNull(); // one week at most has data: no trend
    expect(withNumber.length + r.timeToDone.rows.filter((x: { n: number }) => x.n > 0 && x.n < r.minItems).length).toBeGreaterThan(0);
    expect(r.notes.join(' ')).toMatch(/no targets, goals, scores or rankings/);
    expect(JSON.stringify(r)).not.toMatch(/\b(score|rank|target)s?\b.*:\s*\d/i);
  });

  it('reading the stored events again counts nothing twice (the same events, the same ids)', async () => {
    const before = rows().length;
    await stopFeatures();
    t.ctx.kv.set('work-health:cursor', 0); // as if it had never saved where it stopped
    const f = await loadFeatures(t.ctx);
    await app.close();
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
    await workHealthReady(t.ctx);
    expect(rows()).toHaveLength(before);
  });

  it('counts a turn that ends while it is on, and the wait before the next prompt', async () => {
    const a = session();
    const start = Date.now() - 20 * MIN;
    turn(a, start, { minutes: 5, test: 'pass' });
    turn(a, start + 15 * MIN, { minutes: 2 }); // 10 minutes after the first one stopped
    const w = rows().filter((r) => r.kind === 'wait' && r.at >= start);
    expect(w.map((r) => r.value / MIN)).toEqual([10]);
    expect(rows().filter((r) => r.kind === 'done' && r.at >= start)).toHaveLength(2);
  });

  it('a "Not yet:" prompt and a restore are pieces of rework; a restore of a test folder is not', async () => {
    const a = session();
    turn(a, Date.now() - 2 * MIN, { minutes: 1, prompt: 'Not yet: the heading is wrong' });
    const toBrowsers: unknown[] = [];
    t.ctx.bus.on('broadcast', (m) => toBrowsers.push(m));
    t.ctx.bus.emit('restore', { folder: project });
    t.ctx.bus.emit('restore', { folder: root }); // a root is no project
    t.ctx.bus.emit('restore', { folder: '/nowhere/at/all' });
    t.ctx.bus.emit('restore', {});
    expect(toBrowsers).toEqual([]); // a server-side topic: nothing is sent to a browser
    const r = (await get(q())).json();
    expect(sum(r.rework.notYet)).toBe(1);
    expect(sum(r.rework.restores)).toBe(1);
  });

  it('leaves out interviews and sessions outside a project (helpers, tests and other boxes are the tracker\'s skip, tested there)', async () => {
    const before = rows().length;
    const iv = session();
    (t.ctx.sessions.get(iv) as unknown as { interview: object }).interview = { idea: 'x', spec: 'y' };
    turn(iv, Date.now() - 85 * MIN, { minutes: 3 });
    const out = session(root);
    turn(out, Date.now() - 80 * MIN, { minutes: 3, cwd: root });
    expect(rows()).toHaveLength(before);
  });
});

describe('the git readings', () => {
  it('a project that is not a git repository says so and shows none; one that is shows reverts and files edited again within a day', async () => {
    resetGitCache();
    const none = (await get(q())).json();
    expect(none.rework.reverts).toBeNull();
    expect(none.notes.join(' ')).toMatch(/git history could not be read/);
    const g = (...a: string[]) => execFileSync('git', ['-C', project, ...a], { stdio: 'ignore' });
    try { g('init', '-q'); } catch { return; }
    const commit = (file: string, text: string, msg: string) => { fs.writeFileSync(path.join(project, file), text); g('add', file); g('-c', 'user.name=t', '-c', 'user.email=t@e.invalid', 'commit', '-q', '-m', msg); };
    commit('a.txt', '1', 'first');
    commit('a.txt', '2', 'second touch of a');
    commit('b.txt', '1', 'Revert "something"');
    resetGitCache();
    const r = (await get(q())).json();
    expect(sum(r.rework.reverts)).toBe(1);
    expect(sum(r.rework.reedits)).toBe(1);
    const week = r.weeks[r.weeks.length - 1];
    const items = (await get(q('').replace('/api/work-health', '/api/work-health/items') + `&measure=reedits&week=${week}`)).json().items;
    expect(items).toHaveLength(1);
    expect(items[0].text).toMatch(/changed a\.txt again within a day/);
    expect(JSON.stringify(items)).not.toMatch(/second touch/); // the message is never shown
    const rev = (await get(q('').replace('/api/work-health', '/api/work-health/items') + `&measure=reverts&week=${week}`)).json().items;
    expect(rev[0].text).toMatch(/is a revert/);
    expect(JSON.stringify(rev)).not.toMatch(/something/);
  });
});

describe('the routes', () => {
  it('list what was counted for a reading in a week', async () => {
    const r = (await get(q())).json();
    const week = r.weeks.find((w: string, i: number) => r.timeToDone.rows[i].n > 0);
    const res = (await get(q('').replace('/api/work-health', '/api/work-health/items') + `&measure=done&week=${week}`)).json();
    expect(res.error).toBeUndefined();
    const items = res.items;
    expect(items.length).toBe(r.timeToDone.rows.find((x: { week: string }) => x.week === week).n);
    expect(items[0].text).toMatch(/^Turn finished .*: \d+ min of work$/);
    expect(JSON.stringify(items)).not.toMatch(/secret/);
  });

  it('a busy week lists the newest items, oldest first, and says how many there were in all', async () => {
    const busy = fs.realpathSync(fs.mkdirSync(path.join(root, 'busy'), { recursive: true }) as string);
    const from = weekStart(NOW);
    const ins = t.ctx.db.prepare(`INSERT INTO ${TABLE} (project, kind, ref, at, value) VALUES (?, 'restore', ?, ?, 1)`);
    for (let i = 0; i < MAX_ITEMS + 30; i++) ins.run(busy, `busy-${i}`, from + i * 1000);
    const res = (await get(`/api/work-health/items?project=${encodeURIComponent(busy)}&measure=restores&week=${weekName(from)}`)).json();
    expect(res.total).toBe(MAX_ITEMS + 30);
    expect(res.items).toHaveLength(MAX_ITEMS);
    expect(res.items[0].at).toBe(from + 30 * 1000); // the 30 oldest are the ones left out
    expect(res.items.at(-1).at).toBe(from + (MAX_ITEMS + 29) * 1000); // the newest is listed
    t.ctx.db.prepare(`DELETE FROM ${TABLE} WHERE project = ?`).run(busy);
  });

  it('gates: a login, a real project folder (not a root, not outside the roots), a known session, not another box', async () => {
    expect((await app.inject({ method: 'GET', url: q() })).statusCode).toBe(401);
    expect((await get(`/api/work-health?project=${encodeURIComponent(root)}`)).statusCode).toBe(400);
    expect((await get('/api/work-health?project=/etc')).statusCode).toBe(400);
    expect((await get('/api/work-health?project=relative')).statusCode).toBe(400);
    expect((await get('/api/work-health')).statusCode).toBe(400);
    expect((await get('/api/work-health?session=nobody')).statusCode).toBe(404);
    const inRoot = session(root);
    const no = await get(`/api/work-health?session=${inRoot}`);
    expect(no.statusCode).toBe(404);
    expect(no.json().error).toBe("That session isn't in a project.");
    const sid = session();
    expect((await get(`/api/work-health?session=${sid}`)).json().project).toBe(project);
    (t.ctx.sessions.get(sid) as unknown as { host: string }).host = 'other-box';
    expect((await get(`/api/work-health?session=${sid}`)).statusCode).toBe(409);
    expect((await get(q('') .replace('/api/work-health', '/api/work-health/items') + '&measure=nonsense&week=2026-10-26')).statusCode).toBe(400);
    expect((await get(q('').replace('/api/work-health', '/api/work-health/items') + '&measure=done&week=notadate')).statusCode).toBe(400);
    expect((await get(q('').replace('/api/work-health', '/api/work-health/items') + '&measure=done&week=1999-01-04')).statusCode).toBe(400);
  });

  it('a session working in an own copy of the project counts for the project: its turns are counted and its section reads the project', async () => {
    const copies = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwwh-cp-')));
    try {
      const rec = fakeOwnCopy(t.ctx.kv, project, copies);
      const sid = session(rec.path);
      (t.ctx.sessions.get(sid) as unknown as { taskFile: string }).taskFile = path.join(rec.path, '.codeworks', `task-${sid.slice(0, 8)}.md`);
      const r = await get(`/api/work-health?session=${sid}`);
      expect(r.statusCode).toBe(200);
      expect(r.json().project).toBe(project);
      const start = Date.now() - 70 * MIN;
      const mine = () => rows().filter((x) => x.kind === 'done' && x.at >= start && x.at <= start + 4 * MIN);
      expect(mine()).toHaveLength(0);
      turn(sid, start, { minutes: 4, cwd: rec.path });
      expect(mine().map((x) => x.value)).toEqual([4 * MIN]);
    } finally { saveRecords(t.ctx.kv, {}); fs.rmSync(copies, { recursive: true, force: true }); fs.rmSync(path.join(project, '.git', 'worktrees', 'copy-1'), { recursive: true, force: true }); }
  });

  it('off: the routes answer the marked 404, the service stops, and the samples stay', async () => {
    const before = rows().length;
    expect((await setFeature(app, t, 'work-health', false)).statusCode).toBe(200);
    const r = await get(q());
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('work-health');
    turn(session(), Date.now() - MIN * 3, { minutes: 1 });
    expect(rows()).toHaveLength(before); // nothing listens while it is off
    expect((await setFeature(app, t, 'work-health', true)).statusCode).toBe(200);
    await workHealthReady(t.ctx); // on again: the turn that ended meanwhile is read from the stored events
    expect(rows().length).toBeGreaterThan(before);
  });
});

describe('the fill reads only what it needs', () => {
  it('a long payload and tool results of other tools are not read; a test run in the background is not a pass; the start of the fill does not hold up the caller', async () => {
    await stopFeatures();
    const sid = session();
    const start = Date.now() - 6 * 3600_000;
    const add = (ts: number, kind: string, payload: Record<string, unknown>) => t.ctx.sessions.ingest({ ts, session_id: sid, project: 'demo', agent: 'main', kind, summary: '', payload: { cwd: project, ...payload } });
    add(start, 'prompt', { prompt: 'x'.repeat(5000) });
    add(start + 2 * MIN, 'pre_tool_use', { tool_name: 'Write', tool_input: { file_path: '/x', content: 'y'.repeat(60_000) } });
    add(start + 3 * MIN, 'post_tool_use', { tool_name: 'Write', tool_input: { file_path: '/x', content: 'y'.repeat(60_000) } });
    add(start + 4 * MIN, 'post_tool_use', { tool_name: 'Bash', tool_input: { command: 'npm test', run_in_background: true } });
    add(start + 9 * MIN, 'stop', {});
    const before = rows().length;
    t.ctx.kv.set('work-health:cursor', 0);
    const f = await loadFeatures(t.ctx);
    await app.close();
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    const t0 = Date.now();
    await startFeatureServices(t.ctx);
    const startedIn = Date.now() - t0;
    await workHealthReady(t.ctx);
    const mine = rows().filter((r) => r.at >= start && r.at <= start + 10 * MIN);
    expect(rows().length).toBeGreaterThan(before - 1);
    expect(mine.map((r) => r.kind).sort()).toEqual(['done', 'tests-none']); // the background run did not count as a pass
    expect(mine.find((r) => r.kind === 'done')?.value).toBe(9 * MIN);
    expect(startedIn).toBeLessThan(2000);
  });
});

describe('turned off during the fill', () => {
  it('keeps the cursor where the fill stopped, so the stored events it had not read are read when it starts again', async () => {
    const c = makeCtx([root]);
    try {
      const ingest = (i: number) => c.ctx.sessions.ingest({ ts: Date.now() - 3600_000 + i, session_id: 'fill-stop', project: 'demo', agent: 'main', kind: 'notification', summary: '', payload: { cwd: project } });
      for (let i = 0; i < 1200; i++) ingest(i); // more than two chunks of 500
      const w = startWorkHealth(c.ctx);
      ingest(5000); // a live event while the fill runs: it is held, and its id is above every stored one
      const held = (c.ctx.db.prepare('SELECT max(id) AS m FROM events').get() as { m: number }).m;
      await new Promise<void>((res) => setImmediate(res)); // the fill reads its first chunk
      w.stop();
      await w.ready;
      const cursor = c.ctx.kv.get<number>(CURSOR_KEY, 0);
      expect(cursor).toBeGreaterThan(0);
      expect(cursor).toBeLessThan(held - 1);
    } finally { await c.cleanup(); }
  });
});
