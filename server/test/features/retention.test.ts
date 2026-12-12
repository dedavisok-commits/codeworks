import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import clipboardRoutes from '../../src/routes/clipboard.js';
import { featureOn, featureStores, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { dropLane, laneAt, putLane } from '../../src/features/lanes/lanes.js';
import { laneDbName, projectTag, setDatabaseTestPaths } from '../../src/services/databases.js';
import { RETENTION_DEFAULTS, restoreKeepMs, retention, setRetentionSource } from '../../src/lib/retention.js';
import { parseRetention } from '../../src/features/retention/index.js';
import { FOLDER_ENTRIES_MAX, FOLDER_NOT_REMOVED, eraseDeps, folderFacts, planRecords, walkFolder, SAME_NAME } from '../../src/features/retention/erase.js';
import { ErrorInbox } from '../../src/services/errorInbox.js';
import { catchUp } from '../../src/features/fleet-search/indexer.js';
import { rowCount } from '../../src/features/fleet-search/store.js';
import { keepDays } from '../../src/features/fleet-search/store.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { fakeOwnCopy } from '../helpers/ownCopy.js';
import { saveRecords } from '../../src/features/own-copies/record.js';
import { browserHeaders, putFeatureSettings, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';

// Data and retention: the periods (defaults are what CodeWorks always kept; off puts them back), the stores that read
// them (events, error inbox, clipboard, restore points, Fleet search), and Delete project: preview first, person-only, typed
// name, nothing while a session runs, the folder only when ticked and typed, never through a link, outside the roots or
// under an off-limits place; links inside the folder are removed as links, never followed. Temporary folders only.

describe('the periods', () => {
  it('parse: whole numbers inside their limits, the rest refused; missing ones take the default', () => {
    expect(parseRetention(undefined)).toEqual(RETENTION_DEFAULTS);
    expect(parseRetention({ eventsDays: 120 })).toEqual({ ...RETENTION_DEFAULTS, eventsDays: 120 });
    expect(() => parseRetention({ eventsDays: 0 })).toThrow(/Activity events \(days\) must be a whole number from 1 to 3650/);
    expect(() => parseRetention({ clipboardKeep: 2.5 })).toThrow(/Clipboard/);
    expect(() => parseRetention({ restoreHours: '48' })).toThrow(/Restore points/);
    expect(() => parseRetention([1])).toThrow();
  });

  it('retention(): defaults with no source, a bad value from the source falls back to its default', () => {
    setRetentionSource(null);
    expect(retention()).toEqual(RETENTION_DEFAULTS);
    setRetentionSource(() => ({ eventsDays: 90, errorsDays: -1, restoreHours: 2 }));
    expect(retention()).toMatchObject({ eventsDays: 90, errorsDays: 30, restoreHours: 2 });
    expect(restoreKeepMs()).toBe(2 * 3600_000);
    expect(keepDays()).toBe(90);
    setRetentionSource(() => { throw new Error('x'); });
    expect(retention()).toEqual(RETENTION_DEFAULTS);
    setRetentionSource(null);
  });

  it("the error inbox's prune follows the period, and open entries stay", () => {
    const t = makeCtx();
    const inbox = new ErrorInbox(t.ctx);
    const now = Date.now();
    const add = (status: string, at: number, fp: string) => t.ctx.db.prepare("INSERT INTO errors (fingerprint, source, project, message, first_seen, last_seen, status, status_at) VALUES (?, 'php', 'p', 'm', ?, ?, ?, ?)").run(fp, at, at, status, at);
    add('fixed', now - 10 * 86_400_000, 'a');
    add('open', now - 100 * 86_400_000, 'b');
    inbox.prune(now);
    expect((t.ctx.db.prepare('SELECT COUNT(*) AS n FROM errors').get() as { n: number }).n).toBe(2);
    setRetentionSource(() => ({ errorsDays: 7 }));
    inbox.prune(now);
    expect((t.ctx.db.prepare('SELECT fingerprint FROM errors').all() as Array<{ fingerprint: string }>).map((r) => r.fingerprint)).toEqual(['b']);
    setRetentionSource(null);
    void t.cleanup();
  });

  it('walkFolder counts files and bytes without following a link out of the folder', async () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwwalk-')));
    const a = path.join(tmp, 'a'), b = path.join(tmp, 'b');
    fs.mkdirSync(path.join(a, 'sub'), { recursive: true });
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(a, 'sub', 'f.txt'), '12345');
    fs.writeFileSync(path.join(b, 'big.bin'), 'x'.repeat(1000));
    fs.symlinkSync(b, path.join(a, 'outside'));
    expect(await walkFolder(a)).toMatchObject({ files: 2, bytes: 5 + Buffer.byteLength(b), mount: false, tooBig: false });
    expect((await walkFolder(a, 1)).tooBig).toBe(true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('the folder facts, and same-name projects', () => {
  let t: TestCtx;
  let tmp: string;
  let rootA: string;
  let rootB: string;
  const mk = (...p: string[]) => { const d = path.join(...p); fs.mkdirSync(d, { recursive: true }); return d; };

  beforeAll(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfold-')));
    rootA = mk(tmp, 'rootA');
    rootB = mk(tmp, 'rootB');
    mk(rootA, 'plain', 'src');
    fs.writeFileSync(path.join(rootA, 'plain', 'src', 'x.txt'), 'x');
    t = makeCtx([rootA, rootB]);
  });
  afterAll(async () => { eraseDeps.maxEntries = FOLDER_ENTRIES_MAX; await t.cleanup(); try { fs.chmodSync(path.join(rootA, 'plain', 'shut'), 0o755); } catch { /* none */ } fs.rmSync(tmp, { recursive: true, force: true }); });

  it('sizes the folder, says when the size is only a part, and that a folder with no .git is no repository', async () => {
    const real = fs.realpathSync(path.join(rootA, 'plain'));
    expect(await folderFacts(real)).toEqual({ path: real, files: 1, bytes: 1, partial: false, git: null });
    eraseDeps.maxEntries = 1;
    expect((await folderFacts(real)).partial).toBe(true);
    eraseDeps.maxEntries = FOLDER_ENTRIES_MAX;
    const shut = mk(rootA, 'plain', 'shut');
    fs.chmodSync(shut, 0o000);
    if (process.getuid?.() !== 0) expect((await folderFacts(real)).partial).toBe(true);
    fs.chmodSync(shut, 0o755);
  });

  it("says when the git state couldn't be read", async () => {
    const broken = mk(rootA, 'broken');
    fs.writeFileSync(path.join(broken, '.git'), 'gitdir: /nowhere/at/all\n');
    expect((await folderFacts(fs.realpathSync(broken))).git).toMatchObject({ repo: true, unread: true });
  });

  it('counts commits on no remote on every local branch and a detached HEAD, not only the checked-out branch, an orphan HEAD too; a repository with no commit has none', async () => {
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
      cwd, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
    const remote = mk(rootA, 'remote.git');
    git(remote, 'init', '-q', '--bare');
    const repo = mk(rootA, 'branches');
    git(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'first');
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', 'origin', 'main');
    // A side branch with two commits never pushed, and main (pushed) checked out again.
    git(repo, 'checkout', '-qb', 'wip');
    for (const n of ['b', 'c']) { fs.writeFileSync(path.join(repo, `${n}.txt`), n); git(repo, 'add', '.'); git(repo, 'commit', '-qm', n); }
    git(repo, 'checkout', '-q', 'main');
    expect((await folderFacts(fs.realpathSync(repo))).git).toMatchObject({ unread: false, uncommitted: 0, remotes: 1, unpushed: 2 });
    // A commit made on a detached HEAD is on no branch at all, and may be the only copy: it counts too.
    git(repo, 'checkout', '-q', '--detach');
    fs.writeFileSync(path.join(repo, 'd.txt'), 'd'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'detached');
    expect((await folderFacts(fs.realpathSync(repo))).git).toMatchObject({ unread: false, uncommitted: 0, remotes: 1, unpushed: 3 });
    // A HEAD with no commit yet (git checkout --orphan) while the side branch still holds its two unpushed commits: they
    // still count (HEAD itself can't be read, and that must never read as 0).
    git(repo, 'checkout', '-q', 'wip');
    git(repo, 'checkout', '-q', '--orphan', 'fresh');
    expect((await folderFacts(fs.realpathSync(repo))).git).toMatchObject({ unread: false, remotes: 1, unpushed: 2 });
    const empty = mk(rootA, 'unborn');
    git(empty, 'init', '-q');
    expect((await folderFacts(fs.realpathSync(empty))).git).toMatchObject({ unread: false, unpushed: 0 });
  });

  it('activity events and errors are kept when another project has the same folder name', () => {
    mk(rootB, 'plain');
    const recs = planRecords(t.ctx, 'plain', fs.realpathSync(path.join(rootA, 'plain')));
    expect(recs.find((r) => r.id === 'core:events')).toMatchObject({ note: SAME_NAME });
    expect(recs.find((r) => r.id === 'core:events')?.count).toBeUndefined();
    fs.rmdirSync(path.join(rootB, 'plain'));
    expect(planRecords(t.ctx, 'plain', fs.realpathSync(path.join(rootA, 'plain'))).find((r) => r.id === 'core:events')?.count).toBe(0);
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let tmp: string;
  let root: string;
  let proj: string;
  let keep: string;
  let outside: string;
  const sid = crypto.randomUUID();
  const q = (s: string) => encodeURIComponent(s);
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload, headers: browserHeaders(t) });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  const ev = (project: string, cwd: string, command: string, session = sid) =>
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: session, project, agent: 'main', kind: 'post_tool_use', summary: '', payload: { cwd, tool_name: 'Bash', tool_input: { command } } });
  const preview = async (p = proj) => (await get(`/api/retention/erase-preview?project=${q(p)}`));
  const count = (sql: string, ...a: unknown[]) => (t.ctx.db.prepare(sql).get(...a) as { n: number }).n;

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwerase-')));
    root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    keep = path.join(root, 'keep');
    outside = path.join(tmp, 'outside');
    for (const d of [proj, keep, outside]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(outside, 'precious.txt'), 'never removed');
    git(proj, 'init', '-q');
    fs.writeFileSync(path.join(proj, 'a.txt'), 'hello');
    git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'first');
    fs.writeFileSync(path.join(proj, 'b.txt'), 'not committed');
    fs.symlinkSync(outside, path.join(proj, 'link-out'));
    git(keep, 'init', '-q');
    t = makeCtx([root]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, clipboardRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { eraseDeps.now = () => Date.now(); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('is on, with the periods CodeWorks always kept; a changed period reaches the stores, and off puts the defaults back', async () => {
    expect(featureOn('retention')).toBe(true);
    expect(retention()).toEqual(RETENTION_DEFAULTS);
    expect((await putFeatureSettings(app, t, 'retention', { eventsDays: 90, clipboardKeep: 3, restoreHours: 12 })).statusCode).toBe(200);
    expect(retention()).toMatchObject({ eventsDays: 90, clipboardKeep: 3, restoreHours: 12 });
    expect((await putFeatureSettings(app, t, 'retention', { eventsDays: 0 })).statusCode).toBe(400);
    for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/api/clipboard', payload: { text: `item ${i}`, source: 'other' }, headers: browserHeaders(t) });
    expect(count('SELECT COUNT(*) AS n FROM clipboard WHERE pinned = 0')).toBe(3);
    const r = (await get('/api/retention')).json() as { now: { eventsDays: number }; oldest: Record<string, unknown> };
    expect(r.now.eventsDays).toBe(90);
    expect((await setFeature(app, t, 'retention', false)).statusCode).toBe(200);
    expect(retention()).toEqual(RETENTION_DEFAULTS);
    const off = await get('/api/retention');
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('retention');
    expect((await setFeature(app, t, 'retention', true)).statusCode).toBe(200);
    await startFeatureServices(t.ctx);
    expect(retention().eventsDays).toBe(90);
    expect((await putFeatureSettings(app, t, 'retention', {})).statusCode).toBe(200);
  });

  it("is the person's only", async () => {
    for (const r of [
      await app.inject({ method: 'GET', url: '/api/retention', headers: { cookie: t.cookie } }),
      await app.inject({ method: 'GET', url: `/api/retention/erase-preview?project=${q(proj)}`, headers: { cookie: t.cookie } }),
      await app.inject({ method: 'POST', url: '/api/retention/erase', payload: { project: proj }, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } }),
    ]) expect(r.statusCode).toBe(403);
  });

  it('refuses a link, a folder outside the roots, a folder that is not a project', async () => {
    fs.symlinkSync(proj, path.join(root, 'alias'));
    expect((await preview(path.join(root, 'alias'))).statusCode).toBe(400);
    expect((await preview(outside)).statusCode).toBe(404);
    expect((await preview(path.join(proj, 'nope'))).statusCode).toBe(404);
    expect((await preview('relative/path')).statusCode).toBe(400);
    fs.unlinkSync(path.join(root, 'alias'));
  });

  it("previews CodeWorks' records, the folder's size and git state, and what is never removed; nothing goes yet", async () => {
    ev('demo', proj, 'echo demo-one');
    ev('keep', keep, 'echo keep-one', crypto.randomUUID());
    t.ctx.db.prepare("INSERT INTO errors (fingerprint, source, project, message, first_seen, last_seen) VALUES ('d1', 'php', 'demo', 'm', 1, 1), ('k1', 'php', 'keep', 'm', 1, 1)").run();
    await catchUp(t.ctx);
    expect(rowCount(t.ctx.db)).toBeGreaterThanOrEqual(2);
    const p = (await preview()).json() as { project: { name: string }; records: Array<{ id: string; count?: number }>; folder: { partial: boolean; files: number; git: { unread: boolean; uncommitted: number; unpushed: number; remotes: number } }; notRemoved: string[]; blocked: string[]; token: string };
    expect(p.project.name).toBe('demo');
    expect(p.records.find((r) => r.id === 'core:events')?.count).toBe(1);
    expect(p.records.find((r) => r.id === 'core:errors')?.count).toBe(1);
    expect(p.records.some((r) => r.id.startsWith('feature:fleet-search:'))).toBe(true);
    expect(p.folder.partial).toBe(false);
    expect(p.folder.git).toMatchObject({ unread: false, uncommitted: 2, unpushed: 1, remotes: 0 }); // b.txt and the link: not committed
    expect(p.notRemoved.join(' ')).toMatch(/transcripts/);
    expect(p.blocked.length).toBe(1); // its session was heard from just now (the next test)
    expect(count("SELECT COUNT(*) AS n FROM events WHERE project = 'demo'")).toBe(1);
  });

  it('refuses while a session runs in the project (one heard from in the last 15 minutes); not once it has gone quiet', async () => {
    eraseDeps.now = () => Date.now();
    const p = (await preview()).json() as { blocked: string[]; token: string };
    expect(p.blocked.join(' ')).toMatch(/A session is running in this project/);
    const r = await post('/api/retention/erase', { project: proj, token: p.token, confirm: 'demo' });
    expect(r.statusCode).toBe(409);
    expect(count("SELECT COUNT(*) AS n FROM events WHERE project = 'demo'")).toBeGreaterThan(0);
    // An hour later, as far as the check knows: nothing heard from it, so it no longer counts as running.
    eraseDeps.now = () => Date.now() + 3600_000;
    expect(((await preview()).json() as { blocked: string[] }).blocked).toEqual([]);
  });

  it("counts a session running in one of the project's own copies, and names the copies' folders as kept", async () => {
    const copies = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwerase-cp-')));
    try {
      const rec = fakeOwnCopy(t.ctx.kv, keep, copies);
      const id = crypto.randomUUID();
      t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'keep', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: rec.path } });
      const v = t.ctx.sessions.get(id)!;
      v.taskFile = path.join(rec.path, '.codeworks', `task-${id.slice(0, 8)}.md`);
      v.tmux = 'cw-keep-copy';
      v.status = 'idle';
      const p = (await preview(keep)).json() as { blocked: string[]; notRemoved: string[]; token: string };
      expect(p.blocked.join(' ')).toMatch(/A session is running in this project \(cw-keep-copy\)/);
      expect(p.notRemoved.join(' ')).toContain(rec.path);
      expect((await post('/api/retention/erase', { project: keep, token: p.token, confirm: 'keep' })).statusCode).toBe(409);
      v.status = 'done';
    } finally { t.ctx.db.prepare("DELETE FROM events WHERE project = 'keep' AND kind = 'session_start'").run(); saveRecords(t.ctx.kv, {}); fs.rmSync(copies, { recursive: true, force: true }); fs.rmSync(path.join(keep, '.git', 'worktrees'), { recursive: true, force: true }); }
  });

  it("needs the preview's token and the typed name, and never takes the folder", async () => {
    let r = await post('/api/retention/erase', { project: proj, token: 'nope', confirm: 'demo' });
    expect(r.statusCode).toBe(409);
    const { token } = (await preview()).json() as { token: string };
    r = await post('/api/retention/erase', { project: proj, token, confirm: 'Demo' });
    expect(r.statusCode).toBe(400);
    r = await post('/api/retention/erase', { project: proj, token, confirm: 'demo', folder: true });
    expect(r.statusCode).toBe(400);
    expect((r.json() as { error?: string; message?: string }).message ?? (r.json() as { error?: string }).error).toMatch(/doesn't remove project folders yet/);
    expect(fs.existsSync(proj)).toBe(true);
    expect(count("SELECT COUNT(*) AS n FROM events WHERE project = 'demo'")).toBeGreaterThan(0);
  });

  it("deletes CodeWorks' records of the project and keeps the folder; another project is untouched", async () => {
    const { token } = (await preview()).json() as { token: string };
    const r = await post('/api/retention/erase', { project: proj, token, confirm: 'demo' });
    expect(r.statusCode).toBe(200);
    const res = r.json() as { removed: Array<{ id: string; count?: number }>; failed: unknown[]; folder: { asked: boolean; removed: boolean } };
    expect(res.failed).toEqual([]);
    expect(res.folder).toEqual({ path: proj, removed: false, note: FOLDER_NOT_REMOVED });
    expect(count("SELECT COUNT(*) AS n FROM events WHERE project = 'demo'")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM errors WHERE project = 'demo'")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM events WHERE project = 'keep'")).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM errors WHERE project = 'keep'")).toBe(1);
    expect(count("SELECT COUNT(*) AS n FROM f_fleet_search__rows WHERE project = ?", proj)).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM f_fleet_search__rows WHERE project = ?", keep)).toBe(1);
    expect(fs.existsSync(path.join(proj, 'a.txt'))).toBe(true);
    // The token was used up.
    expect((await post('/api/retention/erase', { project: proj, token, confirm: 'demo' })).statusCode).toBe(409);
    const line = t.ctx.db.prepare("SELECT summary FROM events WHERE kind = 'cw_project_erased' ORDER BY id DESC LIMIT 1").get() as { summary: string };
    expect(line.summary).toMatch(/^Delete project: demo: CodeWorks' records removed .*folder kept$/);
  });

  it('takes copy sites away before the Database window forgets the logins (they need the copy-database login); the preview says a last copy is kept', async () => {
    const site = path.join(root, 'withsite');
    fs.mkdirSync(site, { recursive: true });
    const store = path.join(tmp, 'logins');
    fs.mkdirSync(store, { recursive: true, mode: 0o700 });
    // A socket nobody listens on: no database server is ever reached.
    setDatabaseTestPaths({ socket: path.join(tmp, 'no-such.sock'), store });
    const tag = projectTag(site);
    for (const f of [`${tag}.lane.cnf`, `${tag}.lane.json`]) {
      fs.writeFileSync(path.join(store, f), f.endsWith('.json') ? JSON.stringify({ project: site, user: 'u', created: false }) : '[client]\npassword=pw-1\n', { mode: 0o600 });
    }
    const copy = path.join(tmp, 'copies', 'withsite-a');
    putLane(t.ctx.kv, { copy, name: 'withsite-a', project: site, port: 7895, at: Date.now(), database: { id: 'shop', source: 'shop', name: laneDbName(site, 'withsite-a'), structureOnly: false, state: 'ready', notes: [], at: Date.now() } });
    // Each store's erase step, in the order Delete project runs them.
    const order: string[] = [];
    const wrapped = featureStores().filter((x) => x.store.perProject && (x.feature === 'lanes' || x.feature === 'database'));
    expect(wrapped.map((x) => x.feature).sort()).toEqual(['database', 'lanes']);
    // The copy sites' step reads the own copies' records, so it must come before theirs (A to Z: lanes, then own-copies).
    const ids = featureStores().filter((x) => x.store.perProject).map((x) => x.feature);
    expect(ids.indexOf('lanes')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('lanes')).toBeLessThan(ids.indexOf('own-copies'));
    const real = wrapped.map((x) => { const s = x.store as { eraseProject: (c: unknown, p: string) => unknown }; const was = s.eraseProject; s.eraseProject = (c, p) => { order.push(x.feature); return was(c, p); }; return () => { s.eraseProject = was; }; });
    try {
      const plan = (await preview(site)).json() as { token: string; records: Array<{ id: string; note?: string }> };
      expect(plan.records.find((r) => r.id.startsWith('feature:lanes:'))?.note).toMatch(/full copy of its copy database is kept 48 hours/);
      const r = await post('/api/retention/erase', { project: site, token: plan.token, confirm: 'withsite' });
      expect(r.statusCode).toBe(200);
      // The Database window's store runs after the copy sites' step, although "database" comes first A to Z.
      expect(order).toEqual(['lanes', 'database']);
      // The copy database couldn't be dropped here (no database server): its site and the copy-database login stay.
      const res = r.json() as { failed: Array<{ id: string; why: string }> };
      expect(res.failed.find((x) => x.id.startsWith('feature:lanes:'))?.why).toMatch(/Copy databases left on the server/);
      expect(laneAt(t.ctx.kv, copy)).toBeDefined();
      expect(fs.existsSync(path.join(store, `${tag}.lane.cnf`))).toBe(true);
    } finally {
      for (const undo of real) undo();
      dropLane(t.ctx.kv, copy);
      setDatabaseTestPaths({ socket: null, store: null });
    }
  });
});
