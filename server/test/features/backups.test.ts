import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featureOn, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { resticDeps } from '../../src/features/backups/restic.js';
import { DEFAULTS, keysDir, parseSettings, passwordName, readState, repositoryProblem, workDir, writeState } from '../../src/features/backups/store.js';
import { backupDeps, busyNow, clearLeftovers, folderRepositoryProblem, removeOwnTree, STOPPED } from '../../src/features/backups/backup.js';
import { archiveDeps, archiveOutcome, buildArchive, conversationsName, readme } from '../../src/features/backups/archive.js';
import { lateness } from '../../src/features/backups/routes.js';
import { startBackups } from '../../src/features/backups/service.js';
import { featureHandle } from '../../src/features/loader.js';
import type { BackupSettings } from '../../src/features/backups/store.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders, putFeatureSettings, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';

// Backups (its Phase 2 part): the settings and their checks, the recovery password (made at random, shown once,
// confirmed by its last four characters, kept in a private file), a backup of the chosen projects and of CodeWorks' own
// records (login sessions emptied in the copy), the Restore drill (and a damaged copy failing it), the schedule, the late
// sign, and Take everything with me (an allow-list archive: projects, their conversations, the features' records, a README;
// never an off-limits place). restic is played by a stand-in (fixtures/fake-restic.py) over a folder repository.

const FAKE = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'fake-restic.py');

