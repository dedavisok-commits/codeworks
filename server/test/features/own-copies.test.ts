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
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { PROXY_SECRET } from '../../src/config.js';
import { featureOn, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { ownCopies, ownCopyAt, MAX_SESSION_COPIES, type OwnCopies } from '../../src/features/own-copies/copies.js';
import { copiesRoot as rootInUse, projectKey, setCopiesRoot } from '../../src/features/own-copies/record.js';
import { FolderProbe } from '../../src/lib/folderSafety.js';
import { makePrivateDir } from '../../src/services/sessions.js';
import { workPlace, samePlace } from '../../src/services/folderMates.js';
import { projectOf } from '../../src/lib/normalize.js';
import { ownCopyNote, Sessions } from '../../src/services/sessions.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Own-copy sessions: a copy is a git worktree on its own branch in CodeWorks' own folder (never inside the project,
// never touching the person's checkout); git never runs a program the repository names (filters, merge drivers, signing);
// a copy is trusted only after a disk check; the compare; Merge (clean, refused, already in, a clash undone); Remove (only
// through git, after what was shown, uncommitted work saved, the branch kept unless merged); helpers' copies (a lower cap,
// tidied when empty); folder mates and project names; the start route; the routes' gates; the marked 404 while off.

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
let copiesRoot: string;
let proj: string;
let oc: OwnCopies;
const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' });
const get = (url: string) => app.inject({ method: 'GET', url, headers: auth() });
const post = (url: string, payload: unknown, headers: Record<string, string> = auth()) => app.inject({ method: 'POST', url, headers, payload: payload as object });
const enc = encodeURIComponent;
const copyPath = (p: string, name: string) => path.join(copiesRoot, projectKey(p), name);
const removeNow = async (p: string) => {
  const seen = (await get(`/api/own-copies/removal?copy=${enc(p)}`)).json();
  return post('/api/own-copies/remove', { copy: p, token: seen.token });
};

function newProject(name: string): string {
  const p = path.join(root, name);
  fs.mkdirSync(p, { recursive: true });
  git(p, 'init', '-q');
  write(path.join(p, 'app.js'), 'one\ntwo\nthree\n');
  fs.mkdirSync(path.join(p, 'sub'));
  write(path.join(p, 'sub', 'x.js'), 'x\n');
  git(p, 'add', '.');
  git(p, 'commit', '-qm', 'first');
  return p;
}

beforeAll(async () => {
  for (const k of Object.keys(ENV)) { saved[k] = process.env[k]; process.env[k] = ENV[k as keyof typeof ENV]; }
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwcopies-')));
  root = path.join(tmp, 'www');
  copiesRoot = path.join(tmp, 'copies');
  fs.mkdirSync(root);
  proj = newProject('demo');
  t = makeCtx([root]);
  oc = ownCopies(t.ctx, { root: copiesRoot }); // first, so every route uses this test's folder
  restore = setEditionForTests('home');
  setViaApacheForTests(viaTestHeader);
  const f = await loadFeatures(t.ctx);
  expect(f.problems).toEqual([]);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
});
afterAll(async () => {
  setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); restore(); await app.close(); await t.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

describe('making a copy', () => {
  it('says why a folder can\'t have one: not a repository, no commit, inside a bigger repository, Git LFS', async () => {
    const plain = path.join(root, 'plain');
    fs.mkdirSync(plain);
    expect(await oc.copyProblem(plain)).toMatch(/needs the project to be a git repository/);
    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty);
    git(empty, 'init', '-q');
    expect(await oc.copyProblem(empty)).toMatch(/has none yet/);
    expect(await oc.copyProblem(path.join(proj, 'sub'))).toMatch(/top of its git repository/);
    const lfs = newProject('lfs');
    git(lfs, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f');
    write(path.join(lfs, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
    git(lfs, 'add', '.gitattributes');
    git(lfs, 'commit', '-qm', 'lfs');
    expect(await oc.copyProblem(lfs)).toMatch(/Git LFS/);
    expect(await oc.copyProblem(proj)).toBeNull();
  });

  it('makes a git worktree on its own branch in CodeWorks\' own folder, outside the project, leaving the person\'s checkout as it was', async () => {
    write(path.join(proj, 'notes.txt'), 'not committed\n'); // the person's own unfinished work: untouched
    const before = git(proj, 'status', '--porcelain');
    const exclude = fs.readFileSync(path.join(proj, '.git', 'info', 'exclude'), 'utf8');
    const c = await oc.make(proj);
    expect(c).toMatchObject({ name: 'copy-1', path: copyPath(proj, 'copy-1'), project: proj, branch: 'cw/copy-1', from: 'main' });
    expect(c.path.startsWith(proj)).toBe(false);
    expect(fs.statSync(path.dirname(c.path)).mode & 0o777).toBe(0o700);
    expect(c.base).toBe(git(proj, 'rev-parse', 'HEAD').trim());
    expect(fs.readFileSync(path.join(c.path, 'app.js'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(fs.existsSync(path.join(c.path, 'notes.txt'))).toBe(false);
    expect(git(c.path, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('cw/copy-1');
    expect(git(proj, 'status', '--porcelain')).toBe(before);
    expect(fs.readFileSync(path.join(proj, '.git', 'info', 'exclude'), 'utf8')).toBe(exclude);
    // Its checklist folder stays out of its commits.
    write(path.join(c.path, '.codeworks', 'task-1.md'), '- [ ] a step\n');
    expect(git(c.path, 'status', '--porcelain')).toBe('');
    expect(ownCopyAt(path.join(c.path, 'src'))?.name).toBe('copy-1');
    expect(ownCopyAt(proj)).toBeNull();
    expect((await oc.make(proj)).name).toBe('copy-2');
    await expect(oc.make(proj, { name: 'Bad Name' })).rejects.toThrow(/small letters/);
    await expect(oc.make(proj, { name: 'copy-1' })).rejects.toThrow(/already a copy/);
    expect(await oc.copyProblem(c.path)).toMatch(/is an own copy already/);
    fs.rmSync(path.join(proj, 'notes.txt'));
  });

  it('the folder gates accept a recorded copy (and a folder inside it) as its project\'s, and nothing else in CodeWorks\' folder', () => {
    const c = oc.get(copyPath(proj, 'copy-1'));
    expect(t.ctx.sessions.resolveProjectDir(path.join(c.path, 'sub'))).toBe(path.join(c.path, 'sub'));
    expect(t.ctx.sessions.folderOf(c.path)).toMatchObject({ real: c.path, kind: 'project', project: { path: proj } });
    expect(t.ctx.sessions.startWhy(t.ctx.sessions.folderOf(c.path))).toBeNull();
    const stray = path.join(copiesRoot, projectKey(proj), 'stray');
    fs.mkdirSync(stray);
    expect(() => t.ctx.sessions.resolveProjectDir(stray)).toThrow(/not inside a configured project root/);
    fs.mkdirSync(path.join(c.path, '.ssh'));
    expect(() => t.ctx.sessions.resolveProjectDir(path.join(c.path, '.ssh'))).toThrow(/credentials or configuration/);
    expect(t.ctx.sessions.startWhy(t.ctx.sessions.folderOf(path.join(c.path, 'sub')))).toBeNull();
    fs.rmdirSync(path.join(c.path, '.ssh'));
    fs.rmdirSync(stray);
  });

  it('a copy is its own place for the two-sessions warning, and keeps its project\'s name', () => {
    const c = oc.get(copyPath(proj, 'copy-1'));
    const roots = [root];
    const inCopy = workPlace(path.join(c.path, 'src'), undefined, roots)!;
    expect(inCopy.dir).toBe(c.path);
    expect(samePlace(inCopy, workPlace(path.join(proj, 'lib'), undefined, roots)!)).toBe(false);
    expect(samePlace(inCopy, workPlace(c.path, undefined, roots)!)).toBe(true);
    expect(projectOf(path.join(c.path, 'sub'), roots)).toBe('demo');
  });

  it('tells the copy\'s session where it is and that it separates files only', () => {
    const n = ownCopyNote({ path: '/c/copy-1', project: '/p', branch: 'cw/copy-1' });
    expect(n).toMatch(/your own copy of this project: \/c\/copy-1, a git worktree on branch cw\/copy-1/);
    expect(n).toMatch(/never edit files in \/p itself/);
    expect(n).toMatch(/separates files only/);
  });
});

describe('no program the repository names ever runs', () => {
  it('filters (smudge, clean, process), merge drivers and signing set in the shared config: making, reading, merging and removing run none', async () => {
    const p = newProject('planted');
    const mark = path.join(tmp, 'ran');
    write(path.join(p, '.gitattributes'), '* filter=evil merge=evil\n');
    git(p, 'add', '.');
    git(p, 'commit', '-qm', 'attrs');
    // Planted after: the shared config every checkout reads names programs for each of git's hooks into file contents.
    for (const k of ['smudge', 'clean']) git(p, 'config', `filter.evil.${k}`, `touch ${mark}-${k}; cat`);
    git(p, 'config', 'filter.evil.process', `touch ${mark}-process`);
    git(p, 'config', 'filter.evil.required', 'true');
    git(p, 'config', 'merge.evil.driver', `touch ${mark}-merge`);
    git(p, 'config', 'gpg.program', `touch ${mark}-gpg`);
    git(p, 'config', 'gpg.ssh.program', `touch ${mark}-ssh`);
    git(p, 'config', 'commit.gpgsign', 'true');
    // A merge that checks signatures would run gpg.program on a signed commit; the branch's own merge options ask for it too.
    git(p, 'config', 'merge.verifySignatures', 'true');
    git(p, 'config', 'branch.main.mergeOptions', '--verify-signatures');
    // The test's own git runs, with every one of them emptied.
    const tg = (cwd: string, ...args: string[]) => git(cwd, '-c', 'filter.evil.clean=', '-c', 'filter.evil.smudge=', '-c', 'filter.evil.process=', '-c', 'filter.evil.required=false', '-c', 'merge.evil.driver=', '-c', 'commit.gpgsign=false', ...args);
    const ran = () => fs.readdirSync(tmp).filter((f) => f.startsWith('ran'));
    expect(ran()).toEqual([]);
    const c = await oc.make(p);
    write(path.join(c.path, 'app.js'), 'changed in copy\n');
    expect((await get(`/api/own-copies/compare?copy=${enc(c.path)}`)).json().files).toEqual([{ path: 'app.js', status: 'M' }]);
    await get(`/api/own-copies/diff?copy=${enc(c.path)}&path=app.js`);
    await get(`/api/own-copies?project=${enc(p)}`);
    expect((await removeNow(c.path)).statusCode).toBe(200); // saves the work with add -A and a commit
    expect(ran()).toEqual([]);
    // A merge with a clash and one without.
    const c2 = await oc.make(p);
    write(path.join(c2.path, 'app.js'), 'copy side\n');
    tg(c2.path, 'commit', '-qam', 'copy');
    // On top, a commit that carries a (fake) signature: checking it would run the planted program.
    const head = tg(c2.path, 'rev-parse', 'HEAD').trim();
    const tree = tg(c2.path, 'rev-parse', 'HEAD^{tree}').trim();
    const sig = ['-----BEGIN PGP SIGNATURE-----', '', 'iQEzBAABCAAdFiEEfakefakefakefakefakefakefakefakeFAKE', '=fake', '-----END PGP SIGNATURE-----'];
    const body = [`tree ${tree}`, `parent ${head}`, 'author T <t@t> 1700000000 +0000', 'committer T <t@t> 1700000000 +0000', `gpgsig ${sig[0]}`, ...sig.slice(1).map((l) => ` ${l}`), '', 'signed', ''].join('\n');
    const signedFile = path.join(tmp, 'signed-commit');
    fs.writeFileSync(signedFile, body);
    const signed = tg(c2.path, 'hash-object', '-t', 'commit', '-w', signedFile).trim();
    tg(c2.path, 'update-ref', 'refs/heads/' + c2.branch, signed);
    write(path.join(p, 'app.js'), 'project side\n');
    tg(p, 'commit', '-qam', 'project');
    await post('/api/own-copies/merge', { copy: c2.path });
    expect(ran()).toEqual([]);
    expect(tg(p, 'status', '--porcelain')).toBe('');
  });
});

describe('the copies folder', () => {
  it('a clean install\'s copies folder in the home folder is not a locked private folder (a 0700 dot-folder there would be)', () => {
    const home = path.join(tmp, 'home-clean');
    fs.mkdirSync(home);
    const probe = new FolderProbe({ home });
    const copy = makePrivateDir(path.join(home, 'codeworks-copies', projectKey('/x/proj'), 'copy-1'));
    expect(probe.lockedWhy(copy)).toBeNull();
    const dotted = makePrivateDir(path.join(home, '.codeworks-restore-copies', 'k', 'copy-1'));
    expect(probe.lockedWhy(dotted)).not.toBeNull();
  });

  it('resolveProjectDir takes a recorded copy only inside the copies folder in use, and only while it is a checkout of its project', async () => {
    const c = await oc.make(proj);
    expect(t.ctx.sessions.resolveProjectDir(c.path)).toBe(c.path);
    const was = rootInUse()!;
    setCopiesRoot(path.join(tmp, 'elsewhere'));
    try { expect(() => t.ctx.sessions.resolveProjectDir(c.path)).toThrow(/not inside a configured project root/); } finally { setCopiesRoot(was); }
    const dot = path.join(c.path, '.git');
    const text = fs.readFileSync(dot, 'utf8');
    fs.writeFileSync(dot, `gitdir: ${path.join(tmp, 'other-repo', '.git')}\n`);
    try { expect(() => t.ctx.sessions.resolveProjectDir(c.path)).toThrow(/no longer a checkout/); } finally { fs.writeFileSync(dot, text); }
    expect((await removeNow(c.path)).statusCode).toBe(200);
  });
});

describe('a copy is trusted only after a disk check', () => {
  it('a link swapped in for the copy\'s folder, or a folder that is no checkout of the project, is refused and left alone', async () => {
    const c = await oc.make(proj);
    const aside = path.join(tmp, 'aside');
    fs.renameSync(c.path, aside);
    fs.symlinkSync(path.join(proj, 'sub'), c.path);
    const r = await get(`/api/own-copies/compare?copy=${enc(c.path)}`);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/isn't the one CodeWorks made/);
    expect((await post('/api/own-copies/remove', { copy: c.path, token: 'x' })).statusCode).toBe(409);
    expect(fs.existsSync(path.join(proj, 'sub', 'x.js'))).toBe(true);
    fs.unlinkSync(c.path);
    // A plain folder of the right name that isn't a checkout of the project's repository.
    fs.mkdirSync(c.path);
    git(c.path, 'init', '-q');
    expect((await get(`/api/own-copies/compare?copy=${enc(c.path)}`)).json().error).toMatch(/no longer a checkout/);
    fs.rmSync(c.path, { recursive: true });
    fs.renameSync(aside, c.path);
    expect((await get(`/api/own-copies/compare?copy=${enc(c.path)}`)).statusCode).toBe(200);
    expect((await removeNow(c.path)).statusCode).toBe(200);
  });
});

describe('compare, merge and remove', () => {
  it('compares the copy with where it started: its commits and the work not committed yet', async () => {
    const c = oc.get(copyPath(proj, 'copy-1'));
    write(path.join(c.path, 'app.js'), 'one\nTWO\nthree\n');
    git(c.path, 'commit', '-qam', 'change two');
    write(path.join(c.path, 'new.js'), 'new\n');
    const r = (await get(`/api/own-copies/compare?copy=${enc(c.path)}`)).json();
    expect(r.copy).toMatchObject({ name: 'copy-1', exists: true, commits: 1, uncommitted: 1, sessions: [], projectSessions: [] });
    expect(r.files).toEqual([{ path: 'app.js', status: 'M' }, { path: 'new.js', status: '?' }]);
    const d = (await get(`/api/own-copies/diff?copy=${enc(c.path)}&path=app.js`)).json();
    expect(d).toEqual({ original: 'one\ntwo\nthree\n', modified: 'one\nTWO\nthree\n', binary: false, tooLarge: false });
    expect((await get(`/api/own-copies/diff?copy=${enc(c.path)}&path=${enc('../x')}`)).statusCode).toBe(400);
    expect((await get(`/api/own-copies/compare?copy=${enc(proj)}`)).statusCode).toBe(404);
  });

  it('merges only commits, into the project\'s branch, refusing while either side has uncommitted work', async () => {
    const c = oc.get(copyPath(proj, 'copy-1'));
    const m1 = await post('/api/own-copies/merge', { copy: c.path });
    expect(m1.statusCode).toBe(409);
    expect(m1.json().error).toMatch(/1 file not committed yet/);
    git(c.path, 'add', '.');
    git(c.path, 'commit', '-qm', 'add new');
    write(path.join(proj, 'app.js'), 'dirty\n');
    expect((await post('/api/own-copies/merge', { copy: c.path })).json().error).toMatch(/project folder has 1 changed file not committed on main/);
    git(proj, 'checkout', '-q', '--', 'app.js');
    expect((await get(`/api/own-copies/compare?copy=${enc(c.path)}`)).json().copy).toMatchObject({ commits: 2, toMerge: 2 });
    const m3 = await post('/api/own-copies/merge', { copy: c.path });
    expect(m3.json()).toMatchObject({ merged: true, into: 'main' });
    expect(fs.readFileSync(path.join(proj, 'app.js'), 'utf8')).toBe('one\nTWO\nthree\n');
    expect(git(proj, 'log', '-1', '--format=%s').trim()).toBe('Merge own copy copy-1 (cw/copy-1) into main');
    expect((await post('/api/own-copies/merge', { copy: c.path })).json()).toMatchObject({ merged: false, already: true });
    // Merged: its commits since it was made stay counted, but none is left to merge into the project.
    expect((await get(`/api/own-copies/compare?copy=${enc(c.path)}`)).json().copy).toMatchObject({ commits: 2, toMerge: 0 });
  });

  it('a clash is undone at once and listed; the project is as it was', async () => {
    const c = oc.get(copyPath(proj, 'copy-2'));
    write(path.join(c.path, 'app.js'), 'one\nthe copy\nthree\n');
    git(c.path, 'commit', '-qam', 'copy edit');
    const head = git(proj, 'rev-parse', 'HEAD').trim();
    expect((await post('/api/own-copies/merge', { copy: c.path })).json()).toMatchObject({ merged: false, into: 'main', conflict: ['app.js'] });
    expect(git(proj, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(git(proj, 'status', '--porcelain')).toBe('');
  });

  it('remove: shows what goes, refuses what it was not shown and a running session, saves uncommitted work, keeps an unmerged branch', async () => {
    const c = oc.get(copyPath(proj, 'copy-2'));
    write(path.join(c.path, 'wip.js'), 'half done\n');
    fs.mkdirSync(path.join(c.path, 'node_modules'));
    write(path.join(c.path, '.gitignore'), 'node_modules/\n');
    const seen = (await get(`/api/own-copies/removal?copy=${enc(c.path)}`)).json();
    expect(seen).toMatchObject({ folder: c.path, uncommitted: ['?? .gitignore', '?? wip.js'], branch: 'cw/copy-2', keepBranch: true, into: 'main', ignored: ['node_modules/'], ignoredCount: 1, sessions: [] });
    // Something changed since the person looked (the same counts, other files): nothing is removed.
    fs.renameSync(path.join(c.path, 'wip.js'), path.join(c.path, 'wip2.js'));
    expect((await post('/api/own-copies/remove', { copy: c.path, token: seen.token })).statusCode).toBe(409);
    fs.renameSync(path.join(c.path, 'wip2.js'), path.join(c.path, 'wip.js'));
    const sid = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: c.path } });
    t.ctx.sessions.get(sid)!.status = 'idle';
    expect((await post('/api/own-copies/remove', { copy: c.path, token: seen.token })).json().error).toMatch(/still running in this copy/);
    t.ctx.sessions.get(sid)!.status = 'done';
    const r = await post('/api/own-copies/remove', { copy: c.path, token: seen.token });
    expect(r.json()).toMatchObject({ removed: true, keptBranch: 'cw-kept/copy-2' });
    expect(fs.existsSync(c.path)).toBe(false);
    expect(git(proj, 'show', 'cw-kept/copy-2:wip.js')).toBe('half done\n');
    expect(ownCopyAt(c.path)).toBeNull();
  });

  it('a merged copy goes with its branch', async () => {
    const c = oc.get(copyPath(proj, 'copy-1'));
    const r = (await removeNow(c.path)).json();
    expect(r).toMatchObject({ removed: true, keptBranch: null, savedCommit: null });
    expect(git(proj, 'branch', '--list', 'cw/copy-1').trim()).toBe('');
  });
});

describe('copies a Claude session asks for', () => {
  it('have a lower cap, and one that holds nothing new is taken back once no session runs in it; one with work stays', async () => {
    const p = newProject('helpers');
    const made = [];
    for (let i = 0; i < MAX_SESSION_COPIES; i++) {
      const c = await oc.make(p, { bySession: true });
      write(path.join(c.path, 'work.js'), 'kept\n'); // each holds work, so none is tidied away
      made.push(c);
    }
    await expect(oc.make(p, { bySession: true })).rejects.toThrow(new RegExp(`made ${MAX_SESSION_COPIES} own copies`));
    for (const c of made) oc.started(c.path); // their session starts are over (here with no session)
    fs.rmSync(path.join(made[0].path, 'work.js'));
    await oc.tidy(p);
    expect(fs.existsSync(made[0].path)).toBe(false);
    expect(fs.existsSync(made[1].path)).toBe(true);
    expect(oc.ofProject(p).map((c) => c.name).sort()).toEqual([made[1].name, made[2].name].sort());
    expect((await oc.make(p)).name).toBe('copy-1'); // the person's own: not held to the helpers' cap
  });
  it('when git can\'t say what is uncommitted, the tidy-up keeps the copy and Remove removes nothing', async () => {
    const p = newProject('unreadable');
    const c = await oc.make(p, { bySession: true });
    oc.started(c.path);
    write(path.join(c.path, 'work.js'), 'only here, not committed\n');
    const index = path.resolve(c.path, git(c.path, 'rev-parse', '--git-path', 'index').trim());
    fs.writeFileSync(index, 'not an index'); // git status now fails (exit 128) and prints nothing
    await oc.tidy(p);
    expect(fs.readFileSync(path.join(c.path, 'work.js'), 'utf8')).toBe('only here, not committed\n');
    expect(oc.ofProject(p).map((x) => x.name)).toEqual([c.name]);
    const r = await removeNow(c.path);
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    expect(fs.existsSync(path.join(c.path, 'work.js'))).toBe(true);
    // A Remove past the preview (a token made before git failed) refuses too, and saves nothing as a commit.
    await expect(oc.remove({ ...oc.get(c.path), exists: true })).rejects.toThrow(/git status failed/);
    expect(fs.existsSync(path.join(c.path, 'work.js'))).toBe(true);
  });
  it('a copy whose session is still starting is never taken back by another make', async () => {
    const p = newProject('starting');
    const a = await oc.make(p, { bySession: true }); // its session start has not finished: no session lists it yet
    const b = await oc.make(p, { bySession: true }); // runs tidy()
    expect(fs.existsSync(a.path)).toBe(true);
    expect(oc.ofProject(p).map((c) => c.name).sort()).toEqual([a.name, b.name].sort());
    oc.started(a.path); oc.started(b.path); // both starts are over (here with no session): now they are tidied as usual
    await oc.tidy(p);
    expect(oc.ofProject(p)).toEqual([]);
  });
});

describe('a copy left unrecorded (CodeWorks restarted while making it)', () => {
  it('one that holds nothing new is taken back; one with a commit is recorded so the Own copy tab shows it', async () => {
    const p = newProject('orphans');
    const holder = makePrivateDir(path.dirname(copyPath(p, 'copy-1')));
    const base = git(p, 'rev-parse', 'HEAD').trim();
    git(p, 'worktree', 'add', '-q', '-b', 'cw/copy-1', '--', path.join(holder, 'copy-1'), base); // git finished, the record never got written
    git(p, 'worktree', 'add', '-q', '-b', 'cw/copy-2', '--', path.join(holder, 'copy-2'), base);
    write(path.join(holder, 'copy-2', 'more.js'), 'more\n');
    git(path.join(holder, 'copy-2'), 'add', '.');
    git(path.join(holder, 'copy-2'), 'commit', '-qm', 'work in the copy');
    expect(oc.ofProject(p)).toEqual([]);
    const c = await oc.make(p);
    expect(c.name).toBe('copy-1'); // the empty leftover was taken back, so its name is free again
    expect(git(p, 'branch', '--list', 'cw/copy-*').split('\n').map((x) => x.replace(/^[*+ ]+/, '').trim()).filter(Boolean).sort()).toEqual(['cw/copy-1', 'cw/copy-2']);
    const kept = oc.ofProject(p).find((x) => x.name === 'copy-2');
    expect(kept).toMatchObject({ path: path.join(holder, 'copy-2'), project: p, branch: 'cw/copy-2', base });
    expect((await oc.state(kept!)).commits).toBe(1);
  });

  it('one with ignored files (a .env, node_modules) is recorded, never taken back, so those files stay; CodeWorks\' own .codeworks/.gitignore alone still counts as nothing', async () => {
    const p = newProject('orphans-ignored');
    write(path.join(p, '.gitignore'), '.env\nnode_modules/\n');
    git(p, 'add', '.gitignore');
    git(p, 'commit', '-qm', 'ignore files');
    const holder = makePrivateDir(path.dirname(copyPath(p, 'copy-1')));
    const base = git(p, 'rev-parse', 'HEAD').trim();
    const one = path.join(holder, 'copy-1');
    const two = path.join(holder, 'copy-2');
    git(p, 'worktree', 'add', '-q', '-b', 'cw/copy-1', '--', one, base);
    git(p, 'worktree', 'add', '-q', '-b', 'cw/copy-2', '--', two, base);
    write(path.join(one, '.env'), 'SECRET=1\n');
    write(path.join(one, 'node_modules', 'x', 'index.js'), 'x\n');
    // What a restart right after the copy's .codeworks/.gitignore was written leaves (ignoreOwnFiles' exact text).
    write(path.join(two, '.codeworks', '.gitignore'), "# CodeWorks: this own copy's step checklist and uploads stay out of git\n*\n");
    expect(git(one, 'status', '--porcelain')).toBe(''); // git status alone says it is clean
    const c = await oc.make(p);
    expect(c.name).toBe('copy-2'); // copy-2 held only CodeWorks' own file and was taken back; copy-1 keeps its name
    expect(fs.readFileSync(path.join(one, '.env'), 'utf8')).toBe('SECRET=1\n');
    expect(fs.existsSync(path.join(one, 'node_modules', 'x', 'index.js'))).toBe(true);
    expect(oc.ofProject(p).find((x) => x.name === 'copy-1')).toMatchObject({ path: one, project: p, branch: 'cw/copy-1', base });
  });

  it('one with edits git is told not to look at (assume-unchanged, skip-worktree) is recorded, never taken back', async () => {
    const p = newProject('orphans-hidden');
    const holder = makePrivateDir(path.dirname(copyPath(p, 'copy-1')));
    const base = git(p, 'rev-parse', 'HEAD').trim();
    const one = path.join(holder, 'copy-1');
    const two = path.join(holder, 'copy-2');
    git(p, 'worktree', 'add', '-q', '-b', 'cw/copy-1', '--', one, base);
    git(p, 'worktree', 'add', '-q', '-b', 'cw/copy-2', '--', two, base);
    git(one, 'update-index', '--assume-unchanged', 'app.js');
    write(path.join(one, 'app.js'), 'edited under assume-unchanged\n');
    git(two, 'update-index', '--skip-worktree', 'app.js');
    write(path.join(two, 'app.js'), 'edited under skip-worktree\n');
    expect(git(one, 'status', '--porcelain') + git(two, 'status', '--porcelain')).toBe(''); // status shows neither edit
    const c = await oc.make(p);
    expect(c.name).toBe('copy-3');
    expect(fs.readFileSync(path.join(one, 'app.js'), 'utf8')).toBe('edited under assume-unchanged\n');
    expect(fs.readFileSync(path.join(two, 'app.js'), 'utf8')).toBe('edited under skip-worktree\n');
    expect(oc.ofProject(p).map((x) => x.name).sort()).toEqual(['copy-1', 'copy-2', 'copy-3']);
  });

  it('one whose project has a submodule entry is recorded, never taken back, so files in its never-filled folder stay', async () => {
    const p = newProject('orphans-submodule');
    git(p, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor`);
    git(p, 'commit', '-qm', 'a submodule entry');
    const holder = makePrivateDir(path.dirname(copyPath(p, 'copy-1')));
    const base = git(p, 'rev-parse', 'HEAD').trim();
    const one = path.join(holder, 'copy-1');
    git(p, 'worktree', 'add', '-q', '-b', 'cw/copy-1', '--', one, base);
    write(path.join(one, 'vendor', 'notes.txt'), 'work put in the submodule folder\n');
    expect(git(one, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none')).toBe(''); // status shows nothing
    expect(git(one, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory')).toBe(''); // nor does the ignored list
    const c = await oc.make(p);
    expect(c.name).toBe('copy-2');
    expect(fs.readFileSync(path.join(one, 'vendor', 'notes.txt'), 'utf8')).toBe('work put in the submodule folder\n');
    expect(oc.ofProject(p).some((x) => x.path === one)).toBe(true);
  });

  it('one being made right now (git made the folder, the record is not written yet) is left alone by another make()', async () => {
    const p = newProject('orphans-making');
    const holder = makePrivateDir(path.dirname(copyPath(p, 'copy-1')));
    const base = git(p, 'rev-parse', 'HEAD').trim();
    const mid = path.join(holder, 'copy-1');
    git(p, 'worktree', 'add', '-q', '-b', 'cw/copy-1', '--', mid, base);
    const making = (oc as unknown as { making: Set<string> }).making;
    making.add(mid);
    try {
      const c = await oc.make(p);
      expect(c.name).toBe('copy-2');
      expect(fs.existsSync(mid)).toBe(true); // not taken back
      expect(oc.ofProject(p).some((x) => x.path === mid)).toBe(false); // nor recorded under the maker's feet
    } finally { making.delete(mid); }
  });
});

describe('the routes', () => {
  it('is on at home', () => { expect(featureOn('own-copies')).toBe(true); });

  it('New session\'s check says yes or why not; the list shows each copy', async () => {
    expect((await get(`/api/own-copies/check?folder=${enc(proj)}`)).json()).toEqual({ ok: true, project: proj });
    expect((await get(`/api/own-copies/check?folder=${enc(path.join(proj, 'sub'))}`)).json()).toEqual({ ok: true, project: proj });
    expect((await get(`/api/own-copies/check?folder=${enc(path.join(root, 'plain'))}`)).json().ok).toBe(false);
    expect((await get(`/api/own-copies/check?folder=${enc(tmp)}`)).json()).toMatchObject({ ok: false, why: expect.stringMatching(/project folders/) });
  });

  it('the start makes a copy and starts the session in it (a folder of the project in the same folder of the copy); a failed start takes it back', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-demo-9', sessionId: 'x' });
    try {
      const r = await post('/api/sessions', { project: path.join(proj, 'sub'), model: 'opus', parts: { 'own-copies': { copy: true }, other: { a: 1 } } });
      expect(r.statusCode).toBe(200);
      const o = start.mock.calls[0][0];
      expect(o.ownCopy).toMatchObject({ branch: expect.stringMatching(/^cw\/copy-\d+$/), project: proj });
      expect(o.project).toBe(path.join(o.ownCopy!.path, 'sub'));
      expect(o.parts).toEqual({ other: { a: 1 } });
      expect((await post('/api/sessions', { project: proj, coordinator: true, parts: { 'own-copies': { copy: true } } })).json().error).toMatch(/coordinator/);
      expect((await post('/api/sessions', { project: proj, resume: crypto.randomUUID(), parts: { 'own-copies': { copy: true } } })).json().error).toMatch(/new session/);
      const before = oc.ofProject(proj).length;
      start.mockRejectedValueOnce(Object.assign(new Error('tmux said no'), { statusCode: 400 }));
      expect((await post('/api/sessions', { project: proj, parts: { 'own-copies': { copy: true } } })).statusCode).toBe(400);
      expect(oc.ofProject(proj).length).toBe(before);
      start.mockClear();
      await post('/api/sessions', { project: proj });
      expect(start.mock.calls[0][0].project).toBe(proj);
      expect(start.mock.calls[0][0].ownCopy).toBeUndefined();
    } finally { start.mockRestore(); }
  });

  it('a helper\'s copy is kept while its session is still starting, even when another helper start makes a copy meanwhile', async () => {
    const p = newProject('racers');
    let let_go: (v: { tmux: string; sessionId: string }) => void = () => undefined;
    const start = vi.spyOn(t.ctx.sessions, 'start').mockImplementation(() => new Promise((r) => { let_go = r; }));
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'x' }));
    try {
      const first = post('/api/sessions', { project: p, parts: { 'own-copies': { copy: true } } });
      for (let i = 0; i < 200 && !start.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 25));
      const a = start.mock.calls[0][0].ownCopy!;
      const b = await oc.make(p, { bySession: true }); // another helper's start: its make() tidies the project's helper copies
      expect(b.path).not.toBe(a.path); // were a's copy taken back, b would get its free name and folder
      expect(fs.existsSync(a.path)).toBe(true);
      expect(oc.ofProject(p).map((c) => c.path).sort()).toEqual([a.path, b.path].sort());
      oc.started(b.path);
      let_go({ tmux: 'cw-racers-1', sessionId: 'y' });
      expect((await first).statusCode).toBe(200);
      await oc.tidy(p); // the start is over; no session runs in it here, and it holds nothing: taken back as usual
      expect(fs.existsSync(a.path)).toBe(false);
    } finally { setCallingPane(null); start.mockRestore(); }
  });

  it('a session started in a recorded copy is marked with it', async () => {
    const c = oc.ofProject(proj)[0];
    const sid = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: path.join(c.path, 'sub') } });
    expect(t.ctx.sessions.get(sid)?.ownCopy).toMatchObject({ name: c.name, path: c.path, branch: c.branch });
  });

  it('only the person merges or removes: a Claude session and a call without the token are refused', async () => {
    const c = oc.ofProject(proj)[0];
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'x' }));
    try {
      const r = await post('/api/own-copies/merge', { copy: c.path });
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toMatch(/^Only you can merge an own copy\. .*Claude session/);
      expect((await post('/api/own-copies/remove', { copy: c.path, token: 'x' })).statusCode).toBe(403);
    } finally { setCallingPane(null); }
    expect((await post('/api/own-copies/merge', { copy: c.path }, { cookie: t.cookie, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' })).statusCode).toBe(403);
    expect(fs.existsSync(c.path)).toBe(true);
  });

  it('off: the marked 404, no copy is made by a start, and copies made before stay', async () => {
    const c = oc.ofProject(proj)[0];
    expect((await setFeature(app, t, 'own-copies', false)).statusCode).toBe(200);
    try {
      const off = await get(`/api/own-copies?project=${enc(proj)}`);
      expect(off.statusCode).toBe(404);
      expect(off.headers['x-codeworks-feature-off']).toBe('own-copies');
      const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-demo-9', sessionId: 'x' });
      try {
        await post('/api/sessions', { project: proj, parts: { 'own-copies': { copy: true } } });
        expect(start.mock.calls[0][0].project).toBe(proj);
      } finally { start.mockRestore(); }
      expect(fs.existsSync(c.path)).toBe(true);
      expect(ownCopyAt(c.path)?.name).toBe(c.name);
    } finally { expect((await setFeature(app, t, 'own-copies', true)).statusCode).toBe(200); }
  });
});

describe('a session start in an own copy', () => {
  it('starts in the copy, keeps its checklist there, is told where it is, and takes its project\'s name', async () => {
    const copy = oc.ofProject(proj)[0];
    const argvs: Array<{ cwd: string; argv: string[] }> = [];
    const tmux = { nextName: async () => 'cw-demo-40', create: async (_n: string, cwd: string, argv: string[]) => { argvs.push({ cwd, argv }); }, kill: async () => undefined };
    const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, t.ctx.kv, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => ({ projectRoots: [root], allowBypass: false }) } as never);
    const r = await s.start({ project: copy.path, ownCopy: copy });
    expect(argvs[0].cwd).toBe(copy.path);
    expect(argvs[0].argv[argvs[0].argv.indexOf('--append-system-prompt') + 1]).toContain('You work in your own copy of this project');
    const v = s.get(r.sessionId)!;
    expect(v.taskFile).toBe(path.join(copy.path, '.codeworks', `task-${r.sessionId.slice(0, 8)}.md`));
    expect(v.project).toBe('demo');
    expect(v.ownCopy).toMatchObject({ path: copy.path });
  });
});
