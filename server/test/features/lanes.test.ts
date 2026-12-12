import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { PROXY_SECRET } from '../../src/config.js';
import { featureStores, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { ownCopies, type OwnCopies } from '../../src/features/own-copies/copies.js';
import {
  allLanes, DEFAULTS, dropLane, ENV_NAME, freePort, KEEP_MS, laneAt, markInterrupted, parseSettings, pruneKept, putLane, rewriteEnv,
  setLaneDirsForTests, setSsForTests, fillLaneDb, takeAway, parseEnvLine, unquote, clearLeftovers, type Lane,
} from '../../src/features/lanes/lanes.js';
import { laneLaunch } from '../../src/features/lanes/launch.js';
import { launchPieceProblems } from '../../src/features/rules.js';
import {
  laneDbName, laneGrantsProblem, laneLoginOf, laneNameRe, laneTarget, projectTag, saveLaneLogin, setDatabaseTestPaths, writeDeclarations,
  declarationOf, dumpDatabase, saveLogin, stripDefiners,
} from '../../src/services/databases.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { canRunMariadb, startMariadb, type TestServer } from './mariadbTestServer.js';

// Own site and database per copy: the port range and its picking (never a port something listens on, never
// CodeWorks' own), the .env rewrite (only database name keys, names shown, the project's files never written), the launch
// part (PORT and a note, only in a copy with a site), the routes' gates (person-only, marked 404 while off, a confirm that
// must match), the copy database on a throwaway MariaDB (clean: made with this account's login; home: a stored login whose
// rights are only on the copy databases), Take away keeping a last copy, and the prune.

const ENV = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const saved: Record<string, string | undefined> = {};
const gitEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), ...ENV });
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', env: gitEnv() });
const write = (p: string, text: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };

let t: TestCtx;
let app: FastifyInstance;
let restore: () => void;
let tmp: string;
let root: string;
let proj: string;
let oc: OwnCopies;
let srv: TestServer | null = null;
let busyPorts = '';
const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
const post = (url: string, payload: unknown, headers: Record<string, string> = auth()) => app.inject({ method: 'POST', url, headers, payload: payload as object });
const enc = encodeURIComponent;

function newProject(name: string): string {
  const p = path.join(root, name);
  fs.mkdirSync(p, { recursive: true });
  git(p, 'init', '-q');
  write(path.join(p, 'index.php'), '<?php echo 1;\n');
  write(path.join(p, '.gitignore'), '.env\n.env.*\n');
  git(p, 'add', '.');
  git(p, 'commit', '-qm', 'first');
  return p;
}
const waitFor = async (fn: () => boolean, ms = 60_000) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return fn(); };

beforeAll(async () => {
  for (const k of Object.keys(ENV)) { saved[k] = process.env[k]; process.env[k] = ENV[k as keyof typeof ENV]; }
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlanes-')));
  root = path.join(tmp, 'www');
  fs.mkdirSync(root);
  proj = newProject('shop');
  t = makeCtx([root]);
  oc = ownCopies(t.ctx, { root: path.join(tmp, 'copies') });
  setLaneDirsForTests({ keep: path.join(tmp, 'keep'), tmp: path.join(tmp, 'lanetmp') });
  setSsForTests(async () => busyPorts);
  restore = setEditionForTests('home');
  setViaApacheForTests(viaTestHeader);
  if (canRunMariadb) {
    srv = await startMariadb();
    setDatabaseTestPaths({ socket: srv.sock, store: path.join(tmp, 'logins') });
  }
  const f = await loadFeatures(t.ctx);
  expect(f.problems).toEqual([]);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
}, 90_000);
afterAll(async () => {
  setViaApacheForTests(null); setSsForTests(null); setLaneDirsForTests({ keep: null, tmp: null });
  setDatabaseTestPaths({ socket: null, store: null });
  await stopFeatures(); restore(); await app.close(); await srv?.stop(); await t.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
}, 60_000);

describe('the port range', () => {
  it('reads settings strictly and never takes CodeWorks\' own ports', () => {
    expect(parseSettings({})).toEqual(DEFAULTS);
    expect(() => parseSettings({ portFrom: 7650, portTo: 7700 })).toThrow(/7600 to 7699/);
    expect(() => parseSettings({ portFrom: 9000, portTo: 8000 })).toThrow(/below/);
    expect(() => parseSettings({ portFrom: 80 })).toThrow(/1024/);
    expect(() => parseSettings({ maxLanes: 'x' })).toThrow(/whole number/);
  });
  it('picks the first port no lane holds and nothing listens on', () => {
    const s = { ...DEFAULTS, portFrom: 7800, portTo: 7802 };
    expect(freePort(s, new Set(), new Set())).toBe(7800);
    expect(freePort(s, new Set([7800]), new Set([7801]))).toBe(7802);
    expect(freePort(s, new Set([7800, 7802]), new Set([7801]))).toBeNull();
    // A port Preview refuses (MariaDB's) is never handed out.
    expect(freePort({ ...DEFAULTS, portFrom: 3306, portTo: 3307 }, new Set(), new Set())).toBe(3307);
  });
});

