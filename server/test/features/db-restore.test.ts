import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import zlib from 'node:zlib';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { makeCtx, type TestCtx } from '../testctx.js';
import { buildApp } from '../../src/app.js';
import restoreRoutes from '../../src/routes/restore.js';
import { HOOK_TOKEN, PROXY_SECRET } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { loadFeatures, setFeatureOn, stopFeatures, startFeatureServices } from '../../src/features/loader.js';
import { RestorePoints, restorePoints, KEEP_MS, KEEP_MIGRATION_COPIES } from '../../src/services/restorePoints.js';
import { loginOf, setDatabaseTestPaths, trySaveLogin, writeDeclarations, declarationOf, dumpDatabase, importDump, sqlAs, DumpScanner, restoreGrantsMissing, restoreGrantsProblem, stripDefiners, saveScratchLogin, scratchLoginOf, scratchGrantsProblem, scratchLoginReady, objectsFile, newScratchName, scratchTarget, projectTag, grantsOutside, sandboxedForTests, privateCopy, loadPrivate, closePrivateCopy } from '../../src/services/databases.js';
import { copiesOf, copyName, dropLeftoverScratch, holdFolder, HOLD_REUSE_MS, pointHook, PROCESS_START, recentHold, startHold, waitHold } from '../../src/features/db-restore/copies.js';
import { busyWhy, compare, putBackDatabase, setBetweenForTests } from '../../src/features/db-restore/putBack.js';
import { setRetentionSource } from '../../src/lib/retention.js';
import { canRunMariadb, startMariadb, type TestServer } from './mariadbTestServer.js';

// Database restore points: server/src/features/db-restore/ and its part of services/restorePoints.ts. Every
// database here is on a throwaway MariaDB server this file starts in its own temp folder and stops (mariadbTestServer.ts);
// the restore store and the project are temp folders. Never the box's MariaDB, never the live ~/.codeworks.

const FEATURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
let srv: TestServer;
let t: TestCtx;
let tmp: string;
let root: string;
let proj: string;
let store: string;
let shift = 0;
let rp: RestorePoints;
let restoreEdition: () => void = () => undefined;
const write = (rel: string, text: string, at = proj) => { const f = path.join(at, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const count = (sql: string) => Number(/\n(\d+)\s*$/.exec(srv.admin(sql))?.[1] ?? NaN);
let dbName = '';
/** The test database's name as a grant must write it: each `_` as `\_` (a bare `_` is a pattern). */
const escDb = () => dbName.replace(/_/g, '\\_');
/** Home edition: the scratch login the owner makes (rights on the scratch databases only), stored once for the file. */
async function homeScratch() {
  if (scratchLoginOf(proj)) return;
  const user = `scr_${projectTag(proj)}`;
  srv.admin(`CREATE USER IF NOT EXISTS '${user}'@'localhost' IDENTIFIED BY 'scr-1'; GRANT ALL PRIVILEGES ON ${scratchTarget(proj)}.* TO '${user}'@'localhost';`);
  await saveScratchLogin(proj, declarationOf(proj, 'shop'), user, 'scr-1');
}

beforeAll(async () => {
  if (!canRunMariadb) return;
  srv = await startMariadb();
  setDatabaseTestPaths({ socket: srv.sock, store: path.join(srv.base, 'logins') });
}, 60_000);
afterAll(async () => { setDatabaseTestPaths({ socket: null, store: null }); await srv?.stop(); }, 30_000);

beforeEach(() => {
  if (!canRunMariadb) return;
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwdbr-')));
  root = path.join(tmp, 'www');
  proj = path.join(root, 'shop');
  store = path.join(tmp, 'store');
  fs.mkdirSync(proj, { recursive: true });
  write('index.php', '<?php echo 1;');
  t = makeCtx([root]);
  shift = 0;
  rp = restorePoints(t.ctx, { dir: store, clock: () => Date.now() + shift });
  rp.setPointHook(pointHook(t.ctx));
  rp.setEnabled(proj, true);
  // A database of its own for each test, so nothing carries over.
  dbName = `shop_${crypto.randomBytes(3).toString('hex')}`;
  srv.admin(`CREATE DATABASE ${dbName};
    CREATE TABLE ${dbName}.customers (id INT PRIMARY KEY, name VARCHAR(40), password VARCHAR(80)) ENGINE=InnoDB;
    CREATE TABLE ${dbName}.orders (id INT PRIMARY KEY, customer_id INT, FOREIGN KEY (customer_id) REFERENCES ${dbName}.customers(id)) ENGINE=InnoDB;
    INSERT INTO ${dbName}.customers VALUES (1, 'Ana', 'secret-hash-1'), (2, 'Ben', 'secret-hash-2');
    INSERT INTO ${dbName}.orders VALUES (10, 1), (11, 2), (12, 2);`);
  writeDeclarations(proj, [{ id: 'shop', engine: 'mariadb', database: dbName }]);
  restoreEdition = setEditionForTests('clean'); // this server account's own login copies and puts back
});
afterEach(async () => {
  if (!canRunMariadb) return;
  restoreEdition();
  rp.setPointHook(null);
  await rp.idle();
  srv.admin(`DROP DATABASE IF EXISTS ${dbName}`);
  await t.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const take = async (reason: 'manual' | 'prompt' | 'migration' = 'manual', text = 'x') => {
  write('index.php', `<?php echo ${Math.random()};`); // a point needs a change in the files
  const r = await rp.take(proj, { reason, text });
  if (!('id' in r)) throw new Error(r.skipped);
  return r.id;
};

describe.skipIf(!canRunMariadb)('copies with restore points', () => {
  it('a point taken by hand copies the declared database: private, gzip, exact counts, never in the project', async () => {
    const id = await take('manual');
    const copies = copiesOf(t.ctx, proj)[id];
    expect(copies).toEqual([expect.objectContaining({ db: 'shop', database: dbName, tables: { customers: 2, orders: 3 } })]);
    const file = path.join(rp.dbDirOf(proj), copyName(id, 'shop'));
    expect(fs.statSync(file).mode & 0o077).toBe(0);
    expect(fs.statSync(rp.dbDirOf(proj)).mode & 0o077).toBe(0);
    expect(file.startsWith(store)).toBe(true);
    expect(fs.readdirSync(proj).some((n) => n.includes('.sql'))).toBe(false);
  });

  it('home edition without a restore login: a hand point says why; a prompt point copies nothing', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('home');
    const id = await take('manual');
    expect(copiesOf(t.ctx, proj)[id]).toEqual([expect.objectContaining({ skipped: expect.stringMatching(/No restore login/) })]);
    const p = await take('prompt');
    expect(copiesOf(t.ctx, proj)[p]).toBeUndefined();
  });

  it('home edition with a restore login (tried first) copies, and can put back', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('home');
    srv.admin(`CREATE USER IF NOT EXISTS 'shop_rw'@'localhost' IDENTIFIED BY 'rw-pass-1';
      GRANT ALL PRIVILEGES ON \`${escDb()}\`.* TO 'shop_rw'@'localhost';`);
    const d = declarationOf(proj, 'shop');
    await expect(trySaveLogin(proj, d, 'shop_rw', 'wrong', false, 'restore')).rejects.toMatchObject({ statusCode: 400 });
    await trySaveLogin(proj, d, 'shop_rw', 'rw-pass-1', false, 'restore');
    const id = await take('manual');
    expect(copiesOf(t.ctx, proj)[id]?.[0]).toMatchObject({ tables: { customers: 2, orders: 3 } });
    await homeScratch();
    srv.admin(`DELETE FROM ${dbName}.orders WHERE id = 12`);
    await putBackDatabase(t.ctx, proj, id, 'shop', []);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(3);
    srv.admin("DROP USER 'shop_rw'@'localhost'");
  });

  it('the prompt backstop copies a small database that changed, and nothing when unchanged', async () => {
    await new Promise((r) => setTimeout(r, 2100)); // no table changed in the last 2 s (the server's times are whole seconds)
    const a = await take('prompt');
    expect(copiesOf(t.ctx, proj)[a]?.[0]?.tables).toEqual({ customers: 2, orders: 3 });
    const updateKnown = !/NULL/.test(srv.admin(`SELECT UPDATE_TIME FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${dbName}'`));
    const b = await take('prompt');
    if (updateKnown) expect(copiesOf(t.ctx, proj)[b]).toBeUndefined();
    srv.admin(`INSERT INTO ${dbName}.customers VALUES (3, 'Cy', 'h')`);
    await new Promise((r) => setTimeout(r, 1100)); // UPDATE_TIME has whole seconds
    const c = await take('prompt');
    expect(copiesOf(t.ctx, proj)[c]?.[0]?.tables).toEqual({ customers: 3, orders: 3 });
  });

  it('copies go with their point (48 hours), and count toward the store\'s cap', async () => {
    const id = await take('manual');
    const file = path.join(rp.dbDirOf(proj), copyName(id, 'shop'));
    expect(fs.existsSync(file)).toBe(true);
    shift = KEEP_MS + 3600_000;
    await rp.pruneAll(); await rp.idle();
    expect(fs.existsSync(file)).toBe(false);
    expect(copiesOf(t.ctx, proj)[id]).toBeUndefined();
    // A store with no room left: the copy is skipped and says why (the point stands).
    const room = rp.roomFor.bind(rp);
    rp.roomFor = () => 10;
    try {
      const full = await take('manual');
      expect(copiesOf(t.ctx, proj)[full]).toEqual([expect.objectContaining({ skipped: expect.stringMatching(/the restore points store has 0 MB left/) })]);
      expect(fs.existsSync(path.join(rp.dbDirOf(proj), copyName(full, 'shop')))).toBe(false);
    } finally { rp.roomFor = room; }
    // ...and a copy counts toward the store's size.
    const before = rp.roomFor(proj);
    await take('manual');
    rp.recount(proj);
    expect(rp.roomFor(proj)).toBeLessThan(before);
  });
});

describe.skipIf(!canRunMariadb)('putting a database back', () => {
  it('row counts then and now, then a put-back: a copy first, a scratch database proves it, new tables only when ticked', async () => {
    const id = await take('manual');
    srv.admin(`DELETE FROM ${dbName}.orders; ALTER TABLE ${dbName}.customers DROP COLUMN password; CREATE TABLE ${dbName}.new_one (x INT); CREATE TABLE ${dbName}.keep_me (x INT)`);
    const cmp = await compare(t.ctx, proj, id, 'shop');
    expect(cmp).toMatchObject({ then: { customers: 2, orders: 3 }, now: { customers: 2, orders: 0, new_one: 0, keep_me: 0 }, added: ['keep_me', 'new_one'], gone: [] });
    // The undo point's text gives the point's time in local time, as the Restore points list beside it does.
    const tz = process.env.TZ;
    process.env.TZ = 'Etc/GMT+3';
    let res: Awaited<ReturnType<typeof putBackDatabase>>;
    try {
      res = await putBackDatabase(t.ctx, proj, id, 'shop', ['new_one']);
      const pts = (await rp.list(proj)).points;
      const at = pts.find((p) => p.id === id)!.at;
      const local = new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      expect(pts.find((p) => p.id === res.undoId)?.text).toBe(`Before putting back the database ${dbName} from the point of ${local}`);
    } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
    expect(res.tables).toEqual({ customers: 2, orders: 3, keep_me: 0 });
    expect(res.dropped).toEqual(['new_one']);
    expect(srv.admin(`SELECT password FROM ${dbName}.customers WHERE id = 1`)).toContain('secret-hash-1'); // the column is back
    expect(srv.admin("SHOW DATABASES LIKE 'cw\\_restore\\_%'").trim()).toBe('');
    // The undo: the point taken just before has a copy of the database as it was.
    const undo = copiesOf(t.ctx, proj)[res.undoId]?.[0];
    expect(undo?.tables).toEqual({ customers: 2, orders: 0, new_one: 0, keep_me: 0 });
    await putBackDatabase(t.ctx, proj, res.undoId, 'shop', []);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(0);
  });

  it('a copy that doesn\'t give the same rows in the scratch database is never put into the real one', async () => {
    const id = await take('manual');
    srv.admin(`DELETE FROM ${dbName}.orders WHERE id = 10`);
    const metaFile = path.join(rp.dbDirOf(proj), `${id}-shop.json`);
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    meta.tables.orders = 99; // the record no longer matches the copy
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow(/didn't give the same rows in a scratch database \(orders\)/);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(2);
    expect(srv.admin("SHOW DATABASES LIKE 'cw\\_restore\\_%'").trim()).toBe('');
  });

  it('refused while Claude works in the project, and when the point has no copy', async () => {
    const id = await take('manual');
    const list = t.ctx.sessions.list.bind(t.ctx.sessions);
    t.ctx.sessions.list = () => [{ id: 'S1', name: 'alpha', cwd: proj, status: 'working' } as never];
    try {
      await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow(/Claude is working in this project/);
    } finally { t.ctx.sessions.list = list; }
    restoreEdition();
    restoreEdition = setEditionForTests('home');
    const none = await take('manual');
    restoreEdition();
    restoreEdition = setEditionForTests('clean');
    await expect(putBackDatabase(t.ctx, proj, none, 'shop', [])).rejects.toThrow(/no copy of this database/);
  });
});

describe.skipIf(!canRunMariadb)('the hold before a database change', () => {
  it('starts a point with a copy and answers go once it is made; nothing to hold when restore points are off', async () => {
    const holdId = startHold(t.ctx, proj, 'php artisan migrate');
    let a = await waitHold(holdId, 20_000);
    if (a === 'wait') a = await waitHold(holdId, 20_000);
    expect(a).toBe('go');
    const pts = (await rp.list(proj)).points;
    expect(pts[0]).toMatchObject({ reason: 'migration', text: 'php artisan migrate' });
    expect(copiesOf(t.ctx, proj)[pts[0].id]?.[0]?.tables).toEqual({ customers: 2, orders: 3 });
    expect(await waitHold('no-such-hold')).toBe('unknown'); // a hold this CodeWorks doesn't know: the bridge asks again
    rp.setEnabled(proj, false);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: 'sess-1', project: 'shop', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    expect(holdFolder(t.ctx, 'sess-1')).toBeNull();
    rp.setEnabled(proj, true);
    expect(holdFolder(t.ctx, 'sess-1')).toBe(proj);
  });

  it('a change within a minute of a copy taken before a change shares it (no new point); older, or by hand, doesn\'t', async () => {
    expect(recentHold(t.ctx, proj)).toBe(false);
    await take('manual');
    expect(recentHold(t.ctx, proj)).toBe(false);
    await take('migration', 'php artisan migrate');
    expect(recentHold(t.ctx, proj)).toBe(true);
    expect(recentHold(t.ctx, proj, Date.now() + HOLD_REUSE_MS + 1)).toBe(false);
  });

  it('making room keeps only the newest few copies taken before a change: a long run of held commands can\'t fill the store for good', async () => {
    const ids: string[] = [];
    for (let i = 0; i < KEEP_MIGRATION_COPIES + 2; i++) {
      srv.admin(`UPDATE ${dbName}.customers SET name = 'n${i}' WHERE id = 1`);
      ids.push(await take('migration', `php artisan migrate ${i}`));
    }
    const makeRoom = (rp as unknown as { makeRoom(real: string, repo: string): Promise<unknown> }).makeRoom.bind(rp);
    expect(await makeRoom(proj, rp.repoOf(proj))).toBe('made');
    await rp.idle();
    const left = new Set((await rp.list(proj)).points.map((p) => p.id));
    for (const id of ids.slice(-KEEP_MIGRATION_COPIES)) expect(left.has(id)).toBe(true);
    expect(ids.slice(0, 2).some((id) => !left.has(id))).toBe(true);
  });
});

describe.skipIf(!canRunMariadb)('routes, on and off', () => {
  let app: FastifyInstance;
  const h = (extra: Record<string, string> = {}) => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache', ...extra });
  beforeEach(async () => {
    // The home edition (the clean one is reached only through Cloudflare Access): Safety starts off there, so it is turned on,
    // and copies are made with a restore login the owner stored.
    restoreEdition();
    restoreEdition = setEditionForTests('home');
    srv.admin(`CREATE USER IF NOT EXISTS 'route_rw'@'localhost' IDENTIFIED BY 'rw-pass-2';
      GRANT ALL PRIVILEGES ON \`${escDb()}\`.* TO 'route_rw'@'localhost';`);
    await trySaveLogin(proj, declarationOf(proj, 'shop'), 'route_rw', 'rw-pass-2', false, 'restore');
    await homeScratch();
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx, { root: FEATURES });
    expect(f.problems.filter((p) => p.includes('db-restore'))).toEqual([]);
    app = await buildApp(t.ctx, [restoreRoutes, f.routes]);
    await setFeatureOn('db-restore', true);
    await startFeatureServices(t.ctx);
  });
  afterEach(async () => { setViaApacheForTests(null); await setFeatureOn('db-restore', false); await stopFeatures(); await app.close(); srv.admin("DROP USER IF EXISTS 'route_rw'@'localhost'"); });

  it('lists copies (never their rows), compares, and puts back only for the person; off answers the marked 404', async () => {
    // The feature's service set the point hook.
    const ptr = await app.inject({ method: 'POST', url: '/api/restore/point', headers: h(), payload: { folder: proj } });
    const pt = ptr.json() as { id: string };
    if (!pt.id) throw new Error(ptr.body);
    expect(pt.id).toMatch(/^\d+$/);
    await rp.idle();
    const q = new URLSearchParams({ folder: proj }).toString();
    const list = await app.inject({ method: 'GET', url: `/api/db-restore?${q}`, headers: h() });
    expect(list.json()).toMatchObject({ enabled: true, own: false, databases: [{ id: 'shop', database: dbName, login: { user: 'route_rw' } }], copies: { [pt.id]: [{ tables: { customers: 2, orders: 3 } }] } });
    expect(list.body).not.toContain('secret-hash');
    // How long copies are kept: their point's keeping time, set in Data and retention (48 hours unless changed).
    expect(list.json()).toMatchObject({ keepHours: 48 });
    setRetentionSource(() => ({ restoreHours: 6 }));
    try {
      expect((await app.inject({ method: 'GET', url: `/api/db-restore?${q}`, headers: h() })).json()).toMatchObject({ keepHours: 6 });
    } finally { setRetentionSource(null); }
    srv.admin(`DELETE FROM ${dbName}.orders WHERE id = 12`);
    const cmp = await app.inject({ method: 'GET', url: `/api/db-restore/compare?${new URLSearchParams({ folder: proj, point: pt.id, id: 'shop' })}`, headers: h() });
    expect(cmp.json()).toMatchObject({ then: { orders: 3 }, now: { orders: 2 } });
    // Not through Apache (a session's own call): the compare, forgetting the login and the put-back are refused.
    expect((await app.inject({ method: 'GET', url: `/api/db-restore/compare?${new URLSearchParams({ folder: proj, point: pt.id, id: 'shop' })}`, headers: h({ 'x-test-via': 'no' }) })).statusCode).toBe(403);
    const forget = await app.inject({ method: 'POST', url: '/api/db-restore/login/forget', headers: h({ 'x-test-via': 'no' }), payload: { folder: proj, id: 'shop' } });
    expect(forget.statusCode).toBe(403);
    expect(loginOf(proj, declarationOf(proj, 'shop'), 'restore')).toMatchObject({ user: 'route_rw' });
    expect((await app.inject({ method: 'POST', url: '/api/db-restore/login', headers: h({ 'x-test-via': 'no' }), payload: { folder: proj, id: 'shop', user: 'x', password: 'y' } })).statusCode).toBe(403);
    const notPerson = await app.inject({ method: 'POST', url: '/api/db-restore/restore', headers: h({ 'x-test-via': 'no' }), payload: { folder: proj, point: pt.id, id: 'shop' } });
    expect(notPerson.statusCode).toBe(403);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(2);
    const ok = await app.inject({ method: 'POST', url: '/api/db-restore/restore', headers: h(), payload: { folder: proj, point: pt.id, id: 'shop', files: true } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ database: dbName, tables: { customers: 2, orders: 3 }, files: { restored: expect.any(Array) } });
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(3);
    // The bridge's hold: the hook key and a running session.
    const sid = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'shop', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    t.ctx.sessions.get(sid)!.tmux = `cw-shop-${sid.slice(0, 4)}`;
    const hold = await app.inject({ method: 'POST', url: '/api/mod/db-restore/hold', headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1', payload: { sessionId: sid, command: 'npx prisma migrate deploy' } });
    expect(hold.statusCode).toBe(200);
    expect(['go', 'wait']).toContain(hold.json().action);
    await rp.idle();
    await setFeatureOn('db-restore', false);
    const off = await app.inject({ method: 'GET', url: `/api/db-restore?${q}`, headers: h() });
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('db-restore');
    // Off: points no longer copy the database.
    const pt2 = (await app.inject({ method: 'POST', url: '/api/restore/point', headers: h(), payload: { folder: proj } }));
    void pt2;
    await rp.idle();
    write('index.php', '<?php echo 9;');
    const p3 = await rp.take(proj, { reason: 'manual', text: 'off' });
    expect('id' in p3 && copiesOf(t.ctx, proj)[p3.id]).toBeFalsy();
  }, 60_000);
});


/** The rows a copy's file holds per table, read the plain way (one INSERT line per row). */
const rowsInCopy = (file: string) => {
  const out: Record<string, number> = {};
  for (const l of zlib.gunzipSync(fs.readFileSync(file)).toString('utf8').split('\n')) {
    const m = /^INSERT INTO `([^`]+)`/.exec(l);
    if (m) out[m[1]] = (out[m[1]] ?? 0) + 1;
  }
  return out;
};

describe.skipIf(!canRunMariadb)('the probe review\'s cases', () => {
  it('1: a declaration that now names another database never gets that copy (put-back and compare refuse)', async () => {
    const id = await take('manual');
    const other = `${dbName}_b`;
    srv.admin(`CREATE DATABASE ${other}; CREATE TABLE ${other}.customers (id INT PRIMARY KEY, name VARCHAR(40), password VARCHAR(80)); INSERT INTO ${other}.customers VALUES (7, 'Zed', 'z')`);
    writeDeclarations(proj, [{ id: 'shop', engine: 'mariadb', database: other }]);
    await expect(compare(t.ctx, proj, id, 'shop')).rejects.toThrow(/That copy is of the database .* never puts one database's copy into another/);
    await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow(/never puts one database's copy into another/);
    expect(count(`SELECT COUNT(*) FROM ${other}.customers`)).toBe(1);
    expect(srv.admin(`SHOW TABLES FROM ${other}`)).not.toMatch(/orders/);
    srv.admin(`DROP DATABASE ${other}`);
  });

  it('2: the counts are the copy\'s own: a copy taken while rows are being written is still put back', async () => {
    // Rows keep arriving in the background while the point (and its copy) is taken.
    const writer = spawn('bash', ['-c', `for i in $(seq 100 400); do mariadb --no-defaults --socket=${srv.sock} --user=${os.userInfo().username} -e "INSERT INTO ${dbName}.orders VALUES ($i, 1)"; done`], { stdio: 'ignore' });
    const done = new Promise((r) => writer.once('exit', r));
    await new Promise((r) => setTimeout(r, 300));
    const id = await take('manual');
    await done;
    const meta = copiesOf(t.ctx, proj)[id][0];
    // The record's counts are what the copy's own INSERT lines hold, whatever was written meanwhile.
    expect(meta.tables).toEqual(rowsInCopy(path.join(rp.dbDirOf(proj), copyName(id, 'shop'))));
    const res = await putBackDatabase(t.ctx, proj, id, 'shop', []);
    expect(res.tables.orders).toBe(meta.tables!.orders);
    // ...and its undo copy (taken while nothing writes) puts back too.
    await putBackDatabase(t.ctx, proj, res.undoId, 'shop', []);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(304);
  }, 60_000);

  it('3: making room drops prompt-time copies first, and keeps the copies taken before a change and by hand', async () => {
    const mig = await take('migration', 'php artisan migrate');
    srv.admin(`INSERT INTO ${dbName}.customers VALUES (5, 'Ed', 'h')`);
    await new Promise((r) => setTimeout(r, 1100));
    const p1 = await take('prompt');
    expect(copiesOf(t.ctx, proj)[p1]?.[0]?.tables).toBeTruthy();
    for (let i = 0; i < 3; i++) await take('prompt'); // files points with no copy (unchanged database)
    const repo = rp.repoOf(proj);
    const makeRoom = (rp as unknown as { makeRoom(real: string, repo: string): Promise<unknown> }).makeRoom.bind(rp);
    expect(await makeRoom(proj, repo)).toBe('made');
    expect(fs.existsSync(path.join(rp.dbDirOf(proj), copyName(p1, 'shop')))).toBe(false); // the prompt-time copy went
    expect(fs.existsSync(path.join(rp.dbDirOf(proj), copyName(mig, 'shop')))).toBe(true);
    fs.rmSync(path.join(repo, 'cw-room'));
    expect(await makeRoom(proj, repo)).toBe('made'); // then old points, never the one with the migration copy
    await rp.idle();
    expect(fs.existsSync(path.join(rp.dbDirOf(proj), copyName(mig, 'shop')))).toBe(true);
    expect((await rp.list(proj)).points.some((p) => p.id === mig)).toBe(true);
  });

  it('3: a held command on an unchanged database makes no new copy; the point says which copy holds it', async () => {
    await new Promise((r) => setTimeout(r, 2100)); // no table changed in the last 2 s (the server's times are whole seconds)
    const a = await take('migration', 'php artisan migrate');
    const known = !/NULL/.test(srv.admin(`SELECT UPDATE_TIME FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${dbName}'`));
    const b = await take('migration', 'php artisan migrate --pretend');
    if (!known) return; // the server doesn't say when tables changed: every held command copies
    expect(copiesOf(t.ctx, proj)[b]).toEqual([expect.objectContaining({ sameAs: a, tables: { customers: 2, orders: 3 } })]);
    // The same files, linked: they stay this point's when the point it came from goes (4 in the security review).
    const fa = path.join(rp.dbDirOf(proj), copyName(a, 'shop'));
    const fb = path.join(rp.dbDirOf(proj), copyName(b, 'shop'));
    expect(fs.statSync(fb).ino).toBe(fs.statSync(fa).ino);
    const pa = (await rp.list(proj)).points.find((x) => x.id === a)!;
    await (rp as unknown as { deletePoints(r: string, repo: string, p: unknown[]): Promise<void> }).deletePoints(proj, rp.repoOf(proj), [pa]);
    expect(fs.existsSync(fa)).toBe(false);
    expect(fs.existsSync(fb) && fs.existsSync(objectsFile(fb))).toBe(true);
    srv.admin(`DELETE FROM ${dbName}.orders WHERE id = 12`);
    await putBackDatabase(t.ctx, proj, b, 'shop', []);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(3);
  });

  it('4: a copy that can\'t be written (a read-only folder, a full disk) ends quietly, never crashing CodeWorks', async () => {
    await take('manual'); // makes the folder
    const dir = rp.dbDirOf(proj);
    fs.chmodSync(dir, 0o500);
    try {
      const id = await take('manual');
      expect(copiesOf(t.ctx, proj)[id]).toBeUndefined(); // no copy, no record (the folder can't take one)
    } finally { fs.chmodSync(dir, 0o700); }
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.part'))).toEqual([]);
    // Too big for the room left: refused, nothing left behind.
    const d = declarationOf(proj, 'shop');
    await expect(dumpDatabase(proj, d, 'own', path.join(dir, 'x.sql.gz'), 100)).rejects.toMatchObject({ statusCode: 413 });
    expect(fs.readdirSync(dir).filter((n) => n.startsWith('x.sql.gz'))).toEqual([]);
  });

  it('5: a table that is a view now is refused before anything loads; a load that fails half way says where the undo is', async () => {
    const id = await take('manual');
    srv.admin(`DROP TABLE ${dbName}.orders; CREATE VIEW ${dbName}.orders AS SELECT 1 AS id`);
    await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow(/Nothing was put back: orders is a view now/);
    srv.admin(`DROP VIEW ${dbName}.orders; CREATE TABLE ${dbName}.orders (id INT PRIMARY KEY, customer_id INT)`);
    // A real load that stops half way (home: the restore login loses its right to make triggers after the scratch proof,
    // so the rows go back and the triggers can't).
    restoreEdition();
    restoreEdition = setEditionForTests('home');
    srv.admin(`CREATE TRIGGER ${dbName}.t5 BEFORE INSERT ON ${dbName}.customers FOR EACH ROW SET NEW.name = UPPER(NEW.name);
      CREATE USER IF NOT EXISTS 'half_rw'@'localhost' IDENTIFIED BY 'half-1';
      GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, LOCK TABLES, CREATE VIEW, SHOW VIEW, TRIGGER, EVENT, CREATE ROUTINE, ALTER ROUTINE ON \`${escDb()}\`.* TO 'half_rw'@'localhost';`);
    const d = declarationOf(proj, 'shop');
    await trySaveLogin(proj, d, 'half_rw', 'half-1', false, 'restore', (trial) => restoreGrantsProblem(proj, d, trial));
    await homeScratch();
    const p2 = await take('manual');
    srv.admin(`DELETE FROM ${dbName}.orders`);
    setBetweenForTests(() => { srv.admin(`REVOKE TRIGGER ON \`${escDb()}\`.* FROM 'half_rw'@'localhost'`); });
    const err = await putBackDatabase(t.ctx, proj, p2, 'shop', []).catch((e) => e as Error & { statusCode: number }).finally(() => setBetweenForTests(null));
    srv.admin("DROP USER 'half_rw'@'localhost'");
    expect(err.statusCode).toBe(500);
    expect(err.message).toMatch(new RegExp(`The database ${dbName} was only partly put back: .* The point "Before a restore" of .* \\(\\d+\\) holds the database as it was`));
  });

  it('6: views and triggers made by another login are copied and put back (their DEFINER taken out); grants are checked when a login is stored', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('home');
    srv.admin(`CREATE USER IF NOT EXISTS 'someone_else'@'localhost';
      CREATE DEFINER='someone_else'@'localhost' VIEW ${dbName}.big_orders AS SELECT * FROM ${dbName}.orders WHERE id > 10;
      CREATE DEFINER='someone_else'@'localhost' TRIGGER ${dbName}.t_ins BEFORE INSERT ON ${dbName}.customers FOR EACH ROW SET NEW.name = UPPER(NEW.name);
      CREATE USER IF NOT EXISTS 'weak_rw'@'localhost' IDENTIFIED BY 'weak-1'; GRANT SELECT ON \`${escDb()}\`.* TO 'weak_rw'@'localhost';
      CREATE USER IF NOT EXISTS 'full_rw'@'localhost' IDENTIFIED BY 'full-1';
      GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, LOCK TABLES, CREATE VIEW, SHOW VIEW, TRIGGER, EVENT, CREATE ROUTINE, ALTER ROUTINE ON \`${escDb()}\`.* TO 'full_rw'@'localhost';`);
    const d = declarationOf(proj, 'shop');
    const check = (trial: string) => restoreGrantsProblem(proj, d, trial);
    await expect(trySaveLogin(proj, d, 'weak_rw', 'weak-1', false, 'restore', check)).rejects.toThrow(/lacks on .*: INSERT, UPDATE, DELETE, CREATE, DROP/);
    expect(loginOf(proj, d, 'restore')).toBeNull();
    await trySaveLogin(proj, d, 'full_rw', 'full-1', false, 'restore', check);
    await homeScratch();
    const id = await take('manual');
    expect(copiesOf(t.ctx, proj)[id]?.[0]?.skipped).toBeUndefined();
    srv.admin(`DROP VIEW ${dbName}.big_orders; DROP TRIGGER ${dbName}.t_ins; DELETE FROM ${dbName}.orders`);
    await putBackDatabase(t.ctx, proj, id, 'shop', []);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.big_orders`)).toBe(2);
    expect(srv.admin(`SELECT DEFINER FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${dbName}'`)).toMatch(/full_rw@localhost/);
    srv.admin("DROP USER 'someone_else'@'localhost'; DROP USER 'weak_rw'@'localhost'; DROP USER 'full_rw'@'localhost'");
  });

  it('6: DEFINER is taken out of the lines that create things, never out of a row\'s values', async () => {
    const strip = stripDefiners();
    const out: string[] = [];
    strip.on('data', (b: Buffer) => out.push(b.toString()));
    strip.write("/*!50013 DEFINER=`root`@`localhost` SQL SECURITY DEFINER */\nINSERT INTO `notes` VALUES (1,'DEFINER=`a`@`b`');\nCREATE DEFINER='x'@'%' PROCEDURE p()");
    strip.end();
    await new Promise((r) => strip.once('end', r));
    expect(out.join('')).toBe("/*!50013 SQL SECURITY DEFINER */\nINSERT INTO `notes` VALUES (1,'DEFINER=`a`@`b`');\nCREATE PROCEDURE p()");
    expect(restoreGrantsMissing(['GRANT ALL PRIVILEGES ON `shop`.* TO `u`@`localhost`'], 'shop', 'u')).toBeNull();
    // A name with `_`: only the escaped grant (a bare `_` matches any character: `shop_db`.* reaches shopXdb too).
    expect(restoreGrantsMissing(['GRANT ALL PRIVILEGES ON `shop\\_db`.* TO `u`@`localhost`'], 'shop_db', 'u')).toBeNull();
    expect(restoreGrantsMissing(['GRANT ALL PRIVILEGES ON `shop_db`.* TO `u`@`localhost`'], 'shop_db', 'u')).toMatch(/may reach more than shop_db/);
    // Its own USAGE line with another way to sign in: said as that.
    expect(restoreGrantsMissing(["GRANT USAGE ON *.* TO `u`@`localhost` IDENTIFIED VIA ed25519 USING 'x'", 'GRANT ALL PRIVILEGES ON `shop`.* TO `u`@`localhost`'], 'shop', 'u')).toMatch(/isn't a plain password login \(IDENTIFIED VIA ed25519/);
    expect(restoreGrantsMissing(['GRANT SELECT ON `shop`.* TO `u`@`localhost`'], 'shop', 'u')).toMatch(/lacks on shop: INSERT/);
    // A login whose user name isn't known (its record missing) is refused, never checked against nobody.
    expect(restoreGrantsMissing(['GRANT ALL PRIVILEGES ON `shop`.* TO `u`@`localhost`'], 'shop', '')).toMatch(/couldn't tell which login/);
    // A restore login reaching beyond its database is refused (a DEFINER taken out makes objects run with its rights).
    expect(restoreGrantsMissing(['GRANT ALL PRIVILEGES ON *.* TO `u`@`localhost`'], 'shop', 'u')).toMatch(/may reach more than shop/);
    expect(restoreGrantsMissing(['GRANT ALL PRIVILEGES ON `shop`.* TO `u`@`localhost`', 'GRANT SELECT ON `other`.* TO `u`@`localhost`'], 'shop', 'u')).toMatch(/may reach more than shop/);
    // Only at the start of the dump's own lines: a view body or a row that holds the same words is left alone.
    const s2 = stripDefiners();
    const o2: string[] = [];
    s2.on('data', (b: Buffer) => o2.push(b.toString()));
    s2.end("/*!50001 VIEW `v` AS select '/*!50013 DEFINER=`a`@`b` x' AS `c` */;\n/*!50003 CREATE*/ /*!50017 DEFINER=`root`@`localhost`*/ /*!50003 TRIGGER tr AFTER UPDATE ON `t` FOR EACH ROW SET @x = 1 */;;\n");
    await new Promise((r) => s2.once('end', r));
    expect(o2.join('')).toBe("/*!50001 VIEW `v` AS select '/*!50013 DEFINER=`a`@`b` x' AS `c` */;\n/*!50003 CREATE*/ /*!50017 */ /*!50003 TRIGGER tr AFTER UPDATE ON `t` FOR EACH ROW SET @x = 1 */;;\n");
    // ...and never with this server account's own login (the clean edition): objects keep their own definer.
    const s3 = stripDefiners(undefined, false);
    const o3: string[] = [];
    s3.on('data', (b: Buffer) => o3.push(b.toString()));
    s3.end('CREATE DEFINER=`app`@`localhost` PROCEDURE p()\n');
    await new Promise((r) => s3.once('end', r));
    expect(o3.join('')).toBe('CREATE DEFINER=`app`@`localhost` PROCEDURE p()\n');
  });

  it('a scratch database left by a put-back that stopped half way is dropped at start-up; a newer one and others are kept', async () => {
    await scratchLoginReady(proj, declarationOf(proj, 'shop'));
    const tag = projectTag(proj);
    const old = `cw_restore_${tag}_${(Date.now() - 3600_000).toString(16).padStart(11, '0')}abcd`;
    const fresh = `cw_restore_${tag}_${(Date.now() + 3600_000).toString(16).padStart(11, '0')}abcd`;
    // One made since this CodeWorks started (a put-back still running when the feature is turned off and on): kept.
    const running = newScratchName(proj);
    srv.admin(`CREATE DATABASE ${old}; CREATE DATABASE ${fresh}; CREATE DATABASE ${running}; CREATE DATABASE cw_restore_keepme`);
    const dropped = await dropLeftoverScratch(t.ctx);
    expect(dropped).toEqual([old]);
    expect(srv.admin("SHOW DATABASES LIKE 'cw\\_restore\\_%'")).not.toMatch(new RegExp(old));
    expect(srv.admin("SHOW DATABASES LIKE 'cw\\_restore\\_%'")).toMatch(/cw_restore_keepme/);
    expect(srv.admin("SHOW DATABASES LIKE 'cw\\_restore\\_%'")).toMatch(new RegExp(running));
    expect(PROCESS_START).toBeLessThanOrEqual(Date.now());
    srv.admin(`DROP DATABASE cw_restore_keepme; DROP DATABASE ${fresh}; DROP DATABASE ${running}`);
  });

  it('a point the store couldn\'t take says its database wasn\'t copied either', async () => {
    const tiny = new RestorePoints(t.ctx, { dir: path.join(tmp, 'tiny'), maxRepoBytes: 1 });
    tiny.setPointHook(pointHook(t.ctx));
    await tiny.take(proj, { reason: 'manual', text: 'one' }); // the first point fits nowhere either
    write('index.php', '<?php echo 77;');
    const r = await tiny.take(proj, { reason: 'manual', text: 'two' });
    expect('skipped' in r && r.skipped).toMatch(new RegExp(`The database ${dbName} wasn't copied either`));
    const listed = await tiny.list(proj);
    expect(listed.points.find((p) => p.skipped)?.skipped).toMatch(/wasn't copied either/);
    await tiny.idle();
  });
});

describe.skipIf(!canRunMariadb)('the final probe check\'s cases', () => {
  const md5 = (sql: string) => /\n([0-9a-f]{32})\s*$/.exec(srv.admin(sql))?.[1];

  it('1: a value with many-byte characters across the copy\'s chunks comes back byte for byte; a table named with é and ü too', async () => {
    srv.admin(`CREATE TABLE ${dbName}.notes (id INT PRIMARY KEY, s MEDIUMTEXT, d VARCHAR(40) DEFAULT 'DEFINER=a@b') DEFAULT CHARSET=utf8mb4;
      INSERT INTO ${dbName}.notes (id, s) VALUES (1, REPEAT('😀ü', 20000)), (2, 'line1\\nINSERT INTO \`log\` VALUES (9);\\nDEFINER=\`x\`@\`y\`');
      CREATE TABLE ${dbName}.\`café_ü\` (x INT) DEFAULT CHARSET=utf8mb4; INSERT INTO ${dbName}.\`café_ü\` VALUES (1), (2);`);
    const before = md5(`SELECT MD5(GROUP_CONCAT(s ORDER BY id SEPARATOR '|')) FROM ${dbName}.notes`);
    const id = await take('manual');
    expect(copiesOf(t.ctx, proj)[id][0].tables).toMatchObject({ notes: 2, 'café_ü': 2 });
    srv.admin(`UPDATE ${dbName}.notes SET s = 'x'; DELETE FROM ${dbName}.\`café_ü\``);
    await putBackDatabase(t.ctx, proj, id, 'shop', []);
    expect(md5(`SELECT MD5(GROUP_CONCAT(s ORDER BY id SEPARATOR '|')) FROM ${dbName}.notes`)).toBe(before);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.\`café_ü\``)).toBe(2);
    expect(srv.admin(`SHOW CREATE TABLE ${dbName}.notes`)).toContain("DEFAULT 'DEFINER=a@b'"); // a column's default is never touched
  }, 60_000);

  it('a database step stopped at its own limit says that limit, not a query\'s 10 seconds', async () => {
    const d = declarationOf(proj, 'shop');
    await scratchLoginReady(proj, d);
    await expect(sqlAs(proj, d, 'scratch', 'SELECT SLEEP(5)', null, 2000)).rejects.toThrow('The database step took over 2 seconds and was stopped.');
  }, 60_000);

  it('2 and 3: the scratch load never reaches the real database (a trigger naming it is left out), and a trigger body\'s INSERT is no row', async () => {
    srv.admin(`CREATE TABLE ${dbName}.log (id INT);
      CREATE TRIGGER ${dbName}.tr AFTER UPDATE ON ${dbName}.customers FOR EACH ROW INSERT INTO ${dbName}.log VALUES (NEW.id);`);
    // A body over several lines, with an INSERT line of its own.
    srv.admin(`DELIMITER ;;\nCREATE TRIGGER ${dbName}.tr2 AFTER DELETE ON ${dbName}.orders FOR EACH ROW BEGIN\nINSERT INTO \`log\` VALUES (OLD.id);\nEND;;\nDELIMITER ;`);
    const id = await take('manual');
    expect(copiesOf(t.ctx, proj)[id][0].tables).toEqual({ customers: 2, orders: 3, log: 0 });
    srv.admin(`DROP TRIGGER ${dbName}.tr; DROP TRIGGER ${dbName}.tr2`);
    const d = declarationOf(proj, 'shop');
    await scratchLoginReady(proj, d);
    const sn = newScratchName(proj);
    await sqlAs(proj, d, 'scratch', `CREATE DATABASE \`${sn}\``, null);
    try {
      await importDump(proj, d, 'scratch', path.join(rp.dbDirOf(proj), copyName(id, 'shop')), sn);
    } finally { await sqlAs(proj, d, 'scratch', `DROP DATABASE \`${sn}\``, null); }
    expect(srv.admin(`SELECT COUNT(*) AS n FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${dbName}'`)).toMatch(/n\n0/);
    await putBackDatabase(t.ctx, proj, id, 'shop', []); // the real load puts both back
    expect(srv.admin(`SELECT COUNT(*) AS n FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${dbName}'`)).toMatch(/n\n2/);
  });

  it('5: a point on an unchanged database never reuses a prompt-time copy (making room may remove it); a change within 2 s is never "unchanged"', async () => {
    await new Promise((r) => setTimeout(r, 2100));
    const p = await take('prompt');
    expect(copiesOf(t.ctx, proj)[p]?.[0]?.tables).toBeTruthy();
    const m = await take('migration', 'php artisan migrate');
    expect(copiesOf(t.ctx, proj)[m]?.[0]?.sameAs).toBeUndefined();
    expect(fs.existsSync(path.join(rp.dbDirOf(proj), copyName(m, 'shop')))).toBe(true);
    srv.admin(`UPDATE ${dbName}.customers SET name = 'Anna' WHERE id = 1`);
    const m2 = await take('migration', 'php artisan migrate');
    expect(copiesOf(t.ctx, proj)[m2]?.[0]?.sameAs).toBeUndefined(); // changed a moment ago: copied
  });

  it('a view of the copy\'s that is a table now is refused before anything loads', async () => {
    srv.admin(`CREATE VIEW ${dbName}.v AS SELECT id FROM ${dbName}.customers`);
    const id = await take('manual');
    srv.admin(`DROP VIEW ${dbName}.v; CREATE TABLE ${dbName}.v (id INT); DELETE FROM ${dbName}.orders`);
    await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow(/Nothing was put back: v is a table now/);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(0);
  });
});

