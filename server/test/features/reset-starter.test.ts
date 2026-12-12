import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { makeCtx, type TestCtx } from '../testctx.js';
import { buildApp } from '../../src/app.js';
import { browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import restoreRoutes from '../../src/routes/restore.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { loadFeatures, setGroupOn, stopFeatures, featureOn } from '../../src/features/loader.js';
import {
  RestorePoints, restorePoints, KEEP_MS, STARTER_ORPHAN_MS, RESET_ASIDE, STARTER_ONLY_BY_RESET, NOT_RECORDED_THEN, INSIDE_REPO, type Change,
} from '../../src/services/restorePoints.js';
import { asideBytes, resetPolicy, TEACHER_OFF } from '../../src/features/reset-starter/policy.js';

// Reset to starter (server/src/features/reset-starter/ and its part of services/restorePoints.ts).
// Everything here is in throwaway temp folders: a project root, its project, and the restore store; never ~, the
// live ~/.codeworks or a live database.

/** The real feature tree (server/src: its features/ and homeFeatures/ folders). */
const FEATURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');

let t: TestCtx;
let tmp: string;
let root: string;
let proj: string;
let store: string;
let shift: number;
let rp: RestorePoints;

const write = (rel: string, text: string | Buffer, base = proj) => { const f = path.join(base, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const read = (rel: string, base = proj) => fs.readFileSync(path.join(base, rel), 'utf8');
const exists = (rel: string, base = proj) => { try { fs.lstatSync(path.join(base, rel)); return true; } catch { return false; } };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
  cwd, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' },
});
const refs = () => git(tmp, `--git-dir=${rp.repoOf(proj)}`, 'for-each-ref', '--format=%(refname)', 'refs/points/').split('\n').filter(Boolean);
const asked = (c: Change[]) => c.map((x) => ({ path: x.path, status: x.status }));
/** The one side folder a reset made (relative to the project), and its files. */
const asideFiles = (aside: string) => {
  const out: string[] = [];
  const walk = (d: string) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else out.push(path.relative(path.join(proj, aside), p)); } };
  walk(path.join(proj, aside));
  return out.sort();
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwreset-')));
  root = path.join(tmp, 'www');
  proj = path.join(root, 'course');
  store = path.join(tmp, 'store');
  fs.mkdirSync(proj, { recursive: true });
  t = makeCtx([root]);
  shift = 0;
  rp = new RestorePoints(t.ctx, { dir: store, clock: () => Date.now() + shift });
});
afterEach(async () => { rp.stop(); await rp.idle(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('the pinned starter', () => {
  it('is marked once, replaced only when asked, ticks the switch, and stays out of the ordinary list', async () => {
    write('main.py', 'print("starter")');
    expect(rp.isEnabled(proj)).toBe(false);
    const s1 = await rp.markStarter(proj);
    expect(s1.replaced).toBe(false);
    expect(rp.isEnabled(proj)).toBe(true);
    await expect(rp.markStarter(proj)).rejects.toMatchObject({ statusCode: 409 });
    write('main.py', 'print("mine")');
    const s2 = await rp.markStarter(proj, { replace: true });
    expect(s2.replaced).toBe(true);
    expect(refs()).toEqual([`refs/points/${s2.id}`]); // the old starter went
    expect((await rp.list(proj)).points).toEqual([]);
    write('main.py', 'print("changed")');
    expect((await rp.starterInfo(proj)).starter).toMatchObject({ id: s2.id, changed: 1 });
  });

  it('survives the 48-hour prune, making room on a full store, and gc', async () => {
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    write('a.txt', 'one');
    await rp.take(proj, { reason: 'manual', text: 'one' });
    shift = KEEP_MS + 3600_000;
    await rp.pruneAll();
    await rp.idle();
    expect(refs()).toEqual([`refs/points/${s.id}`]);
    // gc: the starter's files are still there to put back.
    await (rp as unknown as { gc(real: string, repo: string): void }).gc(proj, rp.repoOf(proj));
    await rp.idle();
    expect((await rp.changes(proj, s.id))).toEqual([{ path: 'a.txt', status: 'changed' }]);
    // A full store removes the oldest half of the ordinary points, never the starter.
    write('a.txt', 'three');
    await rp.take(proj, { reason: 'manual', text: 'three' });
    write('a.txt', 'four');
    await rp.take(proj, { reason: 'manual', text: 'four' });
    expect(refs()).toHaveLength(3);
    const small = new RestorePoints(t.ctx, { dir: store, maxRepoBytes: 1, clock: () => Date.now() + shift });
    write('a.txt', 'two');
    const r = await small.take(proj, { reason: 'manual', text: 'full' });
    expect('skipped' in r && r.skipped).toMatch(/store is full/);
    await small.idle();
    expect(refs()).toHaveLength(2);
    expect(refs()).toContain(`refs/points/${s.id}`);
  });

  it('a full store with only the starter left says so, instead of "already freeing room"', async () => {
    write('a.txt', 'starter');
    await rp.markStarter(proj);
    const small = new RestorePoints(t.ctx, { dir: store, maxRepoBytes: 1 });
    write('a.txt', 'more');
    const r = await small.take(proj, { reason: 'manual', text: 'full' });
    expect('skipped' in r && r.skipped).toMatch(/This project has no older points to remove; its starter is kept until it is removed/);
    await small.idle();
  });

  it('Remove the starter: only the one the window showed; its point goes', async () => {
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    await expect(rp.removeStarter(proj, '123')).rejects.toMatchObject({ statusCode: 409 });
    expect(await rp.removeStarter(proj, s.id)).toEqual({ removed: s.id });
    expect(refs()).toEqual([]);
    expect((await rp.starterInfo(proj)).starter).toBeNull();
    await expect(rp.removeStarter(proj, s.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('a starter whose folder is gone or moved is dropped 14 days after that is first seen; a folder back in time keeps it', async () => {
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    const away = path.join(root, 'moved');
    fs.renameSync(proj, away);
    await rp.pruneAll(); await rp.idle();
    expect(refs()).toEqual([`refs/points/${s.id}`]);
    // Back within the grace period: the note is cleared, and the count starts again next time.
    fs.renameSync(away, proj);
    shift = STARTER_ORPHAN_MS - 3600_000;
    await rp.pruneAll(); await rp.idle();
    expect(fs.existsSync(path.join(rp.repoOf(proj), 'cw-starter-orphan'))).toBe(false);
    fs.renameSync(proj, away);
    shift = STARTER_ORPHAN_MS + 3600_000;
    await rp.pruneAll(); await rp.idle();
    expect(refs()).toEqual([`refs/points/${s.id}`]); // first sighting again
    shift += STARTER_ORPHAN_MS + 3600_000;
    await rp.pruneAll(); await rp.idle();
    expect(refs()).toEqual([]);
    fs.renameSync(away, proj);
  });

  it('a folder that is no longer a project counts as gone too', async () => {
    write('a.txt', 'starter');
    await rp.markStarter(proj);
    t.ctx.settings.update({ projectRoots: [path.join(tmp, 'elsewhere')] });
    await rp.pruneAll(); await rp.idle();
    shift = STARTER_ORPHAN_MS + 3600_000;
    await rp.pruneAll(); await rp.idle();
    expect(refs()).toEqual([]);
    expect(read('a.txt')).toBe('starter'); // the project's files are never touched
  });

  it('the ordinary restore refuses the starter', async () => {
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    write('a.txt', 'mine');
    await expect(rp.restore(proj, s.id)).rejects.toMatchObject({ statusCode: 409, message: STARTER_ONLY_BY_RESET });
    expect(read('a.txt')).toBe('mine');
  });
});

describe('reset to starter', () => {
  it('copies what it overwrites or deletes into the side folder, then resets, and can be undone', async () => {
    git(proj, 'init', '-q');
    write('main.py', 'starter main');
    write('lib/util.py', 'starter util');
    write('gone.txt', 'starter gone');
    const s = await rp.markStarter(proj);
    write('main.py', 'my main');
    write('lib/util.py', 'my util');
    write('lib/new.py', 'my new file');
    fs.unlinkSync(path.join(proj, 'gone.txt'));
    const changes = await rp.changes(proj, s.id);
    expect(changes.map((c) => `${c.status} ${c.path}`).sort()).toEqual(['added-since lib/new.py', 'changed lib/util.py', 'changed main.py', 'removed-since gone.txt']);
    const res = await rp.resetToStarter(proj, s.id, asked(changes));
    expect(res.failed).toEqual([]);
    expect(res.left).toEqual([]);
    expect(read('main.py')).toBe('starter main');
    expect(read('lib/util.py')).toBe('starter util');
    expect(read('gone.txt')).toBe('starter gone');
    expect(exists('lib/new.py')).toBe(false);
    // The earlier attempt is kept, path for path; a re-created file had nothing to keep.
    expect(res.aside).toMatch(new RegExp(`^${RESET_ASIDE}/\\d{4}-\\d\\d-\\d\\d_\\d\\d-\\d\\d-\\d\\d$`));
    expect(asideFiles(res.aside!)).toEqual(['lib/new.py', 'lib/util.py', 'main.py']);
    expect(read(path.join(res.aside!, 'main.py'))).toBe('my main');
    expect(read(path.join(res.aside!, 'lib/new.py'))).toBe('my new file');
    expect(fs.statSync(path.join(proj, RESET_ASIDE)).mode & 0o077).toBe(0);
    // Kept out of the student's own commits, without changing a tracked file.
    expect(read('.git/info/exclude')).toContain(`/${RESET_ASIDE}/`);
    expect(git(proj, 'status', '--porcelain', '--untracked-files=all')).not.toMatch(/reset/);
    // A second reset adds its own folder and doesn't repeat the exclude line.
    write('main.py', 'second try');
    const again = await rp.resetToStarter(proj, s.id, asked(await rp.changes(proj, s.id)));
    expect(again.aside).not.toBe(res.aside);
    expect(read('.git/info/exclude').split(`/${RESET_ASIDE}/`).length).toBe(2);
    // Undo: the point taken before the first reset puts the student's files back.
    await rp.restore(proj, res.undoId);
    expect(read('main.py')).toBe('my main');
    expect(read('lib/new.py')).toBe('my new file');
  });

  it('nothing to overwrite or delete: no side folder', async () => {
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    fs.unlinkSync(path.join(proj, 'a.txt'));
    const res = await rp.resetToStarter(proj, s.id, asked(await rp.changes(proj, s.id)));
    expect(res.aside).toBeNull();
    expect(read('a.txt')).toBe('starter');
    expect(exists(RESET_ASIDE)).toBe(false);
  });

  it('a link pointing outside the project is copied as a link, never followed, and what it points at is untouched', async () => {
    const outside = path.join(tmp, 'outside.txt');
    fs.writeFileSync(outside, 'not the project\'s');
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    fs.symlinkSync(outside, path.join(proj, 'escape.txt'));
    const res = await rp.resetToStarter(proj, s.id, asked(await rp.changes(proj, s.id)));
    expect(res.restored).toEqual([{ path: 'escape.txt', action: 'deleted' }]);
    expect(fs.readlinkSync(path.join(proj, res.aside!, 'escape.txt'))).toBe(outside);
    expect(fs.readFileSync(outside, 'utf8')).toBe('not the project\'s');
  });

  it('a file replaced by a folder: the folder\'s files are kept aside; the file comes back on the next reset', async () => {
    write('thing', 'starter file');
    const s = await rp.markStarter(proj);
    fs.unlinkSync(path.join(proj, 'thing'));
    write('thing/inner.txt', 'mine');
    const res = await rp.resetToStarter(proj, s.id, asked(await rp.changes(proj, s.id)));
    // thing/inner.txt is new: copied aside, then deleted. Deleting it changes the folder, so (as in every restore) the
    // folder counts as changed meanwhile and is left; nothing is lost, and the next reset puts the file back.
    expect(read(path.join(res.aside!, 'thing/inner.txt'))).toBe('mine');
    expect(res.restored).toEqual([{ path: 'thing/inner.txt', action: 'deleted' }]);
    expect(res.failed.map((f) => f.path)).toEqual(['thing']);
    const again = await rp.resetToStarter(proj, s.id, asked(await rp.changes(proj, s.id)));
    expect(again.restored).toEqual([{ path: 'thing', action: 're-created' }]);
    expect(again.aside).toBeNull();
    expect(read('thing')).toBe('starter file');
  });

  it('leaves alone files inside a nested repository and files not recorded at the starter', async () => {
    write('a.txt', 'starter');
    write('.gitignore', 'secret.env\n');
    write('secret.env', 'KEY=1');
    const s = await rp.markStarter(proj);
    write('.gitignore', '');
    write('secret.env', 'KEY=mine');
    fs.mkdirSync(path.join(proj, 'sub'));
    write('sub/x.txt', 'x');
    const changes = await rp.changes(proj, s.id);
    expect(changes).toEqual(expect.arrayContaining([{ path: 'secret.env', status: 'added-since', leftAlone: NOT_RECORDED_THEN }]));
    git(path.join(proj, 'sub'), 'init', '-q');
    const res = await rp.resetToStarter(proj, s.id, asked(changes));
    expect(read('secret.env')).toBe('KEY=mine');
    expect(read('sub/x.txt')).toBe('x');
    expect(res.left).toEqual(expect.arrayContaining([{ path: 'secret.env', why: NOT_RECORDED_THEN }]));
    expect(res.left.some((l) => l.path === 'sub/x.txt' && (l.why === INSIDE_REPO || /changed while/.test(l.why)))).toBe(true);
  });

  it('a file that changes after its copy is left alone; one that changed while the box was open too', async () => {
    write('a.txt', 'starter a');
    write('b.txt', 'starter b');
    const s = await rp.markStarter(proj);
    write('a.txt', 'mine a');
    write('b.txt', 'mine b');
    const changes = await rp.changes(proj, s.id);
    // Changed while the box was open: the dialog said "changed", now it is deleted.
    fs.unlinkSync(path.join(proj, 'b.txt'));
    // Changed right after its copy was made, before the write.
    const inner = rp as unknown as { copyAside(real: string, rel: string, dirOf: () => string): string };
    const orig = inner.copyAside.bind(rp);
    inner.copyAside = (real, rel, dirOf) => {
      const sig = orig(real, rel, dirOf);
      if (rel === 'a.txt') { fs.unlinkSync(path.join(proj, 'a.txt')); fs.writeFileSync(path.join(proj, 'a.txt'), 'edited meanwhile, longer'); }
      return sig;
    };
    const res = await rp.resetToStarter(proj, s.id, asked(changes));
    expect(read('a.txt')).toBe('edited meanwhile, longer');
    expect(res.failed.map((f) => f.path)).toEqual(['a.txt']);
    expect(res.left.map((l) => l.path)).toEqual(['b.txt']);
    expect(exists('b.txt')).toBe(false);
  });

  it('a .codeworks that is a link: nothing is copied through it and nothing is changed', async () => {
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    write('a.txt', 'mine');
    const elsewhere = path.join(tmp, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(proj, '.codeworks'));
    // (A link named .codeworks is listed as a new file, but a path in .codeworks is never put back.)
    const res = await rp.resetToStarter(proj, s.id, asked((await rp.changes(proj, s.id)).filter((c) => c.path !== '.codeworks')));
    expect(read('a.txt')).toBe('mine');
    expect(res.restored).toEqual([]);
    expect(res.left).toEqual([{ path: 'a.txt', why: expect.stringMatching(/couldn't keep a copy of it first/) }]);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it('refuses a point that is not the starter (marked again meanwhile)', async () => {
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    write('a.txt', 'two');
    const other = await rp.take(proj, { reason: 'manual', text: 'x' });
    await expect(rp.resetToStarter(proj, 'id' in other ? other.id : '', [{ path: 'a.txt', status: 'changed' }])).rejects.toMatchObject({ statusCode: 409 });
    write('a.txt', 'three');
    const s2 = await rp.markStarter(proj, { replace: true });
    await expect(rp.resetToStarter(proj, s.id, [{ path: 'a.txt', status: 'changed' }])).rejects.toMatchObject({ statusCode: 404 });
    // An older starter's ref left behind (a crash between taking the new one and deleting the old): only the current one counts.
    const commit = git(tmp, `--git-dir=${rp.repoOf(proj)}`, 'rev-parse', `refs/points/${s2.id}`).trim();
    const old = String(Number(s2.id) - 5000);
    git(tmp, `--git-dir=${rp.repoOf(proj)}`, 'update-ref', `refs/points/${old}`, commit);
    await expect(rp.resetToStarter(proj, old, [{ path: 'a.txt', status: 'changed' }])).rejects.toMatchObject({ statusCode: 409 });
    await expect(rp.removeStarter(proj, old)).rejects.toMatchObject({ statusCode: 409 });
    expect(read('a.txt')).toBe('three');
  });

  it('a hard-linked .git/info/exclude is never written (the file it is linked to stays as it was)', async () => {
    git(proj, 'init', '-q');
    const outside = path.join(tmp, 'outside-exclude');
    fs.writeFileSync(outside, '# not the project\'s\n');
    fs.mkdirSync(path.join(proj, '.git', 'info'), { recursive: true });
    try { fs.unlinkSync(path.join(proj, '.git', 'info', 'exclude')); } catch { /* none */ }
    fs.linkSync(outside, path.join(proj, '.git', 'info', 'exclude'));
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    write('a.txt', 'mine');
    const res = await rp.resetToStarter(proj, s.id, asked(await rp.changes(proj, s.id)));
    expect(res.aside).not.toBeNull();
    expect(read('a.txt')).toBe('starter');
    expect(fs.readFileSync(outside, 'utf8')).toBe('# not the project\'s\n');
  });
});

describe("the teacher's setting (hook for Course kit)", () => {
  it('allowed by default; .codeworks/assignment.json allowReset: false turns it off; a link is not read', () => {
    expect(resetPolicy(proj)).toEqual({ allowed: true, from: 'default' });
    write('.codeworks/assignment.json', JSON.stringify({ course: 'cs1', allowReset: false }));
    expect(resetPolicy(proj)).toEqual({ allowed: false, why: TEACHER_OFF, from: 'assignment' });
    write('.codeworks/assignment.json', JSON.stringify({ allowReset: true }));
    expect(resetPolicy(proj)).toEqual({ allowed: true, from: 'assignment' });
    write('.codeworks/assignment.json', '{not json');
    expect(resetPolicy(proj).allowed).toBe(true);
    fs.unlinkSync(path.join(proj, '.codeworks/assignment.json'));
    write('off.json', JSON.stringify({ allowReset: false }), tmp);
    fs.symlinkSync(path.join(tmp, 'off.json'), path.join(proj, '.codeworks/assignment.json'));
    expect(resetPolicy(proj).allowed).toBe(true);
    // A pipe there never holds CodeWorks up.
    fs.unlinkSync(path.join(proj, '.codeworks/assignment.json'));
    execFileSync('mkfifo', [path.join(proj, '.codeworks/assignment.json')]);
    expect(resetPolicy(proj)).toEqual({ allowed: true, from: 'default' });
  });

  it('the size of earlier attempts: counted only through plain folders, and kept for 5 minutes', () => {
    write(`${RESET_ASIDE}/one/a.txt`, '12345');
    expect(asideBytes(proj, RESET_ASIDE, 1)).toBe(5);
    write(`${RESET_ASIDE}/two/b.txt`, '123');
    expect(asideBytes(proj, RESET_ASIDE, 2)).toBe(5); // the counted size, until it is old
    expect(asideBytes(proj, RESET_ASIDE, 1 + 5 * 60_000)).toBe(8);
    const other = path.join(root, 'other');
    write('big.txt', '1234567890', path.join(tmp, 'outside-dir'));
    fs.mkdirSync(path.join(other, '.codeworks'), { recursive: true });
    fs.symlinkSync(path.join(tmp, 'outside-dir'), path.join(other, RESET_ASIDE));
    expect(asideBytes(other, RESET_ASIDE, 1)).toBe(0);
  });
});

describe('routes, on and off', () => {
  let app: FastifyInstance;
  let restoreEdition: () => void;
  // Mark, remove and reset are the owner's only (personRefusal): the calls here are the browser's (the login, its token and
  // Apache's stamp, on a connection counted as Apache's for the length of the test).
  const h = () => browserHeaders(t);
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  let wasVia: ((r: ViaReq) => boolean) | null = null;

  beforeEach(async () => {
    restoreEdition = setEditionForTests('home');
    restorePoints(t.ctx, { dir: store });
    const f = await loadFeatures(t.ctx, { root: FEATURES });
    expect(f.problems.filter((p) => p.includes('reset-starter'))).toEqual([]);
    app = await buildApp(t.ctx, [restoreRoutes, f.routes]);
    wasVia = setViaApacheForTests(viaTestHeader);
  });
  afterEach(async () => { setViaApacheForTests(wasVia); await stopFeatures(); await app.close(); await restorePoints(t.ctx).idle(); restoreEdition(); });

  it('off (Education off at home): its routes answer the marked 404; the ordinary restore still refuses the starter', async () => {
    expect(featureOn('reset-starter')).toBe(false);
    const r = await app.inject({ method: 'GET', url: `/api/reset-starter?${q({ folder: proj })}`, headers: h() });
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('reset-starter');
    expect((await app.inject({ method: 'POST', url: '/api/reset-starter/mark', headers: h(), payload: { folder: proj } })).json()).toEqual({ error: 'Not found', featureOff: 'reset-starter' });
    write('a.txt', 'starter');
    const s = await restorePoints(t.ctx).markStarter(proj);
    write('a.txt', 'mine');
    const res = await app.inject({ method: 'POST', url: '/api/restore', headers: h(), payload: { folder: proj, id: s.id } });
    expect(res.statusCode).toBe(409);
    expect(read('a.txt')).toBe('mine');
  });

  it('on: mark, look, reset over HTTP; the teacher setting refuses; the CSRF token is needed', async () => {
    await setGroupOn('edu', true);
    write('a.txt', 'starter');
    expect((await app.inject({ method: 'GET', url: `/api/reset-starter?${q({ folder: proj })}` })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: `/api/reset-starter?${q({ folder: proj })}`, headers: h() })).json()).toMatchObject({ starter: null, allowed: true });
    expect((await app.inject({ method: 'POST', url: '/api/reset-starter/mark', headers: { cookie: t.cookie }, payload: { folder: proj } })).statusCode).toBe(403);
    const m = (await app.inject({ method: 'POST', url: '/api/reset-starter/mark', headers: h(), payload: { folder: proj } })).json() as { id: string };
    expect(m.id).toMatch(/^\d+$/);
    expect((await app.inject({ method: 'POST', url: '/api/reset-starter/mark', headers: h(), payload: { folder: proj } })).statusCode).toBe(409);
    write('a.txt', 'mine');
    const info = (await app.inject({ method: 'GET', url: `/api/reset-starter?${q({ folder: proj })}`, headers: h() })).json();
    expect(info).toMatchObject({ enabled: true, starter: { id: m.id, changed: 1 }, allowed: true, aside: RESET_ASIDE, asideBytes: 0 });
    const changes = (await app.inject({ method: 'GET', url: `/api/restore/changes?${q({ folder: proj, id: m.id })}`, headers: h() })).json() as { changes: Change[] };
    // A session-style call (the login and its token, no Apache) can't mark, remove or reset: 403, and nothing changes.
    const session = { cookie: t.cookie, 'x-csrf-token': t.csrf };
    for (const [url, payload] of [
      ['/api/reset-starter/mark', { folder: proj, replace: true }],
      ['/api/reset-starter/remove', { folder: proj, id: m.id }],
      ['/api/reset-starter/reset', { folder: proj, id: m.id, paths: asked(changes.changes) }],
    ] as const) {
      const r = await app.inject({ method: 'POST', url, headers: session, payload });
      expect(r.statusCode, url).toBe(403);
      expect(r.json().error, url).toMatch(/^Only you can change the starter, from your browser\. .*Apache/);
    }
    expect(read('a.txt')).toBe('mine');
    expect((await app.inject({ method: 'GET', url: `/api/reset-starter?${q({ folder: proj })}`, headers: h() })).json()).toMatchObject({ starter: { id: m.id, changed: 1 } });
    // The teacher has turned it off.
    write('.codeworks/assignment.json', JSON.stringify({ allowReset: false }));
    const no = await app.inject({ method: 'POST', url: '/api/reset-starter/reset', headers: h(), payload: { folder: proj, id: m.id, paths: asked(changes.changes) } });
    expect(no.statusCode).toBe(403);
    expect(no.json()).toEqual({ error: TEACHER_OFF });
    expect((await app.inject({ method: 'POST', url: '/api/reset-starter/mark', headers: h(), payload: { folder: proj, replace: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/reset-starter/remove', headers: h(), payload: { folder: proj, id: m.id } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/reset-starter?${q({ folder: proj })}`, headers: h() })).json()).toMatchObject({ allowed: false, allowedWhy: TEACHER_OFF });
    fs.unlinkSync(path.join(proj, '.codeworks/assignment.json'));
    expect((await app.inject({ method: 'POST', url: '/api/reset-starter/reset', headers: h(), payload: { folder: proj, id: m.id } })).statusCode).toBe(400);
    const ok = await app.inject({ method: 'POST', url: '/api/reset-starter/reset', headers: h(), payload: { folder: proj, id: m.id, paths: asked(changes.changes) } });
    expect(ok.json()).toMatchObject({ restored: [{ path: 'a.txt', action: 'written back' }], aside: expect.stringMatching(/^\.codeworks\/reset\//) });
    expect(read('a.txt')).toBe('starter');
    expect((await app.inject({ method: 'GET', url: `/api/reset-starter?${q({ folder: proj })}`, headers: h() })).json()).toMatchObject({ asideBytes: 4 });
    expect((await app.inject({ method: 'POST', url: '/api/reset-starter/remove', headers: h(), payload: { folder: proj, id: m.id } })).json()).toEqual({ removed: m.id });
    expect((await app.inject({ method: 'GET', url: `/api/reset-starter?${q({ folder: proj })}`, headers: h() })).json()).toMatchObject({ starter: null });
    await setGroupOn('edu', false);
  });
});