describe('the .env family', () => {
  it('knows the family by name', () => {
    for (const n of ['.env', '.env.local', '.env.testing', 'app.env']) expect(ENV_NAME.test(n)).toBe(true);
    for (const n of ['env', '.envrc', 'config.php', '.env/x', 'a.env.bak']) expect(ENV_NAME.test(n)).toBe(false);
  });
  it('rewrites only the database name keys that name the live database, and the database part of a URL', () => {
    const text = 'APP_NAME=shop\nDB_DATABASE=shop\nDB_USERNAME=shop\nDB_PASSWORD="s3cret shop"\nexport MYSQL_DATABASE=\'shop\' # live\nDB_NAME=other\nDATABASE_URL=mysql://u:p@127.0.0.1:3306/shop?charset=utf8\nREDIS_URL=redis://h/shop\n';
    const r = rewriteEnv(text, 'shop', 'cw_lane_x');
    expect(r.keys.map((k) => k.key)).toEqual(['DB_DATABASE', 'MYSQL_DATABASE', 'DATABASE_URL']);
    expect(r.text).toContain('DB_DATABASE=cw_lane_x\n');
    expect(r.text).toContain("export MYSQL_DATABASE='cw_lane_x' # live\n");
    expect(r.text).toContain('DATABASE_URL=mysql://u:p@127.0.0.1:3306/cw_lane_x?charset=utf8\n');
    // Everything else, the login and other names included, is as it was.
    for (const l of ['APP_NAME=shop', 'DB_USERNAME=shop', 'DB_PASSWORD="s3cret shop"', 'DB_NAME=other', 'REDIS_URL=redis://h/shop']) expect(r.text).toContain(l);
    // The keys say only names and database names, never another value.
    expect(JSON.stringify(r.keys)).not.toContain('s3cret');
  });
  it('stays quick on a 1 MB text', () => {
    const big = 'DB_DATABASE=' + 'a'.repeat(1024 * 1024) + '\n' + 'X='.repeat(200_000) + '\n';
    const at = Date.now();
    rewriteEnv(big, 'shop', 'x');
    expect(Date.now() - at).toBeLessThan(1000);
  });
  it('reads a quote with thousands of spaces after it at once (no backtracking), and leaves values over 2 KB alone', () => {
    // 64 KB in 8 KB lines, each an open quote then spaces: the old pattern took about 115 ms a line.
    const line = 'DB_DATABASE="' + ' '.repeat(8180 - 13);
    const text = Array.from({ length: 8 }, () => line).join('\n');
    const at = Date.now();
    for (let i = 0; i < 10; i++) rewriteEnv(text, 'shop', 'x');
    expect(Date.now() - at).toBeLessThan(200);
    expect(parseEnvLine('DB_DATABASE=' + 'a'.repeat(3000))).toBeNull();
    expect(rewriteEnv('DB_DATABASE=' + 'shop' + ' '.repeat(3000), 'shop', 'x').keys).toEqual([]);
    expect(unquote('"shop" # live')).toEqual({ q: '"', inner: 'shop', rest: ' # live' });
    expect(unquote('shop # live')).toEqual({ q: '', inner: 'shop', rest: ' # live' });
    expect(unquote('"shop')).toEqual({ q: '', inner: '"shop', rest: '' });
  });
});

describe('the copy load\'s name swap', () => {
  const through = async (text: string, from: string, to: string) => {
    const t = stripDefiners({ from, to, qualified: true }, true, false);
    const out: Buffer[] = [];
    t.on('data', (b: Buffer) => out.push(b));
    const done = new Promise((r) => t.on('end', r));
    t.end(Buffer.from(text));
    await done;
    return Buffer.concat(out).toString('utf8');
  };
  it('swaps only the database where it qualifies a name, never a table or column named like it', async () => {
    const text = [
      'CREATE TABLE `shop` (`shop` int, `id` int);',
      '/*!50001 VIEW `v` AS select `shop`.`shop`.`shop` AS `shop` from `shop`.`shop` join shop.other */;',
      'UPDATE t SET x = 1 WHERE shop = 2;',
      '',
    ].join('\n');
    const out = await through(text, 'shop', 'cw_x');
    expect(out).toBe([
      'CREATE TABLE `shop` (`shop` int, `id` int);',
      '/*!50001 VIEW `v` AS select `cw_x`.`shop`.`shop` AS `shop` from `cw_x`.`shop` join cw_x.other */;',
      'UPDATE t SET x = 1 WHERE shop = 2;',
      '',
    ].join('\n'));
  });
});

describe('the launch part', () => {
  it('gives a session in a copy with a site PORT and a note, and nothing to any other session', async () => {
    const c = await oc.make(proj, { name: 'launch-a' });
    const input = { sessionId: 's1', cwd: c.path, project: c.path, kind: 'project' as const, account: '1' as const, resume: false, restart: false, coordinator: false, options: undefined, carried: undefined };
    expect(laneLaunch(input, t.ctx)).toBeNull();
    expect(laneLaunch({ ...input, cwd: proj }, t.ctx)).toBeNull();
    const lane: Lane = { copy: c.path, name: c.name, project: proj, port: 7855, at: Date.now(), database: { id: 'shop', source: 'shop', name: laneDbName(proj, c.name), structureOnly: false, state: 'ready', notes: [], at: 1 } };
    putLane(t.ctx.kv, lane);
    const piece = laneLaunch({ ...input, cwd: path.join(c.path, 'sub') }, t.ctx)!;
    expect(piece.env).toEqual({ PORT: '7855' });
    expect(piece.promptNote).toContain('127.0.0.1:7855');
    expect(piece.promptNote).toContain(laneDbName(proj, c.name));
    expect(launchPieceProblems(piece)).toEqual([]);
  });
});