describe('settings and checks', () => {
  it('a bucket over https, or a whole folder path; never keys in the address', () => {
    expect(repositoryProblem('s3:https://s3.example.com/my-bucket/cw')).toBeNull();
    expect(repositoryProblem('/mnt/backup/cw')).toBeNull();
    expect(repositoryProblem('s3:http://s3.example.com/b')).toMatch(/https/);
    expect(repositoryProblem('s3:https://key:secret@s3.example.com/b')).toMatch(/Leave keys out/);
    expect(repositoryProblem('s3:https://s3.example.com/b?x=1')).toMatch(/Leave keys out/);
    expect(repositoryProblem('s3:https://s3.example.com/')).toMatch(/Name the bucket/);
    expect(repositoryProblem('relative/dir')).toMatch(/whole folder path/);
    expect(repositoryProblem('/a b')).toMatch(/no spaces/);
  });
  it('parse: schedule words, copies kept, projects', () => {
    expect(parseSettings(undefined)).toEqual(DEFAULTS);
    expect(parseSettings({ schedule: 'weekdays at 6:15', keepLast: 7 })).toMatchObject({ schedule: 'weekdays at 6:15', keepLast: 7 });
    expect(() => parseSettings({ schedule: 'whenever' })).toThrow(/When to back up/);
    expect(() => parseSettings({ keepLast: 0 })).toThrow(/1 to 365/);
    expect(() => parseSettings({ projects: ['rel'] })).toThrow(/project folders/);
  });
  it('late: only once set up, and only past the next due time plus the grace', () => {
    const s: BackupSettings = { ...DEFAULTS, repository: '/r', schedule: 'hourly' };
    const t0 = Date.UTC(2026, 0, 5, 10, 30);
    expect(lateness(s, {}, t0).late).toBe(false);
    expect(lateness(s, { confirmedAt: t0 }, t0 + 3600_000).late).toBe(false);
    expect(lateness(s, { confirmedAt: t0 }, t0 + 8 * 3600_000).late).toBe(true);
    expect(lateness(s, { confirmedAt: t0, lastGood: { at: t0 + 7 * 3600_000, ok: true } }, t0 + 8 * 3600_000).late).toBe(false);
  });
  it('the archive README says what is inside and what is not, and how to restore without CodeWorks', () => {
    const r = readme([{ name: 'demo', path: '/srv/demo' }], [{ name: 'x', path: '/srv/x', why: 'It is a link.' }], ['-srv-demo'], new Date(0));
    expect(r).toMatch(/projects\/demo\//);
    expect(r).toMatch(/not encrypted/);
    expect(r).toMatch(/restic restore latest/);
    expect(r).toMatch(/x: It is a link\./);
    expect(conversationsName('/srv/p/my.app')).toBe('-srv-p-my-app');
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let tmp: string;
  let root: string;
  let proj: string;
  let repo: string;
  let password = '';
  const keepBin = resticDeps.bin;
  const keepDev = backupDeps.devOf;
  const keepOthers = archiveDeps.otherConversations;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: browserHeaders(t) });
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload, headers: browserHeaders(t) });
  const snapDir = () => { const s = path.join(repo, 'snapshots'); const ns = fs.readdirSync(s).map(Number).sort((a, b) => a - b); return path.join(s, String(ns[ns.length - 1])); };

  beforeAll(async () => {
    fs.chmodSync(FAKE, 0o755);
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwbackup-')));
    root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    repo = path.join(tmp, 'elsewhere', 'repo');
    for (const d of [path.join(proj, 'src'), path.dirname(repo)]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(proj, 'src', 'app.js'), 'console.log(1)');
    fs.symlinkSync('/etc/hostname', path.join(proj, 'link-out'));
    t = makeCtx([root]);
    // The project's own conversations, and another folder's that must not come along.
    const conv = path.join(t.transcripts, conversationsName(proj));
    fs.mkdirSync(conv, { recursive: true });
    fs.writeFileSync(path.join(conv, 'one.jsonl'), '{"type":"user"}\n');
    fs.mkdirSync(path.join(t.transcripts, '-somewhere-else'), { recursive: true });
    fs.writeFileSync(path.join(t.transcripts, '-somewhere-else', 'x.jsonl'), '{}\n');
    resticDeps.bin = () => FAKE;
    // Everything under elsewhere/ counts as another drive (the tests' folders are all on one).
    backupDeps.devOf = (p: string) => (p.startsWith(path.join(tmp, 'elsewhere')) ? 2 : 1);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  });
  afterAll(async () => {
    resticDeps.bin = keepBin;
    backupDeps.devOf = keepDev;
    archiveDeps.otherConversations = keepOthers;
    setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup();
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(keysDir(), { recursive: true, force: true });
    fs.rmSync(workDir(), { recursive: true, force: true });
  });

  it('is off at home to start with: the marked 404', async () => {
    expect(featureOn('backups')).toBe(false);
    const r = await get('/api/backups');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('backups');
  });

  it("on: the person's only; nothing runs before a place is chosen and set up", async () => {
    expect((await setFeature(app, t, 'backups', true)).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/backups', headers: { cookie: t.cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/backups/run', payload: {}, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } })).statusCode).toBe(403);
    const s = (await get('/api/backups')).json() as { restic: boolean; setUp: boolean; projects: Array<{ name: string }>; left: Array<{ name: string }> };
    expect(s).toMatchObject({ restic: true, setUp: false });
    expect(s.projects.map((p) => p.name)).toEqual(['demo']);
    expect((await post('/api/backups/run')).statusCode).toBe(409);
    expect((await post('/api/backups/setup')).statusCode).toBe(409);
  });

  it('a folder for the copies: checked on its real path, never inside or above a root or the home folder, locked, full, or on a project\'s drive', async () => {
    const why = (dir: string, setup = true) => folderRepositoryProblem(t.ctx, dir, { setup, projects: [{ name: 'demo', path: proj }] });
    expect(why(path.join(root, 'copies'))).toMatch(/inside or above a project root/);
    expect(why(tmp)).toMatch(/inside or above a project root/);
    expect(why(path.join(os.homedir(), 'cw-copies'))).toMatch(/home folder/);
    // A link that leads into a project root is followed to its real place.
    fs.mkdirSync(path.join(tmp, 'elsewhere'), { recursive: true });
    fs.symlinkSync(root, path.join(tmp, 'elsewhere', 'sneaky'));
    expect(why(path.join(tmp, 'elsewhere', 'sneaky', 'copies'))).toMatch(/inside or above a project root/);
    fs.mkdirSync(path.join(tmp, 'elsewhere', '.ssh'), { recursive: true });
    expect(why(path.join(tmp, 'elsewhere', '.ssh', 'copies'))).toMatch(/locked or system folder/);
    fs.mkdirSync(path.join(tmp, 'elsewhere', 'full'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'elsewhere', 'full', 'x'), 'x');
    expect(why(path.join(tmp, 'elsewhere', 'full'))).toMatch(/must be empty/);
    expect(why(path.join(tmp, 'elsewhere', 'full'), false)).toBeNull();
    expect(why(path.join(tmp, 'samedrive', 'copies'))).toMatch(/another drive/);
    expect(why(repo)).toBeNull();
    // Through the route: refused, nothing written.
    expect((await putFeatureSettings(app, t, 'backups', { repository: path.join(root, 'copies') })).statusCode).toBe(200);
    const r = await post('/api/backups/setup');
    expect(r.statusCode).toBe(400);
    expect(fs.existsSync(path.join(keysDir(), passwordName(path.join(root, 'copies'))))).toBe(false);
  });

  it('a failed setup leaves no password and never replaces a working one', async () => {
    const bad = path.join(tmp, 'elsewhere', 'refused', 'repo');
    fs.mkdirSync(path.dirname(bad), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(bad), 'refuse-init'), '');
    expect((await putFeatureSettings(app, t, 'backups', { repository: bad })).statusCode).toBe(200);
    const r = await post('/api/backups/setup');
    expect(r.statusCode).toBe(502);
    expect(fs.existsSync(path.join(keysDir(), passwordName(bad)))).toBe(false);
    expect(fs.readdirSync(keysDir()).filter((n) => n.startsWith('.pending-'))).toEqual([]);
  });

  it('makes a random recovery password once, kept in a private file; nothing runs until its last four are typed back', async () => {
    expect((await putFeatureSettings(app, t, 'backups', { repository: repo, schedule: 'hourly', keepLast: 3 })).statusCode).toBe(200);
    const r = await post('/api/backups/setup');
    expect(r.statusCode).toBe(200);
    password = (r.json() as { password: string }).password;
    expect(password).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // A reload before confirming: the same password again, never a new one.
    expect((await post('/api/backups/setup')).json()).toEqual({ password, again: true });
    const file = path.join(keysDir(), passwordName(repo));
    expect(fs.readFileSync(file, 'utf8')).toBe(password);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(keysDir()).mode & 0o777).toBe(0o700);
    expect(fs.existsSync(path.join(repo, 'config'))).toBe(true);
    expect((await post('/api/backups/run')).statusCode).toBe(409);
    expect((await post('/api/backups/confirm', { last4: 'xxxx' })).statusCode).toBe(400);
    expect((await post('/api/backups/confirm', { last4: 'éééé' })).statusCode).toBe(400);
    expect((await post('/api/backups/confirm', { last4: 12 })).statusCode).toBe(400);
    expect((await post('/api/backups/confirm', { last4: password.slice(-4) })).statusCode).toBe(200);
    // Set up and confirmed: the password is never shown again.
    expect((await post('/api/backups/setup')).statusCode).toBe(409);
    expect(JSON.stringify((await get('/api/backups')).json())).not.toContain(password);
  });

  it('keeps the older copies after a copy with no projects; a refusal is kept as the outcome', async () => {
    fs.rmSync(path.join(repo, 'forgot'), { force: true });
    expect((await putFeatureSettings(app, t, 'backups', { repository: repo, schedule: 'hourly', keepLast: 3, projects: [path.join(root, 'nothing-here')] })).statusCode).toBe(200);
    const r = await post('/api/backups/run');
    expect(r.json()).toMatchObject({ ok: true, why: expect.stringMatching(/older copies were kept: this copy has no projects/) });
    expect(fs.existsSync(path.join(repo, 'forgot'))).toBe(false);
    expect((await putFeatureSettings(app, t, 'backups', { repository: repo, schedule: 'hourly', keepLast: 3 })).statusCode).toBe(200);
    backupDeps.devOf = () => 1;
    expect((await post('/api/backups/run')).statusCode).toBe(400);
    expect(readState(t.ctx).lastBackup).toMatchObject({ ok: false, why: expect.stringMatching(/another drive/) });
    backupDeps.devOf = (p: string) => (p.startsWith(path.join(tmp, 'elsewhere')) ? 2 : 1);
    t.ctx.db.prepare("INSERT INTO clipboard (ts, text, hash, secret) VALUES (1, 'a key', 'h1', 1)").run();
  });

  it("backs up the chosen projects and CodeWorks' records, with the login sessions emptied in the copy", async () => {
    // 2026-11-09: kv secrets never reach the records copy (they stay in the live records).
    const ins = t.ctx.db.prepare("INSERT INTO events (ts, session_id, project, agent, kind, summary) VALUES (1, 's', ?, 'main', 'note', ?)");
    ins.run('demo', 'an ordinary note');
    t.ctx.kv.set('sessionKeys', [{ hash: 'f'.repeat(64) }]);
    const r = await post('/api/backups/run');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, snapshot: expect.stringMatching(/^abcdef/) });
    const snap = snapDir();
    expect(fs.readFileSync(path.join(snap, proj, 'src', 'app.js'), 'utf8')).toBe('console.log(1)');
    expect(fs.lstatSync(path.join(snap, proj, 'link-out')).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(repo, 'forgot'), 'utf8')).toMatch(/--group-by host,tags --keep-last 3 --prune/);
    const dbCopy = path.join(snap, workDir(), 'stage', 'codeworks.db');
    const copy = new Database(dbCopy, { readonly: true });
    try {
      expect((copy.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get() as { n: number }).n).toBe(0);
      expect((copy.prepare('SELECT COUNT(*) AS n FROM clipboard').get() as { n: number }).n).toBe(0);
      const sums = copy.prepare('SELECT summary FROM events').pluck().all() as string[];
      expect(sums).toContain('an ordinary note');
      expect(copy.prepare("SELECT COUNT(*) FROM kv WHERE k = 'sessionKeys'").pluck().get()).toBe(0);
    } finally { copy.close(); }
    expect((t.ctx.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get() as { n: number }).n).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(workDir(), 'stage'))).toBe(false);
    expect(readState(t.ctx).lastGood?.ok).toBe(true);
  });

  it('a copy under half the last good one keeps the older copies on every run after it, until one is back or the person accepts it', async () => {
    const before = readState(t.ctx);
    const big = (before.lastGood?.files ?? 0) * 10;
    writeState(t.ctx, { ...before, lastGood: { ...before.lastGood!, files: big }, baselineFiles: undefined, held: undefined });
    try {
      fs.rmSync(path.join(repo, 'forgot'), { force: true });
      for (let run = 1; run <= 2; run++) {
        const r = (await post('/api/backups/run')).json();
        expect(r, `run ${run}`).toMatchObject({ ok: true, why: expect.stringMatching(new RegExp(`older copies were kept: this copy has \\d+ files, under half of the last good one's ${big}`)) });
        expect(fs.existsSync(path.join(repo, 'forgot')), `run ${run}`).toBe(false);
      }
      expect((await get('/api/backups')).json()).toMatchObject({ held: true });
      // The person says the smaller copy is right: the next run clears old copies again.
      expect((await post('/api/backups/accept-smaller')).json()).toMatchObject({ ok: true });
      expect((await get('/api/backups')).json()).toMatchObject({ held: false });
      expect((await post('/api/backups/run')).json().why).toBeUndefined();
      expect(fs.readFileSync(path.join(repo, 'forgot'), 'utf8')).toMatch(/--keep-last 3 --prune/);
    } finally { writeState(t.ctx, { ...readState(t.ctx), held: undefined }); }
  });

  it('accepting the smaller copy after a failed try sets the baseline to the held copy, never to 0', async () => {
    const before = readState(t.ctx);
    try {
      // A held copy of 3,000 files (a held copy is still a good one), then a try that failed with no file count.
      writeState(t.ctx, { ...before, held: true, baselineFiles: 10_000, lastGood: { at: 1, ok: true, files: 3000 }, lastBackup: { at: 2, ok: false, why: 'the bucket could not be reached' } });
      expect((await post('/api/backups/accept-smaller')).json()).toMatchObject({ ok: true, held: false });
      expect(readState(t.ctx)).toMatchObject({ held: false, baselineFiles: 3000 });
    } finally { writeState(t.ctx, before); }
  });

  it('accepting a held copy that also had unreadable files (restic exit 3) sets the baseline to that copy', async () => {
    const before = readState(t.ctx);
    const big = (before.lastGood?.files ?? 0) * 10;
    writeState(t.ctx, { ...before, lastGood: { ...before.lastGood!, files: big }, baselineFiles: undefined, held: undefined });
    try {
      fs.writeFileSync(path.join(repo, 'unreadable-one'), '');
      const r = (await post('/api/backups/run')).json() as { ok: boolean; files: number; why: string };
      expect(r).toMatchObject({ ok: false, why: expect.stringMatching(/could not be read.*older copies were kept/) });
      expect(r.files).toBeGreaterThan(0);
      expect(readState(t.ctx)).toMatchObject({ held: true, lastGood: { files: big } });
      expect((await post('/api/backups/accept-smaller')).json()).toMatchObject({ ok: true, held: false });
      expect(readState(t.ctx)).toMatchObject({ held: false, baselineFiles: r.files });
      fs.rmSync(path.join(repo, 'unreadable-one'));
      fs.rmSync(path.join(repo, 'forgot'), { force: true });
      expect((await post('/api/backups/run')).json().why).toBeUndefined();
      expect(fs.existsSync(path.join(repo, 'forgot'))).toBe(true);
    } finally { fs.rmSync(path.join(repo, 'unreadable-one'), { force: true }); writeState(t.ctx, { ...readState(t.ctx), held: undefined }); }
  });

  it('the drill puts the newest copy back into a throwaway folder and checks it; a damaged copy fails it', async () => {
    let r = await post('/api/backups/drill');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true });
    expect(fs.readdirSync(workDir()).filter((n) => n.startsWith('drill-'))).toEqual([]);
    fs.writeFileSync(path.join(repo, 'drop-one'), '');
    r = await post('/api/backups/drill');
    expect(r.json()).toMatchObject({ ok: false, why: expect.stringMatching(/lists \d+ files but \d+ came back/) });
    fs.unlinkSync(path.join(repo, 'drop-one'));
    const s = (await get('/api/backups')).json() as { lastDrill: { ok: boolean }; lastGoodDrill: { ok: boolean } };
    expect(s.lastDrill.ok).toBe(false);
    expect(s.lastGoodDrill.ok).toBe(true);
  });

  it('the schedule starts a backup when it is due, and not again before the next time', async () => {
    const before = fs.readdirSync(path.join(repo, 'snapshots')).length;
    const st = readState(t.ctx);
    t.ctx.kv.set('feature:backups:state', { ...st, lastAttempt: Date.now() - 2 * 3600_000 });
    const stop = startBackups(t.ctx, featureHandle('backups') as never, 20);
    await new Promise((r) => setTimeout(r, 400));
    // On a busy machine the copy can take longer: stopping the schedule before it is made would stop it too.
    for (let i = 0; i < 500 && fs.readdirSync(path.join(repo, 'snapshots')).length <= before; i++) await new Promise((r) => setTimeout(r, 20));
    stop();
    // Stopping the schedule also stops its run if it is still going (clearing old copies, on a busy machine): wait for it
    // to end, so the next test doesn't find it busy.
    for (let i = 0; i < 500 && busyNow(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(busyNow()).toBeNull();
    expect(fs.readdirSync(path.join(repo, 'snapshots')).length).toBe(before + 1);
  });

  it('a copy where some files could not be read (restic exit 3) never clears the older, whole copies', async () => {
    const good = readState(t.ctx).lastGood;
    expect(good?.ok).toBe(true);
    const forgot = () => (fs.existsSync(path.join(repo, 'forgot')) ? fs.readFileSync(path.join(repo, 'forgot'), 'utf8') : '');
    const before = forgot();
    const baseline = readState(t.ctx).baselineFiles;
    fs.writeFileSync(path.join(repo, 'unreadable-one'), '');
    try {
      const r = await post('/api/backups/run');
      expect(r.json()).toMatchObject({ ok: false, why: expect.stringMatching(/could not be read.*older copies were kept/s) });
      expect(forgot()).toBe(before);
      expect(readState(t.ctx).lastGood).toEqual(good);
      // Nor does it become the count the next copy is held against.
      expect(readState(t.ctx).baselineFiles).toBe(baseline);
    } finally { fs.unlinkSync(path.join(repo, 'unreadable-one')); }
  });

  it('a drill or export folder cut off by a restart is cleared by a later minute, not only at the next start', async () => {
    const left = path.join(workDir(), 'drill-feedfacecafe');
    fs.mkdirSync(path.join(left, 'half'), { recursive: true });
    // Young when the service starts (the start's sweep leaves it), old by a later minute.
    const stop = startBackups(t.ctx, featureHandle('backups') as never, 20);
    try {
      expect(fs.existsSync(left)).toBe(true);
      const old = new Date(Date.now() - 3600_000);
      fs.utimesSync(left, old, old);
      for (let i = 0; i < 50 && fs.existsSync(left); i++) await new Promise((r) => setTimeout(r, 20));
      expect(fs.existsSync(left)).toBe(false);
    } finally { stop(); }
  });

  it('turning Backups off stops a backup or drill under way: restic stopped at once, nothing pruned', async () => {
    fs.writeFileSync(path.join(repo, 'slow'), '');
    try {
      for (const [url, what] of [['/api/backups/run', 'A backup'], ['/api/backups/drill', 'The restore drill']] as const) {
        fs.rmSync(path.join(repo, 'forgot'), { force: true });
        const started = Date.now();
        const run = post(url);
        for (let i = 0; i < 100 && busyNow() !== what; i++) await new Promise((r) => setTimeout(r, 20));
        expect(busyNow()).toBe(what);
        await new Promise((r) => setTimeout(r, 200)); // restic itself under way
        expect((await setFeature(app, t, 'backups', false)).statusCode).toBe(200);
        expect((await run).json(), what).toMatchObject({ ok: false, why: STOPPED });
        expect(Date.now() - started).toBeLessThan(20_000);
        expect(fs.existsSync(path.join(repo, 'forgot'))).toBe(false);
        expect(busyNow()).toBeNull();
        expect((await setFeature(app, t, 'backups', true)).statusCode).toBe(200);
      }
      expect(readState(t.ctx).lastBackup).toMatchObject({ ok: false, why: STOPPED });
      expect(readState(t.ctx).lastDrill).toMatchObject({ ok: false, why: STOPPED });
    } finally { fs.rmSync(path.join(repo, 'slow'), { force: true }); }
  });

  it('clears what a stopped run left in its work folder', () => {
    const left = path.join(workDir(), 'drill-0123456789ab');
    fs.mkdirSync(path.join(left, 'ro'), { recursive: true });
    fs.chmodSync(path.join(left, 'ro'), 0o500);
    const old = new Date(Date.now() - 3600_000);
    fs.utimesSync(left, old, old);
    expect(clearLeftovers()).toEqual(['drill-0123456789ab']);
    expect(fs.existsSync(left)).toBe(false);
  });

  it('never removes through a link: the work folder swapped for a link to another folder keeps that folder whole', () => {
    const wd = workDir();
    const aside = `${wd}-aside`;
    const other = path.join(tmp, 'linked-target');
    fs.mkdirSync(path.join(other, 'stage', 'keep'), { recursive: true });
    fs.mkdirSync(path.join(other, 'drill-0123456789ab'), { recursive: true });
    const old = new Date(Date.now() - 3600_000);
    fs.utimesSync(path.join(other, 'stage'), old, old);
    fs.utimesSync(path.join(other, 'drill-0123456789ab'), old, old);
    fs.renameSync(wd, aside);
    fs.symlinkSync(other, wd);
    try {
      expect(clearLeftovers()).toEqual([]);
      expect(removeOwnTree(path.join(wd, 'stage'))).toBe(false);
      expect(removeOwnTree(path.join(wd, 'drill-0123456789ab'))).toBe(false);
      expect(fs.existsSync(path.join(other, 'stage', 'keep'))).toBe(true);
      expect(fs.existsSync(path.join(other, 'drill-0123456789ab'))).toBe(true);
    } finally {
      fs.unlinkSync(wd);
      fs.renameSync(aside, wd);
    }
    // A tree that is itself a link is never removed either.
    fs.symlinkSync(other, path.join(wd, 'drill-aaaaaaaaaaaa'));
    expect(removeOwnTree(path.join(wd, 'drill-aaaaaaaaaaaa'))).toBe(false);
    expect(fs.existsSync(path.join(other, 'stage', 'keep'))).toBe(true);
    fs.unlinkSync(path.join(wd, 'drill-aaaaaaaaaaaa'));
  });

  it('a tar that fails makes the archive fail, not look whole', async () => {
    const shut = path.join(proj, 'shut.txt');
    fs.writeFileSync(shut, 'x');
    fs.chmodSync(shut, 0o000);
    try {
      if (process.getuid?.() === 0) return;
      const a = await buildArchive(t.ctx);
      const err = await new Promise<Error | null>((resolve) => { a.stream.on('error', resolve); a.stream.on('end', () => resolve(null)); a.stream.resume(); });
      expect(err?.message).toMatch(/tar stopped with exit 2/);
      expect((await a.done).code).toBe(2);
      expect((await a.done).stderr).toMatch(/Permission denied/);
    } finally { fs.chmodSync(shut, 0o600); fs.unlinkSync(shut); }
  });

  it('an archive that fails before it starts answers a plain reason without folder paths, and the card is told', async () => {
    if (process.getuid?.() === 0) return;
    writeState(t.ctx, { ...readState(t.ctx), lastExport: undefined });
    const { ticket } = (await post('/api/backups/export-ticket')).json() as { ticket: string };
    fs.chmodSync(workDir(), 0o500); // its staging folder can't be made
    try {
      const r = await get(`/api/backups/export?ticket=${ticket}`);
      expect(r.statusCode).toBe(500);
      expect(r.headers['content-disposition']).toBeUndefined();
      expect(r.body).not.toContain(workDir());
      expect(r.body).not.toContain(tmp);
      expect(r.json()).toMatchObject({ error: expect.stringMatching(/archive couldn't be made/) });
      expect(readState(t.ctx).lastExport).toMatchObject({ ok: false, why: expect.stringMatching(/archive couldn't be made/) });
      expect(JSON.stringify(readState(t.ctx).lastExport)).not.toContain(workDir());
    } finally { fs.chmodSync(workDir(), 0o700); }
  });

  it('a download the person cancels stops tar and is not recorded as a failed archive', async () => {
    // Big enough (random, so it doesn't compress away) that tar is still writing when the download goes.
    const big = path.join(proj, 'big.bin');
    fs.writeFileSync(big, crypto.randomBytes(8 * 1024 * 1024));
    try {
      const a = await buildArchive(t.ctx);
      a.stream.on('error', () => { /* the cut-off download */ });
      a.stop();
      const r = await a.done;
      expect(r.stopped).toBe(true);
      expect(archiveOutcome(Date.now(), r)).toBeNull();
      // A tar that failed by itself is still a failed archive.
      expect(archiveOutcome(1, { code: 2, stderr: 'x' })).toMatchObject({ ok: false, why: 'The archive failed (tar 2): x' });
    } finally { fs.unlinkSync(big); }
  });

  it('Take everything with me: projects, their own conversations, the records and a README; nothing else', async () => {
    const other = path.join(tmp, 'claude2', 'projects');
    fs.mkdirSync(path.join(other, conversationsName(proj)), { recursive: true });
    fs.writeFileSync(path.join(other, conversationsName(proj), 'two.jsonl'), '{}\n');
    archiveDeps.otherConversations = () => [{ dir: other, label: 'claude2' }];
    // A session started in a subfolder of the project is filed under that subfolder's name: it comes along too. A folder
    // whose name only starts the same way but whose sessions ran somewhere else (another folder named demo-web) does not.
    const sub = path.join(t.transcripts, conversationsName(path.join(proj, 'api')));
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'three.jsonl'), `${JSON.stringify({ type: 'user', cwd: path.join(proj, 'api') })}\n`);
    const lookalike = path.join(t.transcripts, conversationsName(`${proj}-web`));
    fs.mkdirSync(lookalike, { recursive: true });
    fs.writeFileSync(path.join(lookalike, 'four.jsonl'), `${JSON.stringify({ type: 'user', cwd: `${proj}-web` })}\n`);
    expect((await post('/api/backups/export-ticket', { projects: ['relative'] })).statusCode).toBe(400);
    expect((await post('/api/backups/export-ticket', { projects: [1] })).statusCode).toBe(400);
    // A download link: made by the person's own call, then used once by the same login.
    expect((await get('/api/backups/export?ticket=nope')).statusCode).toBe(403);
    // The card's Last archive says why (no folder paths).
    expect(readState(t.ctx).lastExport).toMatchObject({ ok: false, why: 'The download was refused: That download link is used up or too old: press Take everything with me again.' });
    expect((await app.inject({ method: 'POST', url: '/api/backups/export-ticket', payload: {}, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } })).statusCode).toBe(403);
    const { ticket } = (await post('/api/backups/export-ticket')).json() as { ticket: string };
    const r = await get(`/api/backups/export?ticket=${ticket}`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename="codeworks-everything-\d{4}-\d\d-\d\d\.tar\.gz"$/);
    const out = path.join(tmp, 'everything.tar.gz');
    fs.writeFileSync(out, r.rawPayload);
    const list = execFileSync('tar', ['-tvzf', out], { encoding: 'utf8' });
    expect(list).toMatch(/ README\.md\n/);
    expect(list).toMatch(/ projects\/demo\/src\/app\.js\n/);
    expect(list).toMatch(/ projects\/demo\/link-out -> \/etc\/hostname\n/);
    expect(list).toMatch(new RegExp(` conversations/${conversationsName(proj)}/one\\.jsonl\\n`));
    expect(list).toMatch(new RegExp(` conversations/claude2/${conversationsName(proj)}/two\\.jsonl\\n`));
    expect(list).toMatch(new RegExp(` conversations/${conversationsName(path.join(proj, 'api'))}/three\\.jsonl\\n`));
    expect(list).not.toMatch(/four\.jsonl/);
    expect(list).toMatch(/ codeworks-records\//);
    expect(list).not.toMatch(/somewhere-else|auth|password/);
    // Its staging folder goes once tar has finished.
    const left = () => fs.readdirSync(workDir()).filter((n) => n.startsWith('export-'));
    for (let i = 0; i < 50 && left().length; i++) await new Promise((r) => setTimeout(r, 40));
    expect(left()).toEqual([]);
    for (let i = 0; i < 50 && !readState(t.ctx).lastExport?.ok; i++) await new Promise((r) => setTimeout(r, 40));
    expect(readState(t.ctx).lastExport).toMatchObject({ ok: true });
    // Used once only: a second try is refused, and the card is told.
    expect((await get(`/api/backups/export?ticket=${ticket}`)).statusCode).toBe(403);
    expect(readState(t.ctx).lastExport).toMatchObject({ ok: false, why: expect.stringMatching(/^The download was refused: That download link is used up/) });
    // A good ticket used by a call that isn't the person's own browser (not through Apache): refused, and the card is told.
    const { ticket: t2 } = (await post('/api/backups/export-ticket')).json() as { ticket: string };
    expect((await app.inject({ method: 'GET', url: `/api/backups/export?ticket=${t2}`, headers: { cookie: t.cookie } })).statusCode).toBe(403);
    expect(readState(t.ctx).lastExport).toMatchObject({ ok: false, why: expect.stringMatching(/^The download was refused: only you can do this, in your own browser\. /) });
  });

  it("the archive's name carries the local day, not the UTC one", async () => {
    const tz = process.env.TZ;
    process.env.TZ = 'Etc/GMT+3'; // three hours behind UTC: 23:30 local is already the next day in UTC
    try {
      const a = await buildArchive(t.ctx, [proj], new Date(2026, 10, 12, 23, 30));
      a.stream.resume();
      await a.done;
      expect(a.name).toBe('codeworks-everything-2026-11-12.tar.gz');
    } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
  });

  it("setting up a new place for the copies starts its record fresh: never the old place's last backup or drill", async () => {
    expect(readState(t.ctx).lastGood).toBeTruthy();
    expect(readState(t.ctx).lastGoodDrill).toBeTruthy();
    const repo2 = path.join(tmp, 'elsewhere', 'repo2');
    // A hold on the old place, with its held copy's count: neither carries over.
    writeState(t.ctx, { ...readState(t.ctx), held: true, heldFiles: 7 });
    expect((await putFeatureSettings(app, t, 'backups', { repository: repo2, schedule: 'daily', keepLast: 3 })).statusCode).toBe(200);
    expect((await post('/api/backups/setup')).statusCode).toBe(200);
    expect(readState(t.ctx).held).toBeUndefined();
    expect(readState(t.ctx).heldFiles).toBeUndefined();
    const s = (await get('/api/backups')).json() as Record<string, unknown>;
    expect(s).toMatchObject({ lastBackup: null, lastGood: null, lastDrill: null, lastGoodDrill: null, late: false });
    expect(readState(t.ctx).lastAttempt).toBeUndefined();
  });

  it("Take everything with me takes a subfolder's conversations one checked file at a time", async () => {
    archiveDeps.otherConversations = () => [];
    // proj/cli and the folder demo-cli next to proj come out as the same Claude Code folder name: both write into it.
    const shared = path.join(t.transcripts, conversationsName(path.join(proj, 'cli')));
    expect(conversationsName(path.join(root, 'demo-cli'))).toBe(path.basename(shared));
    fs.mkdirSync(path.join(shared, 'good'), { recursive: true });
    fs.writeFileSync(path.join(shared, 'good.jsonl'), `${JSON.stringify({ type: 'user', cwd: path.join(proj, 'cli') })}\n`);
    fs.writeFileSync(path.join(shared, 'good', 'tool.txt'), 'x');
    // demo-cli's: a first line too long to read whole, so no cwd in the part read; and one that starts inside and moves out.
    fs.writeFileSync(path.join(shared, 'nocwd.jsonl'), `${JSON.stringify({ type: 'user', text: 'y'.repeat(70 * 1024) })}\n${JSON.stringify({ cwd: path.join(root, 'demo-cli') })}\n`);
    fs.writeFileSync(path.join(shared, 'mixed.jsonl'), `${JSON.stringify({ cwd: path.join(proj, 'cli') })}\n${JSON.stringify({ cwd: path.join(root, 'demo-cli') })}\n`);
    fs.writeFileSync(path.join(shared, 'climbs.jsonl'), `${JSON.stringify({ cwd: `${proj}/../demo-cli` })}\n`);
    fs.mkdirSync(path.join(shared, 'stray'));
    fs.writeFileSync(path.join(shared, 'stray', 'other.md'), 'x');
    try {
      const a = await buildArchive(t.ctx);
      const out = path.join(tmp, 'checked.tar.gz');
      const chunks: Buffer[] = [];
      for await (const c of a.stream) chunks.push(c as Buffer);
      fs.writeFileSync(out, Buffer.concat(chunks));
      expect((await a.done).code).toBe(0);
      const list = execFileSync('tar', ['-tzf', out], { encoding: 'utf8' });
      const c = `conversations/${path.basename(shared)}`;
      expect(list).toContain(`${c}/good.jsonl\n`);
      expect(list).toContain(`${c}/good/tool.txt\n`);
      expect(list).not.toMatch(/nocwd|mixed|climbs|stray|other\.md/);
    } finally {
      fs.rmSync(shared, { recursive: true, force: true });
    }
  });

  const archiveList = async (name: string, only?: string[]) => {
    const a = await buildArchive(t.ctx, only);
    const out = path.join(tmp, name);
    const chunks: Buffer[] = [];
    for await (const c of a.stream) chunks.push(c as Buffer);
    fs.writeFileSync(out, Buffer.concat(chunks));
    expect((await a.done).code).toBe(0);
    try { return execFileSync('tar', ['-tzf', out], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); } finally { fs.rmSync(out, { force: true }); }
  };

  it("two chosen projects whose subfolders' sessions share one conversations folder each keep their own", async () => {
    archiveDeps.otherConversations = () => [];
    // demo/web-api and the sibling project demo-web/api come out as the same Claude Code folder name.
    const sibling = path.join(root, 'demo-web');
    fs.mkdirSync(path.join(sibling, 'api'), { recursive: true });
    fs.writeFileSync(path.join(sibling, 'index.txt'), 'x');
    const shared = path.join(t.transcripts, conversationsName(path.join(proj, 'web-api')));
    expect(conversationsName(path.join(sibling, 'api'))).toBe(path.basename(shared));
    fs.mkdirSync(shared, { recursive: true });
    fs.writeFileSync(path.join(shared, 'ofdemo.jsonl'), `${JSON.stringify({ cwd: path.join(proj, 'web-api') })}\n`);
    fs.writeFileSync(path.join(shared, 'ofweb.jsonl'), `${JSON.stringify({ cwd: path.join(sibling, 'api') })}\n`);
    // demo-web's own folder starts like a subfolder of demo's: it is taken whole once, as demo-web's.
    const siblingOwn = path.join(t.transcripts, conversationsName(sibling));
    fs.mkdirSync(path.join(siblingOwn, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(siblingOwn, 'top.jsonl'), '{}\n');
    fs.writeFileSync(path.join(siblingOwn, 'memory', 'note.md'), 'x');
    try {
      const list = await archiveList('shared.tar.gz', [proj, sibling]);
      const c = `conversations/${path.basename(shared)}`;
      expect(list).toContain(`${c}/ofdemo.jsonl\n`);
      expect(list).toContain(`${c}/ofweb.jsonl\n`);
      expect(list).toContain(`conversations/${path.basename(siblingOwn)}/top.jsonl\n`);
      expect(list).toContain(`conversations/${path.basename(siblingOwn)}/memory/note.md\n`);
      expect(list.split('\n').filter((l) => l.endsWith('/top.jsonl'))).toHaveLength(1);
    } finally {
      for (const d of [shared, siblingOwn, sibling]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('a project with thousands of subfolder conversations still makes its archive (they go to tar in a list, not its command line)', async () => {
    archiveDeps.otherConversations = () => [];
    const many = path.join(t.transcripts, conversationsName(path.join(proj, 'helpers')));
    fs.mkdirSync(many, { recursive: true });
    const line = `${JSON.stringify({ cwd: path.join(proj, 'helpers') })}\n`;
    // 5,000 conversations with long ids, each with its own folder: 10,000 members, several MB of names, well past the
    // system's limit on a command line (ARG_MAX, 2 MB here) had each been an argument.
    const ids = Array.from({ length: 5000 }, (_, i) => `${String(i).padStart(5, '0')}-${'x'.repeat(190)}`);
    for (const id of ids) { fs.writeFileSync(path.join(many, `${id}.jsonl`), line); fs.mkdirSync(path.join(many, id)); }
    try {
      const list = await archiveList('many.tar.gz', [proj]);
      const c = `conversations/${path.basename(many)}`;
      const got = list.split('\n').filter((l) => l.startsWith(`${c}/`));
      expect(got.filter((l) => l.endsWith('.jsonl'))).toHaveLength(5000);
      expect(list).toContain(`${c}/${ids[4999]}/\n`);
      // The list file itself stays out of the archive.
      expect(list).not.toMatch(/conversations\.list/);
    } finally {
      fs.rmSync(many, { recursive: true, force: true });
    }
  }, 120_000);
});