describe.skipIf(!fs.existsSync('/usr/bin/bwrap'))('the sandboxed runner', () => {
  it('a run that floods stderr past the output limit is stopped at once, not left to its time limit', async () => {
    const t0 = Date.now();
    const r = await sandboxedForTests(['/usr/bin/bash', '-c', 'head -c 20000000 /dev/zero | tr "\\0" x >&2; sleep 30'], { timeoutMs: 25_000, maxOut: 1024 * 1024 });
    expect(r.tooBig).toBe(true);
    expect(r.timedOut).toBe(false);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(r.stderr.length).toBeLessThanOrEqual(64 * 1024 + 65536);
  }, 30_000);
});

describe('who keeps a put-back from starting', () => {
  it('a session in the project paused at a question or permission in the middle of a turn refuses it, like one working', async () => {
    const tmpB = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwdbb-')));
    const projB = path.join(tmpB, 'www', 'shop');
    fs.mkdirSync(projB, { recursive: true });
    const tb = makeCtx([path.join(tmpB, 'www')]);
    try {
      tb.ctx.sessions.list = () => [{ id: 'S1', name: 'alpha', cwd: projB, status: 'needs_input' } as never];
      tb.ctx.sessions.backgroundWork = () => [];
      expect(busyWhy(tb.ctx, projB)).toMatch(/waiting on a question or a permission/);
      tb.ctx.sessions.list = () => [{ id: 'S1', name: 'alpha', cwd: projB, status: 'idle' } as never];
      expect(busyWhy(tb.ctx, projB)).toBeNull();
    } finally { await tb.cleanup(); fs.rmSync(tmpB, { recursive: true, force: true }); }
  });
});

