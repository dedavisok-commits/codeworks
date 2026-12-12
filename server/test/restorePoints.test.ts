import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { makeCtx, type TestCtx } from './testctx.js';
import { buildApp } from '../src/app.js';
import restoreRoutes from '../src/routes/restore.js';
import { RestorePoints, MAX_FILE, cleanRel, restorePoints, NOT_RECORDED_NOW, NOT_RECORDED_THEN, INSIDE_REPO } from '../src/services/restorePoints.js';
import { HOOK_TOKEN, PROXY_SECRET } from '../src/config.js';
import { browserHeaders, viaTestHeader } from './helpers/featureSwitch.js';
import { setViaApacheForTests } from '../src/lib/viaApache.js';
import type { CwEvent } from '../src/lib/events.js';
import type { SessionView } from '../src/lib/state.js';
import { setRetentionSource } from '../src/lib/retention.js';
import { profile } from '../src/profile/index.js';

// Restore points for project folders (services/restorePoints.ts). Everything here is in throwaway temp folders: a project
// root, its projects, and the restore repositories; never ~ or the live ~/.codeworks.

let t: TestCtx;
let tmp: string;
let root: string;
let proj: string;
let store: string;
/** Moves the service's clock ahead of real time (the 48-hour tests); file times stay real. */
let shift: number;
let rp: RestorePoints;