describe('the routes', () => {
  it('give a copy a port, list it, and refuse what a session (not the person) asks', async () => {
    const c = await oc.make(proj, { name: 'route-b' });
    // A program on this box (not the person's browser through Apache) is refused.
    const asSession = await post('/api/lanes/make', { copy: c.path }, { cookie: t.cookie, 'x-csrf-token': t.csrf });
    expect(asSession.statusCode).toBe(403);
    busyPorts = 'LISTEN 0 511 127.0.0.1:7800 0.0.0.0:*\n';
    const made = await post('/api/lanes/make', { copy: c.path });
    expect(made.statusCode).toBe(200);
    expect(made.json().lane.port).not.toBe(7800);
    expect((await post('/api/lanes/make', { copy: c.path })).statusCode).toBe(409);
    const list = (await get(`/api/lanes?project=${enc(proj)}`)).json();
    expect(list.copies.find((x: { copy: string }) => x.copy === c.path).lane.port).toBe(made.json().lane.port);
    // Take away: the confirm must match what was shown.
    expect((await post('/api/lanes/take-away', { copy: c.path, confirm: 'nope' })).statusCode).toBe(409);
    expect((await post('/api/lanes/take-away', { copy: c.path, confirm: String(made.json().lane.port) })).statusCode).toBe(200);
    expect(laneAt(t.ctx.kv, c.path)).toBeUndefined();
  });

  it('lists the .env files by name, never their contents, and copies them into the copy without touching the project', async () => {
    writeDeclarations(proj, [{ id: 'shop', engine: 'mariadb', database: 'shop' }]);
    write(path.join(proj, '.env'), 'DB_DATABASE=shop\nDB_PASSWORD=hunter2-very-secret\n');
    write(path.join(proj, '.env.local'), 'APP_DEBUG=1\n');
    write(path.join(proj, '.env.example'), 'DB_DATABASE=shop\n');
    git(proj, 'add', '-f', '.env.example');
    git(proj, 'commit', '-qm', 'example');
    const before = fs.readFileSync(path.join(proj, '.env'), 'utf8');
    const c = await oc.make(proj, { name: 'env-c' });
    expect(fs.existsSync(path.join(c.path, '.env'))).toBe(false);
    const listed = await get(`/api/lanes/env?copy=${enc(c.path)}`);
    expect(listed.statusCode).toBe(200);
    expect(listed.body).not.toContain('hunter2');
    const files = listed.json().files as Array<{ file: string; tracked: boolean; namesDatabase: boolean }>;
    expect(files.map((f) => f.file)).toEqual(['.env', '.env.example', '.env.local']);
    expect(files.find((f) => f.file === '.env')).toMatchObject({ tracked: false, namesDatabase: true });
    expect(files.find((f) => f.file === '.env.example')!.tracked).toBe(true);
    // No copy database ready: the file naming the live database is never put in the copy; the others are.
    const first = await post('/api/lanes/env', { copy: c.path });
    expect(first.statusCode).toBe(200);
    const byFile = Object.fromEntries((first.json().env as Array<{ file: string; skipped?: string; copied: boolean }>).map((x) => [x.file, x]));
    expect(byFile['.env'].skipped).toMatch(/names the live database/);
    expect(byFile['.env.example'].skipped).toBe('tracked, not changed');
    expect(byFile['.env.local'].copied).toBe(true);
    expect(fs.existsSync(path.join(c.path, '.env'))).toBe(false);
    // A copy database ready but still being made counts as none.
    putLane(t.ctx.kv, { copy: c.path, name: c.name, project: proj, port: 7870, at: Date.now(), database: { id: 'shop', source: 'shop', name: laneDbName(proj, c.name), structureOnly: false, state: 'making', notes: [], at: 1 } });
    await post('/api/lanes/env', { copy: c.path });
    expect(fs.existsSync(path.join(c.path, '.env'))).toBe(false);
    putLane(t.ctx.kv, { copy: c.path, name: c.name, project: proj, port: 7870, at: Date.now(), database: { id: 'shop', source: 'shop', name: laneDbName(proj, c.name), structureOnly: false, state: 'ready', notes: [], at: 1 } });
    const r = await post('/api/lanes/env', { copy: c.path });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain('hunter2');
    expect(fs.readFileSync(path.join(c.path, '.env'), 'utf8')).toBe(`DB_DATABASE=${laneDbName(proj, c.name)}\nDB_PASSWORD=hunter2-very-secret\n`);
    expect(fs.readFileSync(path.join(proj, '.env'), 'utf8')).toBe(before);
    expect(fs.statSync(path.join(c.path, '.env')).mode & 0o077).toBe(0);
    // The tracked file is the copy's own, as it was committed.
    expect(fs.readFileSync(path.join(c.path, '.env.example'), 'utf8')).toBe('DB_DATABASE=shop\n');
    // A link in the copy's place is never written through.
    fs.unlinkSync(path.join(c.path, '.env.local'));
    fs.symlinkSync(path.join(proj, '.env.local'), path.join(c.path, '.env.local'));
    const linked = await post('/api/lanes/env', { copy: c.path });
    expect(fs.readFileSync(path.join(proj, '.env.local'), 'utf8')).toBe('APP_DEBUG=1\n');
    // The press still answers with each file and why, and the card keeps that record.
    expect(linked.statusCode).toBe(200);
    const linkedBy = Object.fromEntries((linked.json().env as Array<{ file: string; skipped?: string; copied: boolean }>).map((x) => [x.file, x]));
    expect(linkedBy['.env.local']).toMatchObject({ copied: false, skipped: 'a link or not a file in the copy, not changed' });
    expect(fs.lstatSync(path.join(c.path, '.env.local')).isSymbolicLink()).toBe(true);
    expect(laneAt(t.ctx.kv, c.path)!.env!.find((x) => x.file === '.env.local')!.skipped).toMatch(/a link or not a file/);
  });

  it('with no database declared, never copies a .env that names one', async () => {
    const bare = newProject('bare');
    write(path.join(bare, '.env'), 'DB_DATABASE=x\nAPP_KEY=1\n');
    write(path.join(bare, '.env.local'), 'APP_DEBUG=1\nDB_DATABASE=\n');
    write(path.join(bare, '.env.url'), 'DATABASE_URL=mysql://u:p@h/x\n');
    const c = await oc.make(bare, { name: 'bare-a' });
    const listed = (await get(`/api/lanes/env?copy=${enc(c.path)}`)).json().files as Array<{ file: string; namesDatabase: boolean }>;
    expect(listed.find((f) => f.file === '.env')!.namesDatabase).toBe(true);
    const r = (await post('/api/lanes/env', { copy: c.path })).json().env as Array<{ file: string; skipped?: string; copied: boolean }>;
    const by = Object.fromEntries(r.map((x) => [x.file, x]));
    expect(by['.env'].skipped).toMatch(/declares none/);
    expect(by['.env.url'].skipped).toMatch(/declares none/);
    expect(by['.env.local'].copied).toBe(true);
    expect(fs.existsSync(path.join(c.path, '.env'))).toBe(false);
    expect(fs.existsSync(path.join(c.path, '.env.url'))).toBe(false);
  });

  it('makes one site per copy when pressed twice at once, and never gives two copies one port', async () => {
    busyPorts = '';
    const a = await oc.make(proj, { name: 'race-a' });
    const b = await oc.make(proj, { name: 'race-b' });
    const [r1, r2, r3] = await Promise.all([post('/api/lanes/make', { copy: a.path }), post('/api/lanes/make', { copy: a.path }), post('/api/lanes/make', { copy: b.path })]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409]);
    expect(r3.statusCode).toBe(200);
    expect(laneAt(t.ctx.kv, a.path)!.port).not.toBe(laneAt(t.ctx.kv, b.path)!.port);
    for (const c of [a, b]) expect((await post('/api/lanes/take-away', { copy: c.path, confirm: String(laneAt(t.ctx.kv, c.path)!.port) })).statusCode).toBe(200);
  });

  it('lists a site whose copy is gone apart, and never drops it by itself', async () => {
    const ghost = path.join(tmp, 'copies', 'nowhere', 'gone-d');
    putLane(t.ctx.kv, { copy: ghost, name: 'gone-d', project: proj, port: 7880, at: Date.now() });
    const list = (await get(`/api/lanes?project=${enc(proj)}`)).json();
    expect(list.gone.map((l: { copy: string }) => l.copy)).toContain(ghost);
    expect(laneAt(t.ctx.kv, ghost)).toBeDefined();
    expect((await post('/api/lanes/take-away', { copy: ghost, confirm: '7880' })).statusCode).toBe(200);
  });

  it('copying .env files while the database is being made never puts the record back to "being made"', async () => {
    const p = newProject('envrace');
    write(path.join(p, '.env.local'), 'APP_DEBUG=1\n');
    const c = await oc.make(p, { name: 'race-env' });
    const db = { id: 'shop', source: 'shop', name: laneDbName(p, c.name), structureOnly: false, state: 'making' as const, notes: [], at: 1 };
    putLane(t.ctx.kv, { copy: c.path, name: c.name, project: p, port: 7871, at: Date.now(), database: db });
    // The background fill finishes just after the env route read the record (while it waits on git).
    const realGet = t.ctx.kv.get.bind(t.ctx.kv);
    let armed = true;
    const spy = vi.spyOn(t.ctx.kv, 'get').mockImplementation(((k: string, fb: unknown) => {
      const v = realGet(k, fb);
      if (armed && k === 'lanes' && v && typeof v === 'object' && c.path in (v as object)) {
        armed = false;
        const now = laneAt(t.ctx.kv, c.path)!;
        putLane(t.ctx.kv, { ...now, database: { ...db, state: 'ready' } });
      }
      return v;
    }) as typeof t.ctx.kv.get);
    try {
      expect((await post('/api/lanes/env', { copy: c.path })).statusCode).toBe(200);
    } finally { spy.mockRestore(); }
    expect(armed).toBe(false);
    const after = laneAt(t.ctx.kv, c.path)!;
    expect(after.database!.state).toBe('ready');
    expect(after.env?.map((e) => e.file)).toEqual(['.env.local']);
    dropLane(t.ctx.kv, c.path);
  });

  it('clears the half-made copies a restart left in the copy-in folder, and nothing else', () => {
    const dir = path.join(tmp, 'lanetmp');
    fs.mkdirSync(dir, { recursive: true });
    const base = `cw_lane_${'c'.repeat(12)}_left_a-18f00aa-0a0b0c0d`;
    const left = [`${base}.sql.gz`, `${base}.obj.sql.gz`, `${base}.sql.gz.0123456789ab.part`, `${base}.obj.sql.gz.ba9876543210.part`];
    for (const f of left) write(path.join(dir, f), 'rows');
    write(path.join(dir, 'other.txt'), 'x');
    expect(clearLeftovers()).toBe(left.length);
    expect(fs.readdirSync(dir)).toEqual(['other.txt']);
    fs.unlinkSync(path.join(dir, 'other.txt'));
  });

  it('lists and takes away a site whose project folder is gone or no longer a project', async () => {
    const moved = path.join(root, 'moved-away');
    const outside = path.join(tmp, 'not-a-project');
    fs.mkdirSync(outside, { recursive: true });
    const a = path.join(tmp, 'copies', 'nowhere', 'lost-a');
    const b = path.join(tmp, 'copies', 'nowhere', 'lost-b');
    putLane(t.ctx.kv, { copy: a, name: 'lost-a', project: moved, port: 7884, at: Date.now() });
    putLane(t.ctx.kv, { copy: b, name: 'lost-b', project: outside, port: 7885, at: Date.now() });
    const list = (await get(`/api/lanes?project=${enc(proj)}`)).json();
    const gone = list.gone.filter((l: { copy: string }) => l.copy === a || l.copy === b);
    expect(gone.map((l: { copy: string }) => l.copy).sort()).toEqual([a, b].sort());
    expect(gone.every((l: { projectGone?: boolean }) => l.projectGone === true)).toBe(true);
    expect((await post('/api/lanes/take-away', { copy: a, confirm: '7884' })).statusCode).toBe(200);
    expect((await post('/api/lanes/take-away', { copy: b, confirm: '7885' })).statusCode).toBe(200);
    expect(laneAt(t.ctx.kv, a)).toBeUndefined();
    expect(laneAt(t.ctx.kv, b)).toBeUndefined();
  });

  it('Take away of a site with no copy record is refused while a session runs in its folder', async () => {
    const copy = path.join(tmp, 'copies', 'nowhere', 'left-over');
    fs.mkdirSync(path.join(copy, 'sub'), { recursive: true });
    putLane(t.ctx.kv, { copy, name: 'left-over', project: proj, port: 7888, at: Date.now() });
    const sid = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'left-over', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: path.join(copy, 'sub') } });
    t.ctx.sessions.get(sid)!.status = 'idle';
    try {
      const r = await post('/api/lanes/take-away', { copy, confirm: '7888' });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/A session is still running in this copy/);
      expect(laneAt(t.ctx.kv, copy)).toBeDefined();
      t.ctx.sessions.get(sid)!.status = 'done';
      expect((await post('/api/lanes/take-away', { copy, confirm: '7888' })).statusCode).toBe(200);
    } finally { dropLane(t.ctx.kv, copy); }
  });

  it('Delete project never forgets a copy database it could not drop', async () => {
    const store = featureStores().find((x) => x.feature === 'lanes' && x.store.perProject)!.store;
    const other = newProject('erase-me');
    const plain = path.join(tmp, 'copies', 'nowhere', 'erase-plain');
    const withDb = path.join(tmp, 'copies', 'nowhere', 'erase-db');
    const name = laneDbName(other, 'erase-db');
    putLane(t.ctx.kv, { copy: plain, name: 'erase-plain', project: other, port: 7886, at: Date.now() });
    putLane(t.ctx.kv, { copy: withDb, name: 'erase-db', project: other, port: 7887, at: Date.now(), database: { id: 'shop', source: 'shop', name, structureOnly: false, state: 'ready', notes: [], at: Date.now() } });
    // No copy-database login is stored for it, so the database can't be dropped: the store says so and keeps its record.
    await expect(Promise.resolve(store.eraseProject(t.ctx, other))).rejects.toThrow(name);
    expect(laneAt(t.ctx.kv, plain)).toBeUndefined();
    expect(laneAt(t.ctx.kv, withDb)).toBeDefined();
    dropLane(t.ctx.kv, withDb);
  });

  it('marks a database copy that was being made when CodeWorks stopped as failed', () => {
    putLane(t.ctx.kv, { copy: '/x/y/z', name: 'z', project: proj, port: 7881, at: 1, database: { id: 'shop', source: 'shop', name: laneDbName(proj, 'z'), structureOnly: false, state: 'making', notes: [], at: 1 } });
    markInterrupted(t.ctx.kv);
    expect(laneAt(t.ctx.kv, '/x/y/z')!.database!.state).toBe('failed');
  });

  it('answers the marked 404 while off', async () => {
    expect((await setFeature(app, t, 'lanes', false)).statusCode).toBe(200);
    try {
      const r = await get(`/api/lanes?project=${enc(proj)}`);
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-codeworks-feature-off']).toBe('lanes');
    } finally { expect((await setFeature(app, t, 'lanes', true)).statusCode).toBe(200); }
  });
});