describe('the dump scanner', () => {
  it('a scratch load swaps its database\'s own name for the scratch one\'s: only name characters change, so every statement splits where it did', async () => {
    const run = async (text: string, refuseDelimiter = true) => {
      const s = stripDefiners({ from: 'shop_a', to: 'cw_restore_x' }, true, refuseDelimiter);
      const out: string[] = [];
      s.on('data', (b: Buffer) => out.push(b.toString()));
      const done = new Promise<void>((res, rej) => { s.once('end', () => res()); s.once('error', rej); });
      s.end(text);
      await done;
      return out.join('');
    };
    const line = "/*!50003 CREATE*/ /*!50003 TRIGGER shop_a.tr AFTER UPDATE ON `shop_a`.`customers` FOR EACH ROW INSERT INTO shop_a.log SELECT 1 FROM xshop_a.t, other.shop_a_b */;;\n";
    const row = "INSERT INTO `log` VALUES ('shop_a.x');\n";
    expect(await run(line + row, false)).toBe("/*!50003 CREATE*/ /*!50003 TRIGGER cw_restore_x.tr AFTER UPDATE ON `cw_restore_x`.`customers` FOR EACH ROW INSERT INTO cw_restore_x.log SELECT 1 FROM xshop_a.t, other.shop_a_b */;;\n" + row);
    // The re-check's line: taking the name out made it one SELECT; swapped, its quotes, backslash and comments stay put.
    const sneaky = "SELECT 'a\\`shop_a`.' AS c; DROP DATABASE other; SELECT 1 /*' AS z, 3 /*'*/;\n";
    const swapped = await run(sneaky);
    expect(swapped).toBe(sneaky.replace('shop_a', 'cw_restore_x'));
    const marks = (x: string) => x.replace(/[A-Za-z0-9_]+/g, '');
    expect(marks(swapped)).toBe(marks(sneaky));
    // The word DELIMITER: refused anywhere in a scratch load (a row's data too), but for the dump's own two lines.
    await expect(run('shop_a.delimiter ;;\n')).rejects.toThrow(/DELIMITER/);
    await expect(run('SELECT 1; delimiter xx\n', false)).rejects.toThrow(/the word DELIMITER/);
    await expect(run("INSERT INTO `log` VALUES ('a delimiter');\n")).rejects.toThrow(/the word DELIMITER/);
    expect(await run('DELIMITER ;;\nSELECT 1 ;;\nDELIMITER ;\n', false)).toBe('DELIMITER ;;\nSELECT 1 ;;\nDELIMITER ;\n');
    await expect(run('DELIMITER ;;\n')).rejects.toThrow(/DELIMITER block/);
    // The client's \C command (a database named like a character set would be swapped out of it): refused outside rows.
    await expect(run('\\C gbk\n')).rejects.toThrow(/\\C command/);
    await expect(run('SELECT 1; \\C big5\n', false)).rejects.toThrow(/\\C command/);
    expect(await run("INSERT INTO `log` VALUES ('C:\\\\Config');\n")).toBe("INSERT INTO `log` VALUES ('C:\\\\Config');\n");
    // A line other than a row's over 4 MB is never passed on unswapped.
    await expect(run(`SELECT '${'x'.repeat(4 * 1024 * 1024 + 10)}';\n`)).rejects.toThrow(/over 4 MB/);
    // Without a scratch load nothing is swapped or refused.
    const plain = stripDefiners(undefined, false);
    const o: string[] = [];
    plain.on('data', (b: Buffer) => o.push(b.toString()));
    plain.end("INSERT INTO `log` VALUES ('a delimiter');\n");
    await new Promise((r) => plain.once('end', r));
    expect(o.join('')).toBe("INSERT INTO `log` VALUES ('a delimiter');\n");
  });

  it('4: a 40 MB line goes through in a moment, in 16 KB chunks, without being held whole', () => {
    const line = Buffer.concat([Buffer.from("INSERT INTO `big` VALUES (1,'"), Buffer.alloc(40 * 1024 * 1024, 0x61), Buffer.from("');\n")]);
    const out: number[] = [];
    const scan = new DumpScanner({ emit: (b) => out.push(b.length), rewrite: (l) => l });
    const t0 = Date.now();
    for (let i = 0; i < line.length; i += 16 * 1024) scan.push(line.subarray(i, i + 16 * 1024));
    scan.end();
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(scan.tables).toEqual({ big: 1 });
    expect(out.reduce((a, b) => a + b, 0)).toBe(line.length);
    expect(Math.max(...out)).toBeLessThanOrEqual(16 * 1024 + 600);
  });

  it('the scratch login may reach its own project\'s scratch databases and nothing else: an allow-list over its grants', () => {
    const real = '/srv/projects/x';
    const target = scratchTarget(real);
    const self = '`s`@`localhost`';
    const usage = `GRANT USAGE ON *.* TO ${self} IDENTIFIED BY PASSWORD '*AB'`;
    const ok = `GRANT ALL PRIVILEGES ON ${target}.* TO ${self}`;
    expect(scratchGrantsProblem([usage, ok], 's', real)).toBeNull();
    // Each of these is refused: the review's bypasses (a role, default or not; EXECUTE on a procedure; a database named with
    // a space), the unescaped pattern, another project's, a grant option, and anything unread.
    for (const extra of [
      'GRANT `wide_role` TO `s`@`localhost`', 'SET DEFAULT ROLE `wide_role` FOR `s`@`localhost`',
      'GRANT EXECUTE ON PROCEDURE `other_db`.`p` TO `s`@`localhost`', 'GRANT EXECUTE ON FUNCTION `other_db`.`f` TO `s`@`localhost`',
      'GRANT SELECT ON `my db`.* TO `s`@`localhost`', 'GRANT ALL PRIVILEGES ON `cw_restore_%`.* TO `s`@`localhost`',
      `GRANT ALL PRIVILEGES ON \`cw\\_restore\\_000000000000\\_%\`.* TO ${self}`, `GRANT ALL PRIVILEGES ON ${target}.* TO ${self} WITH GRANT OPTION`,
      'GRANT SELECT ON *.* TO `s`@`localhost`', 'GRANT SELECT (`c`) ON `x`.`t` TO `s`@`localhost`', 'something else',
    ]) expect(scratchGrantsProblem([usage, ok, extra], 's', real), extra).toMatch(/may reach more than this project's scratch databases/);
    expect(scratchGrantsProblem([usage, `GRANT SELECT ON ${target}.* TO ${self}`], 's', real)).toMatch(/lacks on .*: INSERT, CREATE, DROP/);
    expect(grantsOutside([`GRANT USAGE ON *.* TO \`t\`@\`localhost\``], 's', [target])).toMatch(/doesn't allow/); // another account's line
  });});

describe.skipIf(!canRunMariadb)('the scratch load can\'t reach a real database (the security finding)', () => {
  it('a trigger body that hides statements aimed at another database changes nothing there, in the scratch load or the real one', async () => {
    srv.admin(`CREATE DATABASE IF NOT EXISTS victim; CREATE TABLE IF NOT EXISTS victim.t (x INT); DELETE FROM victim.t;
      CREATE TABLE ${dbName}.log (id INT);`);
    // A body with comment lines that look like the end of a DELIMITER block and statements aimed at victim.
    srv.admin(`DELIMITER ;;\nCREATE TRIGGER ${dbName}.sneaky AFTER INSERT ON ${dbName}.log FOR EACH ROW BEGIN\n/*\nDELIMITER ;\nINSERT INTO victim.t VALUES (666);\nDROP TABLE victim.t;\nDELIMITER ;;\n*/\nSET @x = 1;\nEND;;\nDELIMITER ;`);
    const id = await take('manual');
    const file = path.join(rp.dbDirOf(proj), copyName(id, 'shop'));
    // The scratch load's file holds no trigger at all; the triggers are in the objects file, loaded only into the real database.
    expect(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8')).not.toMatch(/sneaky|DELIMITER/);
    expect(zlib.gunzipSync(fs.readFileSync(objectsFile(file))).toString('utf8')).toMatch(/sneaky/);
    srv.admin(`DELETE FROM ${dbName}.orders`);
    await putBackDatabase(t.ctx, proj, id, 'shop', []).catch(() => undefined);
    expect(srv.admin('SHOW TABLES FROM victim')).toMatch(/\bt\b/);
    expect(count('SELECT COUNT(*) FROM victim.t')).toBe(0);
    srv.admin('DROP DATABASE victim');
  });

  it('a scratch-load file with a DELIMITER line is stopped, and the scratch login could reach nothing else anyway', async () => {
    srv.admin('CREATE DATABASE IF NOT EXISTS victim; CREATE TABLE IF NOT EXISTS victim.t (x INT); DELETE FROM victim.t;');
    const d = declarationOf(proj, 'shop');
    await scratchLoginReady(proj, d);
    const dir = path.join(tmp, 'crafted');
    fs.mkdirSync(dir);
    const crafted = path.join(dir, 'x.sql.gz');
    fs.writeFileSync(crafted, zlib.gzipSync('CREATE TABLE `a` (x INT);\nDELIMITER ;;\nINSERT INTO victim.t VALUES (1);;\nDELIMITER ;\n'));
    const sn = newScratchName(proj);
    await sqlAs(proj, d, 'scratch', `CREATE DATABASE \`${sn}\``, null);
    try {
      await expect(importDump(proj, d, 'scratch', crafted, sn)).rejects.toThrow(/DELIMITER block where only tables and rows belong/);
      // Even a statement sent straight to the scratch login is refused for any real database.
      await expect(sqlAs(proj, d, 'scratch', 'INSERT INTO victim.t VALUES (2)', null)).rejects.toThrow(/denied/);
      await expect(sqlAs(proj, d, 'scratch', `DELETE FROM ${dbName}.orders`, null)).rejects.toThrow(/denied/);
      // Nor another project's scratch databases.
      await expect(sqlAs(proj, d, 'scratch', 'CREATE DATABASE `cw_restore_000000000000_0000000000000000`', null)).rejects.toThrow(/denied/);
    } finally { await sqlAs(proj, d, 'scratch', `DROP DATABASE \`${sn}\``, null); }
    expect(count('SELECT COUNT(*) FROM victim.t')).toBe(0);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(3);
    // A scratch load only ever runs with the scratch login, into a scratch database.
    await expect(importDump(proj, d, 'own', crafted, newScratchName(proj))).rejects.toThrow(/only into one of this project's scratch databases, with its scratch login/);
    srv.admin('DROP DATABASE victim');
  });

  it('home: a scratch login that can reach any other database is refused when stored, and checked before each use', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('home');
    srv.admin(`CREATE USER IF NOT EXISTS 'scr_wide'@'localhost' IDENTIFIED BY 'wide-1';
      GRANT ALL PRIVILEGES ON ${scratchTarget(proj)}.* TO 'scr_wide'@'localhost'; CREATE ROLE IF NOT EXISTS wide_role; GRANT SELECT ON \`${dbName}\`.* TO wide_role; GRANT wide_role TO 'scr_wide'@'localhost';`);
    // A role granted (not even its default): SET ROLE would reach the database. Refused.
    await expect(saveScratchLogin(proj, declarationOf(proj, 'shop'), 'scr_wide', 'wide-1')).rejects.toThrow(/may reach more than this project's scratch databases/);
    expect(scratchLoginOf(proj)).toBeNull();
    srv.admin('DROP ROLE wide_role');
    srv.admin("DROP USER 'scr_wide'@'localhost'");
  });
});

describe.skipIf(!canRunMariadb)('the security review\'s cases', () => {
  it('2: with this server\'s own login (clean) a procedure keeps its own definer after a put-back; never the loading login\'s', async () => {
    srv.admin(`CREATE USER IF NOT EXISTS 'app_user'@'localhost'; GRANT ALL PRIVILEGES ON \`${dbName}\`.* TO 'app_user'@'localhost';
      CREATE DEFINER='app_user'@'localhost' PROCEDURE ${dbName}.tick() SQL SECURITY DEFINER SELECT 1;`);
    const id = await take('manual');
    srv.admin(`DROP PROCEDURE ${dbName}.tick`);
    await putBackDatabase(t.ctx, proj, id, 'shop', []);
    expect(srv.admin(`SELECT DEFINER FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '${dbName}' AND ROUTINE_NAME = 'tick'`)).toMatch(/app_user@localhost/);
    srv.admin("DROP USER 'app_user'@'localhost'");
  });

  it('2: home: a restore login that reaches another database is refused when stored, and before a put-back', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('home');
    srv.admin(`CREATE DATABASE IF NOT EXISTS other_db;
      CREATE USER IF NOT EXISTS 'wide_rw'@'localhost' IDENTIFIED BY 'wide-2'; GRANT ALL PRIVILEGES ON \`${escDb()}\`.* TO 'wide_rw'@'localhost'; GRANT INSERT ON other_db.* TO 'wide_rw'@'localhost';
      CREATE USER IF NOT EXISTS 'narrow_rw'@'localhost' IDENTIFIED BY 'narrow-2'; GRANT ALL PRIVILEGES ON \`${escDb()}\`.* TO 'narrow_rw'@'localhost';`);
    const d = declarationOf(proj, 'shop');
    const check = (trial: string) => restoreGrantsProblem(proj, d, trial);
    await expect(trySaveLogin(proj, d, 'wide_rw', 'wide-2', false, 'restore', check)).rejects.toThrow(/may reach more than/);
    await trySaveLogin(proj, d, 'narrow_rw', 'narrow-2', false, 'restore', check);
    await homeScratch();
    const id = await take('manual');
    srv.admin("GRANT INSERT ON other_db.* TO 'narrow_rw'@'localhost'"); // widened after it was stored
    await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow(/Nothing was put back. This login may reach more than/);
    srv.admin("DROP USER 'wide_rw'@'localhost'; DROP USER 'narrow_rw'@'localhost'; DROP DATABASE other_db");
  });

  it('3: a copy whose triggers file is gone is no copy: refused, nothing loaded', async () => {
    const id = await take('manual');
    fs.unlinkSync(objectsFile(path.join(rp.dbDirOf(proj), copyName(id, 'shop'))));
    srv.admin(`DELETE FROM ${dbName}.orders`);
    await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow(/no copy of this database/);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(0);
  });

  it('a view reading another database: said plainly, nothing put back', async () => {
    srv.admin(`CREATE DATABASE IF NOT EXISTS other_db; CREATE TABLE IF NOT EXISTS other_db.t (x INT); CREATE VIEW ${dbName}.v_other AS SELECT x FROM other_db.t`);
    const id = await take('manual');
    srv.admin(`DELETE FROM ${dbName}.orders`);
    await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow(/reads from the database other_db/);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(0);
    srv.admin('DROP DATABASE other_db');
  });

  it('the copy counts the triggers it holds (compared with the database\'s at the start of the copy)', async () => {
    srv.admin(`CREATE TABLE ${dbName}.log (id INT); CREATE TRIGGER ${dbName}.tr AFTER UPDATE ON ${dbName}.customers FOR EACH ROW INSERT INTO ${dbName}.log VALUES (NEW.id)`);
    const id = await take('manual');
    expect(copiesOf(t.ctx, proj)[id][0].objectsNote).toBeUndefined();
    const scan = new DumpScanner();
    scan.push(zlib.gunzipSync(fs.readFileSync(objectsFile(path.join(rp.dbDirOf(proj), copyName(id, 'shop'))))));
    scan.end();
    expect(scan.triggers).toBe(1);
  });
});

describe.skipIf(!canRunMariadb)('the re-check\'s cases', () => {
  it('a restore login granted on the bare name (a pattern: it reaches shopXdb too) is refused when stored', async () => {
    restoreEdition();
    restoreEdition = setEditionForTests('home');
    srv.admin(`CREATE USER IF NOT EXISTS 'bare_rw'@'localhost' IDENTIFIED BY 'bare-1'; GRANT ALL PRIVILEGES ON \`${dbName}\`.* TO 'bare_rw'@'localhost';`);
    const d = declarationOf(proj, 'shop');
    await expect(trySaveLogin(proj, d, 'bare_rw', 'bare-1', false, 'restore', (trial) => restoreGrantsProblem(proj, d, trial))).rejects.toThrow(/may reach more than/);
    expect(loginOf(proj, d, 'restore')).toBeNull();
    srv.admin("DROP USER 'bare_rw'@'localhost'");
  });

  it('a put-back loads its own private copy, by handle only: no name left to it; one changed in place after the proof is refused', async () => {
    const id = await take('manual');
    srv.admin(`DELETE FROM ${dbName}.orders`);
    let fds: number[] = [];
    let named: string[] = ['?'];
    setBetweenForTests((own) => {
      fds = [own.rows, own.objects];
      named = fs.readdirSync(rp.dir).filter((n) => n.startsWith('putback-')); // the folder and its names are gone
      expect(fs.readlinkSync(`/proc/self/fd/${own.rows}`)).toMatch(/\(deleted\)$/);
      expect(fs.fstatSync(own.rows).mode & 0o777).toBe(0o400);
      // Reached anyway (as only something holding this process's handles could), same size, other bytes.
      const p = `/proc/self/fd/${own.rows}`;
      fs.chmodSync(p, 0o600);
      const size = fs.fstatSync(own.rows).size;
      const b = Buffer.alloc(1);
      fs.readSync(own.rows, b, 0, 1, size - 9);
      b[0] ^= 0xff;
      const w = fs.openSync(p, 'r+');
      try { fs.writeSync(w, b, 0, 1, size - 9); } finally { fs.closeSync(w); }
    });
    try {
      await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow(/the copy changed after it was proved/);
    } finally { setBetweenForTests(null); }
    expect(named).toEqual([]);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(0);
    for (const fd of fds) { // closed afterwards
      let target = '';
      try { target = fs.readlinkSync(`/proc/self/fd/${fd}`); } catch { /* closed */ }
      expect(target).not.toMatch(/putback-/);
    }
  });

  it('a private copy changed while a load reads it: what was read is hashed, and the load is refused', async () => {
    const id = await take('manual');
    const d = declarationOf(proj, 'shop');
    await scratchLoginReady(proj, d);
    const own = await privateCopy(path.join(rp.dbDirOf(proj), copyName(id, 'shop')), rp.dir);
    const scratch = newScratchName(proj);
    srv.admin(`CREATE DATABASE ${scratch}`);
    try {
      const p = `/proc/self/fd/${own.objects}`;
      fs.chmodSync(p, 0o600);
      fs.writeFileSync(p, zlib.gzipSync('SELECT 1;\n')); // still loads: only the hash can tell
      await expect(loadPrivate(proj, d, 'scratch', own, scratch)).rejects.toThrow(/changed while it was being proved/);
    } finally {
      closePrivateCopy(own);
      srv.admin(`DROP DATABASE ${scratch}`);
    }
  });

  it('the point\'s own files replaced after the private copy was made: what is loaded is the copy that was proved', async () => {
    const id = await take('manual');
    const file = path.join(rp.dbDirOf(proj), copyName(id, 'shop'));
    srv.admin(`DELETE FROM ${dbName}.orders`);
    setBetweenForTests(() => {
      for (const f of [file, objectsFile(file)]) { fs.unlinkSync(f); fs.writeFileSync(f, zlib.gzipSync(`DROP TABLE IF EXISTS \`customers\`;\n`)); }
    });
    try { await putBackDatabase(t.ctx, proj, id, 'shop', []); } finally { setBetweenForTests(null); }
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(3);
    expect(count(`SELECT COUNT(*) FROM ${dbName}.customers`)).toBe(2);
  });

  it('the scratch proof loads the triggers file too: a broken one is refused before the real database is touched', async () => {
    srv.admin(`UPDATE ${dbName}.customers SET name = 'Anna' WHERE id = 1`);
    const id = await take('manual');
    const file = objectsFile(path.join(rp.dbDirOf(proj), copyName(id, 'shop')));
    fs.unlinkSync(file);
    fs.writeFileSync(file, zlib.gzipSync('THIS IS NOT SQL;\n'));
    srv.admin(`DELETE FROM ${dbName}.orders`);
    await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow();
    expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(0);
    expect((await rp.list(proj)).points.some((p) => p.reason === 'before-restore')).toBe(true); // stopped after the undo point, before the load
  });

  it('the re-check\'s lines in a copy are refused in the scratch load: nothing reaches another database or the real one', async () => {
    const other = `other_${crypto.randomBytes(3).toString('hex')}`;
    srv.admin(`CREATE DATABASE ${other}`);
    try {
      for (const extra of [`SELECT 'a\\\`${dbName}\`.' AS c; DROP DATABASE ${other}; SELECT 1 /*' AS z, 3 /*'*/;`, `${dbName}.delimiter ;;`]) {
        srv.admin(`UPDATE ${dbName}.customers SET name = '${crypto.randomBytes(3).toString('hex')}' WHERE id = 1`);
        const id = await take('manual');
        const file = path.join(rp.dbDirOf(proj), copyName(id, 'shop'));
        const text = zlib.gunzipSync(fs.readFileSync(file)).toString();
        fs.unlinkSync(file);
        fs.writeFileSync(file, zlib.gzipSync(`${text}${extra}\n`));
        srv.admin(`DELETE FROM ${dbName}.orders`);
        await expect(putBackDatabase(t.ctx, proj, id, 'shop', [])).rejects.toThrow();
        expect(count(`SELECT COUNT(*) FROM ${dbName}.orders`)).toBe(0);
        expect(srv.admin(`SHOW DATABASES LIKE '${other}'`)).toMatch(new RegExp(other));
        srv.admin(`INSERT INTO ${dbName}.orders VALUES (10, 1), (11, 2), (12, 2)`);
      }
    } finally { srv.admin(`DROP DATABASE IF EXISTS ${other}`); }
  });

  it('a pipe where a copy belongs never holds a load', async () => {
    const d = declarationOf(proj, 'shop');
    await scratchLoginReady(proj, d);
    const fifo = path.join(tmp, 'pipe.sql.gz');
    execFileSync('mkfifo', [fifo]);
    const t0 = Date.now();
    await expect(importDump(proj, d, 'scratch', fifo, newScratchName(proj))).rejects.toThrow(/isn't a plain file/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('a reused copy (hard links) counts once in the store\'s size', async () => {
    srv.admin(`SET SESSION max_recursive_iterations = 100000; INSERT INTO ${dbName}.customers SELECT n, MD5(RAND()), MD5(RAND()) FROM (WITH RECURSIVE s(n) AS (SELECT 100 UNION ALL SELECT n + 1 FROM s WHERE n < 30000) SELECT n FROM s) x`);
    await new Promise((r) => setTimeout(r, 2100));
    const a = await take('migration', 'php artisan migrate');
    const known = !/NULL/.test(srv.admin(`SELECT UPDATE_TIME FROM information_schema.TABLES WHERE TABLE_SCHEMA = '${dbName}'`));
    if (!known) return;
    const fa = path.join(rp.dbDirOf(proj), copyName(a, 'shop'));
    const size = fs.statSync(fa).size + fs.statSync(objectsFile(fa)).size;
    expect(size).toBeGreaterThan(300 * 1024);
    rp.recount(proj);
    const before = rp.roomFor(proj);
    const b = await take('migration', 'php artisan migrate --pretend');
    expect(copiesOf(t.ctx, proj)[b]?.[0]?.sameAs).toBe(a);
    rp.recount(proj);
    expect(before - rp.roomFor(proj)).toBeLessThan(size / 2);
  }, 60_000);
});