const write = (rel: string, text: string | Buffer, base = proj) => { const f = path.join(base, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const read = (rel: string, base = proj) => fs.readFileSync(path.join(base, rel), 'utf8');
const exists = (rel: string, base = proj) => fs.existsSync(path.join(base, rel));
/** Plain git, outside CodeWorks' code, for setting up and checking the project's own repository. */
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
  cwd, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0' },
});
/** The files a point recorded. */
const filesAt = (id: string, real = fs.realpathSync(proj)) => git(tmp, `--git-dir=${rp.repoOf(real)}`, 'ls-tree', '-r', '--name-only', `refs/points/${id}`).split('\n').filter(Boolean).sort();
const takeOk = async (text = 'by hand') => {
  const r = await rp.take(fs.realpathSync(proj), { reason: 'manual', text });
  if (!('id' in r)) throw new Error(`no point: ${r.skipped}`);
  return r;
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrestore-')));
  root = path.join(tmp, 'www');
  proj = path.join(root, 'demo');
  store = path.join(tmp, 'store');
  fs.mkdirSync(proj, { recursive: true });
  t = makeCtx([root]);
  shift = 0;
  rp = new RestorePoints(t.ctx, { dir: store, clock: () => Date.now() + shift });
});
afterEach(async () => { rp.stop(); await rp.idle(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('taking points', () => {
  it('records the files, skips a point when nothing changed, and records again after a change', async () => {
    write('index.php', '<?php echo 1;');
    write('lib/a.txt', 'a');
    const first = await takeOk();
    expect(filesAt(first.id)).toEqual(['index.php', 'lib/a.txt']);
    expect(await rp.take(proj, { reason: 'manual', text: 'again' })).toEqual({ skipped: 'Nothing changed since the last point.', unchanged: true });
    write('index.php', '<?php echo 2;');
    const second = await takeOk();
    expect(second.id).not.toBe(first.id);
    // With the switch off the list doesn't work out what differs (that would record the files); with it on, it does.
    expect((await rp.list(proj)).points.map((p) => p.changed)).toEqual([null, null]);
    rp.setEnabled(proj, true);
    const list = await rp.list(proj);
    expect(list.points.map((p) => p.id)).toEqual([second.id, first.id]);
    expect(list.points.map((p) => p.changed)).toEqual([0, 1]);
  });

  it('leaves out .codeworks, node_modules, what .gitignore ignores, files over 5 MB, and dist/ only without a .gitignore', async () => {
    write('keep.txt', 'k');
    write('.codeworks/task-1.md', '- [ ] x');
    write('node_modules/pkg/index.js', 'x');
    write('sub/node_modules/pkg/index.js', 'x');
    write('dist/app.js', 'built');
    write('big.bin', Buffer.alloc(MAX_FILE + 1, 1));
    write('small.bin', Buffer.alloc(1024, 1));
    const a = await takeOk();
    expect(filesAt(a.id)).toEqual(['keep.txt', 'small.bin']);
    // With a .gitignore the project's own rules decide: dist/ is recorded unless it says otherwise; secret.env is ignored.
    write('.gitignore', 'secret.env\n');
    write('secret.env', 'TOKEN=1');
    const b = await takeOk();
    expect(filesAt(b.id)).toEqual(['.gitignore', 'dist/app.js', 'keep.txt', 'small.bin']);
    // A file that was recorded and then grew past 5 MB, or became ignored, is left out of later points.
    write('small.bin', Buffer.alloc(MAX_FILE + 10, 2));
    write('.gitignore', 'secret.env\ndist/\n');
    const c = await takeOk();
    expect(filesAt(c.id)).toEqual(['.gitignore', 'keep.txt']);
  });

  it('skips a point that would store over 200 MB of new files, and lists the skip with why', async () => {
    // Sparse files: 41 × 5 MB counts as 205 MB without using the disk (they are never stored: the point is skipped first).
    for (let i = 0; i < 41; i++) { const f = path.join(proj, `part${i}.dat`); fs.writeFileSync(f, ''); fs.truncateSync(f, MAX_FILE); }
    const r = await rp.take(proj, { reason: 'prompt', text: 'make a mess' });
    expect('skipped' in r && r.skipped).toMatch(/Skipped: it would have stored 205 MB/);
    const list = await rp.list(proj);
    expect(list.points).toHaveLength(1);
    expect(list.points[0]).toMatchObject({ reason: 'prompt', text: 'make a mess', changed: null });
    expect(list.points[0].skipped).toMatch(/limit is 200 MB/);
  });

  it('keeps points 48 hours', async () => {
    write('a.txt', '1');
    const old = await takeOk();
    shift += 47 * 3600_000;
    write('a.txt', '2');
    const mid = await takeOk();
    expect((await rp.list(proj)).points.map((p) => p.id)).toEqual([mid.id, old.id]);
    shift += 2 * 3600_000; // the first is now 49 hours old
    expect((await rp.list(proj)).points.map((p) => p.id)).toEqual([mid.id]);
    shift += 48 * 3600_000;
    await rp.pruneAll();
    // Switched off and nothing left: the repository itself goes.
    expect(fs.existsSync(rp.repoOf(fs.realpathSync(proj)))).toBe(false);
  });

  it('a shorter keeping time (Data and retention) prunes ordinary points sooner; the starter stays pinned', async () => {
    write('a.txt', 'starter');
    const s = await rp.markStarter(proj);
    write('a.txt', '1');
    const old = await takeOk();
    setRetentionSource(() => ({ restoreHours: 2 }));
    try {
      shift += 3 * 3600_000;
      await rp.pruneAll();
      await rp.idle();
      const left = (await rp.list(proj)).points.map((p) => p.id);
      expect(left).not.toContain(old.id);
      expect((await rp.starterInfo(proj)).starter).toMatchObject({ id: s.id });
    } finally { setRetentionSource(null); }
  });

  it("never touches the project's own git repository: HEAD, index, staging, refs and config stay exactly as they were", async () => {
    git(proj, 'init', '-q');
    write('a.txt', 'one');
    write('b.txt', 'b');
    git(proj, 'add', '.');
    git(proj, 'commit', '-q', '-m', 'first');
    git(proj, 'branch', 'side');
    write('a.txt', 'two');
    git(proj, 'add', 'a.txt'); // staged
    write('b.txt', 'b changed'); // not staged
    write('new.txt', 'untracked');
    const look = () => ({
      head: git(proj, 'rev-parse', 'HEAD'),
      status: git(proj, 'status', '--porcelain=v1', '-uall'),
      staged: git(proj, 'diff', '--cached'),
      refs: git(proj, 'for-each-ref'),
      files: ['index', 'config', 'HEAD'].map((f) => crypto.createHash('sha1').update(fs.readFileSync(path.join(proj, '.git', f))).digest('hex')),
      gitTree: fs.readdirSync(path.join(proj, '.git'), { recursive: true }).map(String).sort(),
    });
    const before = look();
    t.ctx.kv.set('restorePoints', { [fs.realpathSync(proj)]: true });
    const p = await takeOk();
    expect(filesAt(p.id)).toEqual(['a.txt', 'b.txt', 'new.txt']); // the files on disk, never the project's staging
    write('b.txt', 'b changed again');
    // Put the staged/unstaged states back to what they were for the check: restoring b.txt only rewrites the file.
    const res = await rp.restore(proj, p.id, ['b.txt']);
    expect(res.restored).toEqual([{ path: 'b.txt', action: 'written back' }]);
    await rp.list(proj);
    expect(look()).toEqual(before);
  });
});

describe('the triggers', () => {
  const real = () => fs.realpathSync(proj);

  it('a prompt takes a point (masked, cut to 300 characters) only when the switch is on', async () => {
    write('a.txt', 'x');
    await rp.onPrompt({ session_id: 'S1', cwd: proj, prompt: 'nothing yet' });
    expect((await rp.list(proj)).points).toHaveLength(0);
    rp.setEnabled(proj, true);
    const key = 'sk-' + 'A'.repeat(30);
    await rp.onPrompt({ session_id: 'S1', cwd: path.join(proj, 'sub-does-not-matter'), prompt: `fix it with ${key} ${'y'.repeat(400)}` });
    await rp.onPrompt({ session_id: 'S1', cwd: proj, prompt: `fix it with ${key}` });
    const pts = (await rp.list(proj)).points;
    expect(pts).toHaveLength(1);
    expect(pts[0].reason).toBe('prompt');
    expect(pts[0].text).not.toContain(key);
    expect(pts[0].text).toContain('fix it with ••••');
    // A background job's report isn't a prompt.
    write('a.txt', 'changed');
    await rp.onPrompt({ session_id: 'S1', cwd: proj, prompt: '<task-notification><status>done</status></task-notification>' });
    expect((await rp.list(proj)).points).toHaveLength(1);
  });

  it('a newly ticked step of the session checklist takes a point with the step as its text', async () => {
    rp.setEnabled(proj, true);
    const taskFile = write('.codeworks/task-abc.md', '- [ ] Build the page\n- [ ] Test it\n');
    const view = { id: 'S2', cwd: proj, taskFile } as unknown as SessionView;
    t.ctx.sessions.get = ((id: string) => (id === 'S2' ? view : undefined)) as typeof t.ctx.sessions.get;
    const ev = { session_id: 'S2', kind: 'post_tool_use', ts: Date.now() } as unknown as CwEvent;
    write('page.php', 'v1');
    await rp.onEvent(ev); // first look: notes what is ticked
    expect((await rp.list(proj)).points).toHaveLength(0);
    write('.codeworks/task-abc.md', '- [x] Build the page\n- [ ] Test it\n');
    fs.utimesSync(taskFile, new Date(), new Date(Date.now() + 5000));
    await rp.onEvent(ev);
    const pts = (await rp.list(proj)).points;
    expect(pts).toHaveLength(1);
    expect(pts[0]).toMatchObject({ reason: 'step', text: 'Build the page' });
    // The checklist itself (in .codeworks) is never recorded.
    expect(filesAt(pts[0].id, real())).toEqual(['page.php']);
  });
});

describe('putting files back', () => {
  it('a file rewritten in the same second as the point, at the same size, still shows as changed (switch on and off)', async () => {
    // Git trusts a file's size and times (whole seconds) unless the file is no older than its index; the comparison with
    // the switch off works on a copy of that index, which must keep the original's time or the check is skipped. Both
    // writes must land in the same second of the file's change time (which can't be set), so it is tried until they do.
    const real = fs.realpathSync(proj);
    const past = new Date(Math.floor(Date.now() / 1000) * 1000 - 100_000);
    let p: Awaited<ReturnType<typeof takeOk>> | undefined;
    for (let attempt = 0; attempt < 5 && !p; attempt++) {
      await new Promise((r) => setTimeout(r, 1000 - (Date.now() % 1000) + 5)); // the start of a fresh second
      const f = write('a.txt', 'old a'); fs.utimesSync(f, past, past);
      const before = Math.floor(fs.statSync(f).ctimeMs / 1000);
      const taken = await takeOk();
      fs.utimesSync(path.join(rp.repoOf(real), 'cw-index'), past, past); // the point's index, written in that same second
      write('a.txt', 'new a'); fs.utimesSync(f, past, past);
      if (Math.floor(fs.statSync(f).ctimeMs / 1000) === before) p = taken;
    }
    expect(p).toBeTruthy();
    for (const on of [false, true]) {
      rp.setEnabled(proj, on);
      expect([on, await rp.changes(proj, p!.id)]).toEqual([on, [{ path: 'a.txt', status: 'changed' }]]);
      expect(await rp.file(proj, p!.id, 'a.txt')).toMatchObject({ then: 'old a', now: 'new a', status: 'changed' });
    }
  });

  it('puts back one file, and a before-restore point makes it undoable', async () => {
    write('a.txt', 'old a');
    write('b.txt', 'old b');
    const p = await takeOk();
    write('a.txt', 'new a');
    write('b.txt', 'new b');
    const changes = await rp.changes(proj, p.id);
    expect(changes).toEqual([{ path: 'a.txt', status: 'changed' }, { path: 'b.txt', status: 'changed' }]);
    const cmp = await rp.file(proj, p.id, 'a.txt');
    expect(cmp).toMatchObject({ then: 'old a', now: 'new a', status: 'changed' });
    const res = await rp.restore(proj, p.id, ['a.txt']);
    expect(res.restored).toEqual([{ path: 'a.txt', action: 'written back' }]);
    expect(read('a.txt')).toBe('old a');
    expect(read('b.txt')).toBe('new b');
    const list = (await rp.list(proj)).points;
    expect(list[0]).toMatchObject({ id: res.undoId, reason: 'before-restore' });
    // Undo: put back the before-restore point.
    await rp.restore(proj, res.undoId);
    expect(read('a.txt')).toBe('new a');
  });

  it('keeps the file mode; re-creates deleted files and their folders', async () => {
    write('run.sh', '#!/bin/sh\necho hi\n');
    fs.chmodSync(path.join(proj, 'run.sh'), 0o750);
    write('deep/er/x.txt', 'x');
    const p = await takeOk();
    fs.writeFileSync(path.join(proj, 'run.sh'), 'broken');
    fs.rmSync(path.join(proj, 'deep'), { recursive: true });
    const res = await rp.restore(proj, p.id);
    expect(res.restored.sort((a, b) => a.path.localeCompare(b.path))).toEqual([{ path: 'deep/er/x.txt', action: 're-created' }, { path: 'run.sh', action: 'written back' }]);
    expect(read('run.sh')).toBe('#!/bin/sh\necho hi\n');
    expect(fs.statSync(path.join(proj, 'run.sh')).mode & 0o777).toBe(0o750);
    expect(read('deep/er/x.txt')).toBe('x');
  });

  it('everything deletes files added since the point, but never ignored, excluded or big ones', async () => {
    write('.gitignore', 'logs/\n');
    write('a.txt', 'a');
    const p = await takeOk();
    write('added.txt', 'new');
    write('newdir/added2.txt', 'new');
    write('logs/today.log', 'ignored');
    write('node_modules/x/index.js', 'excluded');
    write('.codeworks/notes/n.md', 'notes');
    write('huge.bin', Buffer.alloc(MAX_FILE + 1, 3));
    const changes = await rp.changes(proj, p.id);
    expect(changes).toEqual([{ path: 'added.txt', status: 'added-since' }, { path: 'newdir/added2.txt', status: 'added-since' }]);
    const res = await rp.restore(proj, p.id);
    expect(res.restored.map((r) => r.action)).toEqual(['deleted', 'deleted']);
    expect(exists('added.txt')).toBe(false);
    expect(exists('newdir/added2.txt')).toBe(false);
    for (const kept of ['logs/today.log', 'node_modules/x/index.js', '.codeworks/notes/n.md', 'huge.bin', 'a.txt']) expect(exists(kept)).toBe(true);
    // And it can be undone.
    await rp.restore(proj, res.undoId);
    expect(read('added.txt')).toBe('new');
  });

  it('refuses paths outside the project and never writes through a link', async () => {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    write('lib/a.txt', 'mine');
    const p = await takeOk();
    for (const bad of ['../outside/a.txt', '/etc/passwd', 'lib/../../x', './lib/a.txt', '.git/config', '.codeworks/task-1.md', 'a\0b']) {
      expect(() => cleanRel(bad)).toThrow();
      await expect(rp.restore(proj, p.id, [bad])).rejects.toThrow();
      await expect(rp.file(proj, p.id, bad)).rejects.toThrow();
    }
    // lib becomes a link to a folder outside the project: putting lib/a.txt back must not write into that folder.
    fs.rmSync(path.join(proj, 'lib'), { recursive: true });
    fs.symlinkSync(outside, path.join(proj, 'lib'));
    const res = await rp.restore(proj, p.id, ['lib/a.txt']);
    expect(res.restored).toEqual([]);
    expect(res.failed[0]).toMatchObject({ path: 'lib/a.txt' });
    expect(res.failed[0].why).toMatch(/link/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});

describe('which folders', () => {
  it("refuses the assistant's project, folders outside the projects' disk, locked folders and folders that are not projects", async () => {
    // the assistant's own project (the profile's; the clean edition has none)
    if (profile().assistantDir) for (const f of [profile().assistantDir, path.join(profile().assistantDir, 'android')]) expect(() => rp.folderOf(f)).toThrow(profile().assistantLabel);
    // Outside the allowed bases (here only ~).
    const strict = new RestorePoints(t.ctx, { dir: store, bases: ['/data'] });
    expect(() => strict.setEnabled(proj, true)).toThrow(profile().restoreRefusal); // the edition's own words
    expect((await strict.list(proj)).refused).toBe(profile().restoreRefusal);
    // A folder the New session folder picker locks (a login-and-key folder in its path).
    const lockedRoot = path.join(tmp, '.aws', 'www');
    fs.mkdirSync(path.join(lockedRoot, 'keys'), { recursive: true });
    t.ctx.settings.update({ projectRoots: [root, lockedRoot] });
    expect(() => rp.setEnabled(path.join(lockedRoot, 'keys'), true)).toThrow(/locked/);
    // Not a project folder: the root itself, and a folder inside a project.
    expect(() => rp.setEnabled(root, true)).toThrow(/project folders/);
    fs.mkdirSync(path.join(proj, 'inner'));
    expect(() => rp.setEnabled(path.join(proj, 'inner'), true)).toThrow(/project folders/);
    expect(rp.setEnabled(proj, true)).toEqual({ folder: proj, enabled: true });
    expect(rp.isEnabled(proj)).toBe(true);
  });
});

describe('routes', () => {
  it("Claude Code's prompt hook takes a point before it answers (for a project with the switch on)", async () => {
    write('a.txt', 'one');
    const app = await buildApp(t.ctx, []);
    restorePoints(t.ctx).setEnabled(proj, true);
    const r = await app.inject({ method: 'POST', url: '/api/hooks', headers: { authorization: `Bearer ${HOOK_TOKEN}` }, payload: { hook_event_name: 'UserPromptSubmit', session_id: 'S9', cwd: proj, prompt: 'change a.txt please' } });
    expect(r.statusCode).toBe(200);
    const pts = (await restorePoints(t.ctx).list(proj)).points;
    expect(pts).toEqual([expect.objectContaining({ reason: 'prompt', text: 'change a.txt please', changed: 0 })]);
    await app.close();
  });

  it('switch, take a point, list, changes, file and restore over HTTP (signed in; the switch and restore from the browser)', async () => {
    write('a.txt', 'one');
    const app = await buildApp(t.ctx, [restoreRoutes]);
    // The switch and putting files back are the owner's only (personRefusal): the calls here are the browser's (the login, its
    // token and Apache's stamp, on a connection counted as Apache's for this test).
    const was = setViaApacheForTests(viaTestHeader);
    const h = browserHeaders(t);
    const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
    expect((await app.inject({ method: 'GET', url: `/api/restore?${q({ folder: proj })}` })).statusCode).toBe(401);
    // the assistant's own project (the profile's; the clean edition has none)
    if (profile().assistantDir) expect((await app.inject({ method: 'GET', url: `/api/restore?${q({ folder: profile().assistantDir })}`, headers: h })).json()).toMatchObject({ enabled: false, refused: expect.stringContaining(profile().assistantLabel) });
    expect((await app.inject({ method: 'PUT', url: '/api/restore/enabled', headers: h, payload: { folder: proj, on: true } })).json()).toEqual({ folder: proj, enabled: true });
    const pt = (await app.inject({ method: 'POST', url: '/api/restore/point', headers: h, payload: { folder: proj } })).json() as { id: string };
    expect(pt.id).toMatch(/^\d+$/);
    write('a.txt', 'two');
    const list = (await app.inject({ method: 'GET', url: `/api/restore?${q({ folder: proj })}`, headers: h })).json() as { enabled: boolean; points: Array<{ id: string; changed: number; reason: string }> };
    expect(list.enabled).toBe(true);
    expect(list.points).toEqual([expect.objectContaining({ id: pt.id, changed: 1, reason: 'manual' })]);
    expect((await app.inject({ method: 'GET', url: `/api/restore/changes?${q({ folder: proj, id: pt.id })}`, headers: h })).json()).toEqual({ changes: [{ path: 'a.txt', status: 'changed' }] });
    expect((await app.inject({ method: 'GET', url: `/api/restore/file?${q({ folder: proj, id: pt.id, path: 'a.txt' })}`, headers: h })).json()).toMatchObject({ then: 'one', now: 'two' });
    expect((await app.inject({ method: 'GET', url: `/api/restore/file?${q({ folder: proj, id: pt.id, path: '../x' })}`, headers: h })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/restore', payload: { folder: proj, id: pt.id }, headers: { cookie: t.cookie } })).statusCode).toBe(403); // no CSRF token
    const res = (await app.inject({ method: 'POST', url: '/api/restore', headers: h, payload: { folder: proj, id: pt.id } })).json() as { restored: unknown[]; undoId: string };
    expect(res.restored).toEqual([{ path: 'a.txt', action: 'written back' }]);
    expect(res.undoId).toMatch(/^\d+$/);
    expect(read('a.txt')).toBe('one');
    expect((await app.inject({ method: 'POST', url: '/api/restore', headers: h, payload: { folder: proj, id: '123' } })).statusCode).toBe(404);
    setViaApacheForTests(was);
    await app.close();
  });

  it('a session-style call can\'t put files back or turn the switch off: 403, and nothing changes; taking a point stays open', async () => {
    write('a.txt', 'one');
    const app = await buildApp(t.ctx, [restoreRoutes]);
    const was = setViaApacheForTests(viaTestHeader);
    try {
      const session = { cookie: t.cookie, 'x-csrf-token': t.csrf };
      // a switch turned on by the browser, a point taken by anyone signed in
      expect((await app.inject({ method: 'PUT', url: '/api/restore/enabled', headers: browserHeaders(t), payload: { folder: proj, on: true } })).statusCode).toBe(200);
      const pt = (await app.inject({ method: 'POST', url: '/api/restore/point', headers: session, payload: { folder: proj } })).json() as { id: string };
      expect(pt.id).toMatch(/^\d+$/);
      write('a.txt', 'two');
      const points = (await restorePoints(t.ctx).list(proj)).points.length;
      // the login and its token, no Apache stamp (a session's program reading them from the data folder)
      for (const [method, url, payload] of [['PUT', '/api/restore/enabled', { folder: proj, on: false }], ['POST', '/api/restore', { folder: proj, id: pt.id }]] as const) {
        const r = await app.inject({ method, url, headers: session, payload });
        expect(r.statusCode, url).toBe(403);
        expect(r.json().error, url).toMatch(/^Only you can do this, in the Restore points tab, from your browser\. .*Apache's stamp is missing/);
      }
      // the stamp too, but the connection isn't Apache's (no x-test-via: the real check would find a session's program)
      const stamped = await app.inject({ method: 'POST', url: '/api/restore', headers: { ...session, 'x-cw-device': PROXY_SECRET }, payload: { folder: proj, id: pt.id } });
      expect(stamped.statusCode).toBe(403);
      expect(stamped.json().error).toMatch(/did not come through Apache/);
      expect(read('a.txt')).toBe('two');
      expect((await restorePoints(t.ctx).list(proj))).toMatchObject({ enabled: true });
      expect((await restorePoints(t.ctx).list(proj)).points.length).toBe(points); // no before-restore point either
    } finally { setViaApacheForTests(was); await app.close(); }
  });
});

describe('never losing a file the points do not hold (Opus review, 2026-10-18)', () => {
  it('A: a file recorded at the point, ignored now, is left alone, and Undo keeps it', async () => {
    write('.env', 'OLD_KEY=1');
    write('a.txt', 'a');
    const p = await takeOk();
    write('.gitignore', '.env\n');
    write('.env', 'NEW_KEY=precious');
    const changes = await rp.changes(proj, p.id);
    expect(changes).toEqual(expect.arrayContaining([{ path: '.env', status: 'removed-since', leftAlone: NOT_RECORDED_NOW }]));
    const res = await rp.restore(proj, p.id, changes.map((c) => ({ path: c.path, status: c.status })));
    expect(res.left).toEqual([{ path: '.env', why: NOT_RECORDED_NOW }]);
    expect(read('.env')).toBe('NEW_KEY=precious');
    expect(exists('.gitignore')).toBe(false); // new since the point, recorded: deleted (and undoable)
    await rp.restore(proj, res.undoId);
    expect(read('.env')).toBe('NEW_KEY=precious');
    expect(read('.gitignore')).toBe('.env\n');
  });

  it('B: a file small at the point and over 5 MB now is never overwritten', async () => {
    write('data.json', '{"a":1}');
    const p = await takeOk();
    const big = Buffer.alloc(MAX_FILE + 100, 7);
    write('data.json', big);
    const res = await rp.restore(proj, p.id);
    expect(res.restored).toEqual([]);
    expect(res.left).toEqual([{ path: 'data.json', why: NOT_RECORDED_NOW }]);
    expect(fs.readFileSync(path.join(proj, 'data.json')).equals(big)).toBe(true);
    // Asked for by name it is still left alone.
    const one = await rp.restore(proj, p.id, ['data.json']);
    expect(one.left).toEqual([{ path: 'data.json', why: NOT_RECORDED_NOW }]);
    expect(fs.statSync(path.join(proj, 'data.json')).size).toBe(big.length);
  });

  it('C: a file that was there at the point but ignored then is never deleted when it is recorded later', async () => {
    write('.gitignore', 'local.cfg\n');
    write('local.cfg', 'mine');
    write('a.txt', 'a');
    const p = await takeOk();
    write('.gitignore', '# nothing ignored now\n');
    const changes = await rp.changes(proj, p.id);
    expect(changes).toEqual(expect.arrayContaining([{ path: 'local.cfg', status: 'added-since', leftAlone: NOT_RECORDED_THEN }]));
    const res = await rp.restore(proj, p.id);
    expect(res.left).toEqual([{ path: 'local.cfg', why: NOT_RECORDED_THEN }]);
    expect(read('local.cfg')).toBe('mine');
    expect(read('.gitignore')).toBe('local.cfg\n');
  });

  it('D: vendor/ left out at the point (no .gitignore then) is never deleted after a .gitignore is added, even when edited since', async () => {
    write('vendor/lib.php', 'v1');
    write('vendor/other.php', 'o');
    write('index.php', 'i');
    const p = await takeOk();
    expect(filesAt(p.id)).toEqual(['index.php']);
    await new Promise((r) => setTimeout(r, 20));
    write('.gitignore', 'logs/\n');
    write('vendor/lib.php', 'v2 edited after the point');
    const res = await rp.restore(proj, p.id);
    expect(res.restored).toEqual([{ path: '.gitignore', action: 'deleted' }]);
    expect(res.left.map((l) => l.path).sort()).toEqual(['vendor/lib.php', 'vendor/other.php']);
    expect(read('vendor/lib.php')).toBe('v2 edited after the point');
    expect(read('vendor/other.php')).toBe('o');
  });

  it('touches only the confirmed files: one made after the list was shown stays, and one whose state changed is reported', async () => {
    write('a.txt', 'a');
    const p = await takeOk();
    write('a.txt', 'a2');
    write('new1.txt', 'n');
    const shown = (await rp.changes(proj, p.id)).map((c) => ({ path: c.path, status: c.status }));
    write('late.txt', 'made while the owner read the dialog');
    fs.rmSync(path.join(proj, 'a.txt')); // now "deleted since"... no: a.txt is in the point, so it would be re-created
    const res = await rp.restore(proj, p.id, shown);
    expect(read('late.txt')).toBe('made while the owner read the dialog');
    expect(exists('new1.txt')).toBe(false);
    expect(res.left).toEqual([{ path: 'a.txt', why: expect.stringMatching(/changed while you were looking/) }]);
    expect(exists('a.txt')).toBe(false);
  });

  it('never looks inside a git repository in the project (its filters never run)', async () => {
    const sub = path.join(proj, 'sub');
    fs.mkdirSync(sub);
    const marker = path.join(tmp, 'filter-ran');
    git(sub, 'init', '-q');
    git(sub, 'config', 'filter.mark.clean', `touch ${marker}; cat`);
    write('sub/.gitattributes', '*.txt filter=mark\n');
    write('sub/a.txt', 'one');
    git(sub, 'add', '.');
    git(sub, 'commit', '-q', '-m', 'x');
    fs.rmSync(marker, { force: true });
    write('top.txt', 't');
    await takeOk();
    write('sub/a.txt', 'two'); // same size: only hashing (its clean filter) could tell it changed
    fs.utimesSync(path.join(sub, 'a.txt'), new Date(), new Date(Date.now() + 3000));
    write('top.txt', 't2');
    await takeOk();
    rp.setEnabled(proj, true);
    await rp.list(proj);
    expect(fs.existsSync(marker)).toBe(false);
  });
});

describe('robustness', () => {
  const repo = () => rp.repoOf(fs.realpathSync(proj));

  it('a stale index lock left by a killed git is cleared; a failing point is listed with git\'s reason', async () => {
    write('a.txt', 'a');
    await takeOk();
    fs.writeFileSync(path.join(repo(), 'cw-index.lock'), '');
    write('a.txt', 'b');
    await takeOk();
    // Objects can't be written: the point is listed as skipped, with why.
    write('a.txt', 'c');
    await rp.idle();
    const objects = path.join(repo(), 'objects');
    const dirs = [objects, ...fs.readdirSync(objects).map((d) => path.join(objects, d))];
    for (const d of dirs) fs.chmodSync(d, 0o500);
    try {
      const r = await rp.take(proj, { reason: 'manual', text: 'will fail' });
      expect('skipped' in r && r.skipped).toMatch(/^Skipped: git .+ failed: .+/);
    } finally { for (const d of dirs) fs.chmodSync(d, 0o700); }
    const skip = (await rp.list(proj)).points.find((p) => p.skipped);
    expect(skip).toMatchObject({ text: 'will fail', skipped: expect.stringMatching(/git .+ failed/) });
  });

  it('a lost HEAD is put back, never a reason to throw the points away', async () => {
    write('a.txt', 'a');
    const p = await takeOk();
    fs.rmSync(path.join(repo(), 'HEAD'));
    expect((await rp.list(proj)).points.map((x) => x.id)).toEqual([p.id]);
    write('a.txt', 'b');
    await takeOk();
    expect((await rp.list(proj)).points).toHaveLength(2);
  });

  it('keeps the store private, even one made with other permissions', async () => {
    write('a.txt', 'a');
    await takeOk();
    fs.chmodSync(repo(), 0o755);
    fs.chmodSync(store, 0o755);
    write('a.txt', 'b');
    await takeOk();
    expect(fs.statSync(repo()).mode & 0o777).toBe(0o700);
    expect(fs.statSync(store).mode & 0o777).toBe(0o700);
  });

  it('cache folders are left out only at the top of the project; node_modules anywhere', async () => {
    write('coverage/index.html', 'x');
    write('docs/coverage/notes.md', 'kept');
    write('sub/node_modules/a.js', 'x');
    write('.venv/bin/python', 'x');
    write('tools/.venv/readme', 'kept');
    const p = await takeOk();
    expect(filesAt(p.id)).toEqual(['docs/coverage/notes.md', 'tools/.venv/readme']);
  });

  it('skips a point when the store is full, and says so', async () => {
    const tiny = new RestorePoints(t.ctx, { dir: store, maxRepoBytes: 1 });
    write('a.txt', 'a');
    const r = await tiny.take(proj, { reason: 'manual', text: 'x' });
    expect('skipped' in r && r.skipped).toMatch(/store is full/);
    expect((await tiny.list(proj)).points[0].skipped).toMatch(/store is full/);
    await tiny.idle();
  });

  it("a prompt sent while nothing changed is linked to the newest point; a skipped prompt's skip keeps its session", async () => {
    write('a.txt', 'a');
    const first = await rp.take(proj, { reason: 'prompt', text: 'one', sessionId: 'S1' });
    if (!('id' in first)) throw new Error(first.skipped);
    // Nothing changed: no point, but the message is tied to the point that holds exactly its files.
    expect(await rp.take(proj, { reason: 'prompt', text: 'two', sessionId: 'S1' })).toMatchObject({ unchanged: true });
    // A take by hand with nothing changed ties no message.
    await rp.take(proj, { reason: 'manual', text: 'by hand' });
    expect((await rp.list(proj)).same).toEqual([expect.objectContaining({ sessionId: 'S1', text: 'two', point: first.id })]);
    const tiny = new RestorePoints(t.ctx, { dir: path.join(tmp, 'tiny'), maxRepoBytes: 1 });
    await tiny.take(proj, { reason: 'prompt', text: 'three', sessionId: 'S1' });
    expect((await tiny.list(proj)).points[0]).toMatchObject({ sessionId: 'S1', skipped: expect.stringMatching(/store is full/) });
    await tiny.idle();
  });

  it('marks a prompt point that started late', async () => {
    write('a.txt', 'a');
    await rp.take(proj, { reason: 'prompt', text: 'p', askedAt: Date.now() - 5000 });
    const pt = (await rp.list(proj)).points[0];
    expect(pt.lateMs).toBeGreaterThan(4000);
  });

  it('opening the list with the switch off records nothing', async () => {
    write('a.txt', 'a');
    await takeOk();
    write('b.txt', 'a new file');
    const count = () => fs.readdirSync(path.join(repo(), 'objects'), { recursive: true }).length;
    await rp.idle(); // the first point's gc
    const before = count();
    await rp.list(proj);
    expect(count()).toBe(before);
  });

  it('skip ids stay unique within one millisecond', async () => {
    const fixed = new RestorePoints(t.ctx, { dir: store, clock: () => 1_800_000_000_000, maxRepoBytes: 1 });
    write('a.txt', 'a');
    await fixed.take(proj, { reason: 'manual', text: 'one' });
    await fixed.take(proj, { reason: 'manual', text: 'two' });
    const ids = (await fixed.list(proj)).points.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    await fixed.idle();
  });
});

describe('final check (Opus, 2026-10-18)', () => {
  const repo = () => rp.repoOf(fs.realpathSync(proj));
  const pointIds = async (r = rp) => (await r.list(proj)).points.filter((p) => !p.skipped).map((p) => p.id);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('a restore on a full store is refused, and never deletes the point being put back (or any other)', async () => {
    const ids: string[] = [];
    for (const v of ['a1', 'a2', 'a3', 'a4']) { write('a.txt', v); ids.push((await takeOk()).id); }
    await rp.idle();
    const tiny = new RestorePoints(t.ctx, { dir: store, maxRepoBytes: 1024 });
    write('b.txt', 'new content not in the store yet ' + 'x'.repeat(5000));
    await expect(tiny.restore(proj, ids[0], [{ path: 'a.txt', status: 'changed' }])).rejects.toThrow(/Nothing was put back.+store is full/);
    await tiny.idle();
    expect((await pointIds()).sort()).toEqual([...ids].sort());
    expect(read('a.txt')).toBe('a4');
  });

  it('a full store removes old points once, not on every skipped point', async () => {
    for (const v of ['a1', 'a2', 'a3', 'a4']) { write('a.txt', v); await takeOk(); }
    await rp.idle();
    const tiny = new RestorePoints(t.ctx, { dir: store, maxRepoBytes: 1024 });
    for (let i = 0; i < 4; i++) {
      write('c.txt', `prompt ${i} ` + 'y'.repeat(3000));
      const r = await tiny.take(proj, { reason: 'prompt', text: `p${i}` });
      expect('skipped' in r && r.skipped).toMatch(/store is full/);
      if (i === 1) await tiny.idle(); // the gc it started has finished: still no second round within 2 hours
    }
    await tiny.idle();
    expect(await pointIds()).toHaveLength(2);
  });

  it('a folder that became a git repository of its own after a point is not recorded, and nothing is put back into it', async () => {
    write('sub/a.txt', 'one');
    write('top.txt', 't');
    const p1 = await takeOk();
    const sub = path.join(proj, 'sub');
    git(sub, 'init', '-q');
    git(sub, 'add', '.');
    git(sub, 'commit', '-q', '-m', 'x');
    write('sub/a.txt', 'two (inside the nested repo)');
    write('top.txt', 't2');
    const p2 = await takeOk();
    expect(filesAt(p2.id)).toEqual(['top.txt']);
    const ch = await rp.changes(proj, p1.id);
    expect(ch).toEqual([{ path: 'sub/a.txt', status: 'removed-since', leftAlone: INSIDE_REPO }, { path: 'top.txt', status: 'changed' }]);
    fs.rmSync(path.join(sub, 'a.txt')); // even gone, it is never re-created inside the other repository
    const res = await rp.restore(proj, p1.id);
    expect(res.left).toEqual([{ path: 'sub/a.txt', why: INSIDE_REPO }]);
    expect(exists('sub/a.txt')).toBe(false);
    expect(read('top.txt')).toBe('t');
  });

  it('files ignored or over 5 MB at the point, edited since, are never deleted', async () => {
    write('.gitignore', 'local.cfg\n');
    write('local.cfg', 'v1');
    write('blob.bin', Buffer.alloc(MAX_FILE + 1, 1));
    write('a.txt', 'a');
    const p = await takeOk();
    await sleep(30);
    write('local.cfg', 'v2 edited after the point');
    write('blob.bin', 'small now');
    write('.gitignore', '# none\n');
    write('really-new.txt', 'made after the point');
    const ch = await rp.changes(proj, p.id);
    expect(ch.filter((c) => c.leftAlone).map((c) => c.path).sort()).toEqual(['blob.bin', 'local.cfg']);
    const res = await rp.restore(proj, p.id, ch.map((c) => ({ path: c.path, status: c.status })));
    expect(read('local.cfg')).toBe('v2 edited after the point');
    expect(read('blob.bin')).toBe('small now');
    expect(exists('really-new.txt')).toBe(false); // really new since the point: deleted (and undoable)
    expect(res.left.map((l) => l.path).sort()).toEqual(['blob.bin', 'local.cfg']);
  });

  it('comparing with the switch off records nothing in the store', async () => {
    write('a.txt', 'a');
    const p = await takeOk();
    await rp.idle();
    write('a.txt', 'changed');
    write('b.txt', 'brand new content');
    const count = () => fs.readdirSync(path.join(repo(), 'objects'), { recursive: true }).length;
    const before = count();
    expect(await rp.changes(proj, p.id)).toEqual([{ path: 'a.txt', status: 'changed' }, { path: 'b.txt', status: 'added-since' }]);
    expect(await rp.file(proj, p.id, 'a.txt')).toMatchObject({ then: 'a', now: 'changed', status: 'changed' });
    expect(count()).toBe(before);
    expect(fs.readdirSync(repo()).filter((n) => n.startsWith('cw-scratch-'))).toEqual([]);
  });

  it('gc and points never run together, and the store stays whole', async () => {
    const g = rp as unknown as { gc(real: string, repo: string): void };
    for (let i = 0; i < 4; i++) {
      write('a.txt', `v${i}`);
      g.gc(fs.realpathSync(proj), repo());
      await takeOk();
    }
    await rp.idle();
    git(tmp, `--git-dir=${repo()}`, 'fsck', '--no-dangling');
    expect(await pointIds()).toHaveLength(4);
  });

  it('a stale packed-refs lock never turns a point into a skip, and pruning goes on', async () => {
    write('a.txt', 'a');
    const old = await takeOk();
    await rp.idle();
    fs.writeFileSync(path.join(repo(), 'packed-refs.lock'), '');
    shift += 49 * 3600_000;
    write('a.txt', 'b');
    const p = await takeOk();
    const list = (await rp.list(proj)).points;
    expect(list.map((x) => x.id)).toEqual([p.id]);
    expect(list.some((x) => x.skipped)).toBe(false);
    expect(old.id).not.toBe(p.id);
  });
});