describe('copy database names and logins', () => {
  it('names a copy database by the project and the copy, and only those match its pattern', () => {
    const n = laneDbName(proj, 'copy-1');
    expect(n).toBe(`cw_lane_${projectTag(proj)}_copy_1`);
    expect(laneNameRe(proj).test(n)).toBe(true);
    expect(laneNameRe(proj).test('shop')).toBe(false);
    expect(laneNameRe(proj).test(`cw_lane_${projectTag('/other')}_copy_1`)).toBe(false);
    expect(() => laneDbName(proj, 'Bad_Name')).toThrow();
  });
  it('refuses a login that reaches more than the copy databases', () => {
    const self = '`u`@`localhost`';
    const target = laneTarget(proj);
    expect(laneGrantsProblem([`GRANT USAGE ON *.* TO ${self}`, `GRANT ALL PRIVILEGES ON ${target}.* TO ${self}`], 'u', proj)).toBeNull();
    expect(laneGrantsProblem([`GRANT ALL PRIVILEGES ON ${target}.* TO ${self}`, `GRANT SELECT ON \`shop\`.* TO ${self}`], 'u', proj)).toMatch(/more than/);
    expect(laneGrantsProblem([`GRANT SELECT ON ${target}.* TO ${self}`], 'u', proj)).toMatch(/lacks/);
  });
  it('prunes past a size cap oldest first, and never follows a link in place of the keep folder', () => {
    const dir = path.join(tmp, 'keep', 'c'.repeat(16));
    fs.mkdirSync(dir, { recursive: true });
    const name = (ms: number) => `cw_lane_${'d'.repeat(12)}_y-${String(ms)}.sql.gz`;
    const now = Date.now();
    write(path.join(dir, name(now - 3000)), 'x'.repeat(100)); write(path.join(dir, name(now - 2000)), 'x'.repeat(100)); write(path.join(dir, name(now - 1000)), 'x'.repeat(100));
    // The oldest copy's .obj file goes with its rows file.
    write(path.join(dir, name(now - 3000).replace(/\.sql\.gz$/, '.obj.sql.gz')), 'x'.repeat(10));
    expect(pruneKept(now, 250)).toBe(2);
    expect(fs.existsSync(path.join(dir, name(now - 3000)))).toBe(false);
    expect(fs.existsSync(path.join(dir, name(now - 3000).replace(/\.sql\.gz$/, '.obj.sql.gz')))).toBe(false);
    expect(fs.existsSync(path.join(dir, name(now - 2000)))).toBe(true);
    expect(fs.existsSync(path.join(dir, name(now - 1000)))).toBe(true);
    // The keep folder replaced by a link: nothing behind it is touched.
    const elsewhere = path.join(tmp, 'elsewhere', 'e'.repeat(16));
    fs.mkdirSync(elsewhere, { recursive: true });
    write(path.join(elsewhere, name(now - KEEP_MS - 5000)), 'x');
    const link = path.join(tmp, 'keeplink');
    fs.symlinkSync(path.join(tmp, 'elsewhere'), link);
    setLaneDirsForTests({ keep: link });
    try { expect(pruneKept(now)).toBe(0); } finally { setLaneDirsForTests({ keep: path.join(tmp, 'keep') }); }
    expect(fs.existsSync(path.join(elsewhere, name(now - KEEP_MS - 5000)))).toBe(true);
  });

  it('prunes last copies after 48 hours only', () => {
    const dir = path.join(tmp, 'keep', 'a'.repeat(16));
    fs.mkdirSync(dir, { recursive: true });
    const old = `cw_lane_${'b'.repeat(12)}_x-${String(Date.now() - KEEP_MS - 1000)}.sql.gz`;
    const fresh = `cw_lane_${'b'.repeat(12)}_x-${String(Date.now())}.sql.gz`;
    write(path.join(dir, old), 'x'); write(path.join(dir, fresh), 'x'); write(path.join(dir, 'other.txt'), 'x');
    expect(pruneKept(Date.now())).toBe(1);
    expect(fs.readdirSync(dir).sort()).toEqual([fresh, 'other.txt'].sort());
  });
});

describe.skipIf(!canRunMariadb)('a copy database on a throwaway MariaDB', () => {
  const dbName = `shop_${crypto.randomBytes(3).toString('hex')}`;
  const count = (sql: string) => Number(/\n(\d+)\s*$/.exec(srv!.admin(sql))?.[1] ?? NaN);
  beforeAll(() => {
    srv!.admin(`CREATE DATABASE ${dbName};
      CREATE TABLE ${dbName}.customers (id INT PRIMARY KEY, name VARCHAR(40)) ENGINE=InnoDB;
      INSERT INTO ${dbName}.customers VALUES (1, 'Ana'), (2, 'Ben');
      CREATE VIEW ${dbName}.names AS SELECT name FROM ${dbName}.customers;
      CREATE TABLE \`${dbName}\`.\`${dbName}\` (\`${dbName}\` INT) ENGINE=InnoDB;
      INSERT INTO \`${dbName}\`.\`${dbName}\` VALUES (7);
      CREATE VIEW \`${dbName}\`.v2 AS SELECT \`${dbName}\` FROM \`${dbName}\`.\`${dbName}\`;
      CREATE TRIGGER \`${dbName}\`.trg BEFORE INSERT ON \`${dbName}\`.customers FOR EACH ROW SET NEW.name = UPPER(NEW.name);
      CREATE PROCEDURE \`${dbName}\`.p1() SELECT COUNT(*) FROM \`${dbName}\`.customers;
      CREATE EVENT \`${dbName}\`.e1 ON SCHEDULE EVERY 1 DAY DO DELETE FROM \`${dbName}\`.customers WHERE id < 0;`);
    writeDeclarations(proj, [{ id: 'shop', engine: 'mariadb', database: dbName }]);
  });

  it('home: refuses a stored login with rights beyond the copy databases, keeps one without', async () => {
    const d = declarationOf(proj, 'shop');
    srv!.admin(`CREATE USER 'wide'@'localhost' IDENTIFIED BY 'w-1'; GRANT ALL PRIVILEGES ON ${laneTarget(proj)}.* TO 'wide'@'localhost'; GRANT SELECT ON ${dbName}.* TO 'wide'@'localhost';`);
    await expect(saveLaneLogin(proj, d, 'wide', 'w-1')).rejects.toThrow(/more than/);
    expect(laneLoginOf(proj)).toBeNull();
    srv!.admin(`CREATE USER 'lanes'@'localhost' IDENTIFIED BY 'l-1'; GRANT ALL PRIVILEGES ON ${laneTarget(proj)}.* TO 'lanes'@'localhost';`);
    expect((await saveLaneLogin(proj, d, 'lanes', 'l-1')).user).toBe('lanes');
  });

  it('home: makes the copy database with the stored logins, filled from the declared one, then takes it away keeping a last copy', async () => {
    // Read with the project's restore login (rights on the declared database only), made into the copy with the copy login.
    srv!.admin(`CREATE USER 'rw'@'localhost' IDENTIFIED BY 'rw-1'; GRANT ALL PRIVILEGES ON \`${dbName.replace(/_/g, '\\_')}\`.* TO 'rw'@'localhost';`);
    saveLogin(proj, declarationOf(proj, 'shop'), 'rw', 'rw-1', false, 'restore');
    {
      const c = await oc.make(proj, { name: 'db-e' });
      const r = await post('/api/lanes/make', { copy: c.path, database: 'shop' });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().databaseError).toBeUndefined();
      const name = laneDbName(proj, 'db-e');
      expect(await waitFor(() => laneAt(t.ctx.kv, c.path)?.database?.state !== 'making')).toBe(true);
      expect(laneAt(t.ctx.kv, c.path)!.database).toMatchObject({ state: 'ready', name, source: dbName });
      expect(count(`SELECT COUNT(*) FROM ${name}.customers`)).toBe(2);
      // The view reads the copy's own table, not the live one.
      srv!.admin(`INSERT INTO ${name}.customers VALUES (3, 'Cy')`);
      expect(count(`SELECT COUNT(*) FROM ${name}.names`)).toBe(3);
      expect(count(`SELECT COUNT(*) FROM ${dbName}.customers`)).toBe(2);
      // The trigger, procedure and event came too, made in the copy and reading the copy.
      expect(srv!.admin(`SELECT name FROM ${name}.customers WHERE id = 3`)).toContain('CY');
      expect(count(`SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${name}' AND EVENT_OBJECT_SCHEMA = '${name}'`)).toBe(1);
      const body = srv!.admin(`SELECT ROUTINE_DEFINITION FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '${name}' AND ROUTINE_NAME = 'p1'`);
      expect(body).toContain(name);
      expect(body).not.toContain(`\`${dbName}\`.`);
      expect(count(`SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA = '${name}'`)).toBe(1);
      // A table and a column named like the database keep their names.
      expect(count(`SELECT \`${dbName}\` FROM \`${name}\`.\`${dbName}\``)).toBe(7);
      expect(count(`SELECT COUNT(*) FROM \`${name}\`.v2`)).toBe(1);
      // A second copy of the same name is never filled over it.
      const again = await post('/api/lanes/make', { copy: c.path, database: 'shop' });
      expect(again.statusCode).toBe(409);
      const gone = await post('/api/lanes/take-away', { copy: c.path, confirm: name });
      expect(gone.statusCode).toBe(200);
      expect(gone.json().kept).toMatch(/\.sql\.gz$/);
      expect(fs.existsSync(gone.json().kept)).toBe(true);
      expect(fs.existsSync(gone.json().kept.replace(/\.sql\.gz$/, '.obj.sql.gz'))).toBe(true);
      expect(count(`SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${name}'`)).toBe(0);
      expect(count(`SELECT COUNT(*) FROM ${dbName}.customers`)).toBe(2);
      expect(allLanes(t.ctx.kv).some((l) => l.copy === c.path)).toBe(false);
    }
  }, 120_000);

  it('home: a copy database too big for a last copy is refused in plain words, and can then be taken away without one', async () => {
    const c = await oc.make(proj, { name: 'big-g' });
    const r = await post('/api/lanes/make', { copy: c.path, database: 'shop' });
    expect(r.statusCode, r.body).toBe(200);
    const name = laneDbName(proj, 'big-g');
    expect(await waitFor(() => laneAt(t.ctx.kv, c.path)?.database?.state !== 'making')).toBe(true);
    expect(laneAt(t.ctx.kv, c.path)!.database!.state).toBe('ready');
    const err = await takeAway(t.ctx, laneAt(t.ctx.kv, c.path)!, declarationOf(proj, 'shop'), { maxCopyBytes: 16 }).then(() => null, (e: Error & { statusCode?: number }) => e);
    expect(err?.statusCode).toBe(413);
    expect(err?.message).toMatch(/too big to keep a last copy/);
    expect(err?.message).not.toMatch(/restore points/);
    expect(laneAt(t.ctx.kv, c.path)).toBeDefined();
    expect(count(`SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${name}'`)).toBe(1);
    // The second answer: taken away without a last copy.
    const gone = await post('/api/lanes/take-away', { copy: c.path, confirm: name, withoutCopy: true });
    expect(gone.statusCode, gone.body).toBe(200);
    expect(gone.json().kept).toBeNull();
    expect(count(`SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${name}'`)).toBe(0);
    expect(laneAt(t.ctx.kv, c.path)).toBeUndefined();
  }, 120_000);

  it('home: Delete project takes a copy site away, dropping its copy database and keeping a last copy', async () => {
    const store = featureStores().find((x) => x.feature === 'lanes' && x.store.perProject)!.store;
    const c = await oc.make(proj, { name: 'db-g' });
    const r = await post('/api/lanes/make', { copy: c.path, database: 'shop' });
    expect(r.statusCode, r.body).toBe(200);
    expect(await waitFor(() => laneAt(t.ctx.kv, c.path)?.database?.state !== 'making')).toBe(true);
    const name = laneDbName(proj, 'db-g');
    expect(count(`SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${name}'`)).toBe(1);
    await store.eraseProject(t.ctx, proj);
    expect(count(`SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${name}'`)).toBe(0);
    expect(laneAt(t.ctx.kv, c.path)).toBeUndefined();
    expect(count(`SELECT COUNT(*) FROM ${dbName}.customers`)).toBe(2);
  }, 120_000);

  it('home: an unreadable databases.json refuses Take away; no declaration asks for the second yes; a login Delete project kept goes with the last site', async () => {
    const decl = [{ id: 'shop', engine: 'mariadb' as const, database: dbName }];
    const lanesStore = featureStores().find((x) => x.feature === 'lanes' && x.store.perProject)!.store;
    const dbStore = featureStores().find((x) => x.feature === 'database' && x.store.perProject)!.store;
    if (!dbStore.perProject || !lanesStore.perProject) throw new Error('per project');
    const c = await oc.make(proj, { name: 'db-h' });
    const r = await post('/api/lanes/make', { copy: c.path, database: 'shop' });
    expect(r.statusCode, r.body).toBe(200);
    expect(await waitFor(() => laneAt(t.ctx.kv, c.path)?.database?.state !== 'making')).toBe(true);
    const name = laneDbName(proj, 'db-h');
    const exists = () => count(`SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${name}'`);
    try {
      // Half-edited: the file is there but isn't a list. Refused outright, even with the second yes; nothing dropped.
      fs.writeFileSync(path.join(proj, '.codeworks', 'databases.json'), '{"databases": [', { mode: 0o600 });
      const broken = await post('/api/lanes/take-away', { copy: c.path, confirm: name, withoutCopy: true });
      expect(broken.statusCode).toBe(409);
      expect(broken.json().error).toMatch(/databases\.json can't be read .*nothing was dropped/);
      expect(exists()).toBe(1);
      // No longer declared: no last copy can be made, so it waits for the second yes (413), nothing dropped yet.
      writeDeclarations(proj, []);
      const first = await post('/api/lanes/take-away', { copy: c.path, confirm: name });
      expect(first.statusCode).toBe(413);
      expect(first.json().error).toMatch(/No last copy of .* can be made: the project no longer declares/);
      expect(exists()).toBe(1);
      // Delete project's copy-site step never drops it with no copy: the site stays listed.
      await expect(Promise.resolve(lanesStore.eraseProject(t.ctx, proj))).rejects.toThrow(/Copy databases left on the server.*this project's Copy site tab/);
      expect(laneAt(t.ctx.kv, c.path)).toBeDefined();
      expect(exists()).toBe(1);
      // Its Database step keeps the copy-database login for that site.
      await dbStore.eraseProject(t.ctx, proj);
      expect(laneLoginOf(proj)).not.toBeNull();
      // The second yes: dropped with none kept, and the kept login goes with the last site.
      const gone = await post('/api/lanes/take-away', { copy: c.path, confirm: name, withoutCopy: true });
      expect(gone.statusCode, gone.body).toBe(200);
      expect(gone.json().kept).toBeNull();
      expect(exists()).toBe(0);
      expect(laneAt(t.ctx.kv, c.path)).toBeUndefined();
      expect(laneLoginOf(proj)).toBeNull();
      expect(count(`SELECT COUNT(*) FROM ${dbName}.customers`)).toBe(2);
    } finally {
      writeDeclarations(proj, decl);
      if (!laneLoginOf(proj)) await saveLaneLogin(proj, declarationOf(proj, 'shop'), 'lanes', 'l-1');
      saveLogin(proj, declarationOf(proj, 'shop'), 'rw', 'rw-1', false, 'restore');
    }
  }, 180_000);

  it('home: a login Delete project kept is the project\'s own again once a copy database is made or the login is saved', async () => {
    const dbStore = featureStores().find((x) => x.feature === 'database' && x.store.perProject)!.store;
    if (!dbStore.perProject) throw new Error('per project');
    const make = async (n: string) => {
      const c = await oc.make(proj, { name: n });
      const r = await post('/api/lanes/make', { copy: c.path, database: 'shop' });
      expect(r.statusCode, r.body).toBe(200);
      expect(await waitFor(() => laneAt(t.ctx.kv, c.path)?.database?.state !== 'making')).toBe(true);
      return c.path;
    };
    const away = async (copy: string, n: string) => expect((await post('/api/lanes/take-away', { copy, confirm: laneDbName(proj, n) })).statusCode).toBe(200);
    try {
      // Kept for a left-over site, then a new copy database is made: the project is in use again.
      const a = await make('db-j');
      await dbStore.eraseProject(t.ctx, proj);
      expect(laneLoginOf(proj)).not.toBeNull();
      saveLogin(proj, declarationOf(proj, 'shop'), 'rw', 'rw-1', false, 'restore');
      const b = await make('db-k');
      await away(a, 'db-j');
      await away(b, 'db-k');
      expect(laneLoginOf(proj)).not.toBeNull();
      // Kept again, then the owner saves the copy-database login: never forgotten by the last Take away.
      const c = await make('db-l');
      await dbStore.eraseProject(t.ctx, proj);
      const saved = await post('/api/lanes/login', { project: proj, user: 'lanes', password: 'l-1' });
      expect(saved.statusCode, saved.body).toBe(200);
      await away(c, 'db-l');
      expect(laneLoginOf(proj)).not.toBeNull();
    } finally {
      if (!laneLoginOf(proj)) await saveLaneLogin(proj, declarationOf(proj, 'shop'), 'lanes', 'l-1');
      saveLogin(proj, declarationOf(proj, 'shop'), 'rw', 'rw-1', false, 'restore');
    }
  }, 240_000);

  it('home: a project that is not being deleted keeps its copy-database login after its last copy site goes', async () => {
    const c = await oc.make(proj, { name: 'db-i' });
    const r = await post('/api/lanes/make', { copy: c.path, database: 'shop' });
    expect(r.statusCode, r.body).toBe(200);
    expect(await waitFor(() => laneAt(t.ctx.kv, c.path)?.database?.state !== 'making')).toBe(true);
    expect((await post('/api/lanes/take-away', { copy: c.path, confirm: laneDbName(proj, 'db-i') })).statusCode).toBe(200);
    expect(laneLoginOf(proj)).not.toBeNull();
  }, 120_000);

  it('clean: makes the copy login itself with this account\'s own login, rights on the copy databases only', async () => {
    const other = newProject('shop2');
    writeDeclarations(other, [{ id: 'shop', engine: 'mariadb', database: dbName }]);
    const back = setEditionForTests('clean');
    try {
      const c = await oc.make(other, { name: 'clean-f' });
      const lane: Lane = { copy: c.path, name: c.name, project: other, port: 7890, at: Date.now() };
      putLane(t.ctx.kv, lane);
      await fillLaneDb(t.ctx, other, declarationOf(other, 'shop'), lane, DEFAULTS, true);
      expect(await waitFor(() => laneAt(t.ctx.kv, c.path)?.database?.state !== 'making')).toBe(true);
      expect(laneAt(t.ctx.kv, c.path)!.database).toMatchObject({ state: 'ready', structureOnly: true });
      const name = laneDbName(other, 'clean-f');
      expect(count(`SELECT COUNT(*) FROM ${name}.customers`)).toBe(0);
      const user = laneLoginOf(other)!.user;
      expect(srv!.admin(`SHOW GRANTS FOR '${user}'@'localhost'`)).not.toContain(dbName);
      await takeAway(t.ctx, laneAt(t.ctx.kv, c.path)!, declarationOf(other, 'shop'));
      expect(count(`SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${name}'`)).toBe(0);
    } finally { back(); }
  }, 120_000);

  it('a dump by name runs only for a copy database with its own login', async () => {
    const d = declarationOf(proj, 'shop');
    await expect(dumpDatabase(proj, d, 'own', path.join(tmp, 'x.sql.gz'), 1024, { database: 'mysql' })).rejects.toThrow(/copy's own database/);
  });
});
