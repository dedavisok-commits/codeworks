import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import v2Routes from '../src/routes/v2.js';
import fileRoutes from '../src/routes/files.js';
import noteRoutes from '../src/routes/notes.js';
import boardRoutes from '../src/routes/boards.js';
import styleGuideRoutes from '../src/routes/styleGuide.js';
import { speechRoutes } from '../src/routes/speech.js';
import { browsers } from '../src/services/browser.js';
import { MAX_RECENT_FOLDERS, Sessions, folderNote, folderSessionDir, projectFolderOf, type LaunchInfo } from '../src/services/sessions.js';
import { ProgressTracker } from '../src/services/progress.js';
import { projectForCwd } from '../src/routes/mod.js';
import { scanRootsOf } from '../src/services/projects.js';
import { resetFolderSafetyCache } from '../src/lib/folderSafety.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The design notes: a session in a folder that isn't a project. Its checklist and uploads live in its own state folder,
// never in the folder; and the folder never becomes a project, so every file route still refuses it.

let tmp: string;
let root: string;
let base: string;
/** mkdir -p under tmp, every level made 0755 (config.ts sets umask 077). */
const mk = (p: string, mode = 0o755) => {
  let cur = tmp;
  for (const part of path.relative(tmp, p).split(path.sep)) {
    cur = path.join(cur, part);
    if (!fs.existsSync(cur)) { fs.mkdirSync(cur); fs.chmodSync(cur, 0o755); }
  }
  fs.chmodSync(p, mode);
  return p;
};
const flag = (argv: string[], f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfsess-')));
  root = mk(path.join(tmp, 'projects'));
  mk(path.join(root, 'shop', 'sub'));
  base = path.join(tmp, 'state', 'folder-sessions');
});
beforeEach(() => resetFolderSafetyCache());
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Sessions on fakes (no tmux, no database): what it would launch, and where. */
const fake = (allowBypass = false) => {
  const argvs: string[][] = [];
  const cwds: string[] = [];
  const killed: string[] = [];
  const settings: { projectRoots: string[]; allowBypass: boolean } = { projectRoots: [root], allowBypass };
  const tmux: Record<string, unknown> = {
    nextName: async () => `cw-test-${argvs.length + 30}`,
    create: async (_n: string, c: string, argv: string[]) => { argvs.push(argv); cwds.push(c); },
    kill: async (n: string) => { killed.push(n); },
  };
  const store = new Map<string, unknown>();
  const kv = { get: (k: string, d: unknown) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k: string, v: unknown) => { store.set(k, structuredClone(v)); } };
  const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => settings } as never, base);
  const hook = (id: string, kind: string, payload: Record<string, unknown> = {}) => s.ingest({ ts: Date.now(), session_id: id, project: 'x', agent: 'main', kind, summary: kind, payload });
  return { s, argvs, cwds, killed, kv, hook, settings, tmux };
};
/** How CodeWorks recorded a session's launch before folder sessions: no kind. */
const legacyLaunch = (s: Sessions, id: string, cwd: string) => {
  (s.get(id) as unknown as { launch: LaunchInfo }).launch = { cwd, model: 'opus', remoteControl: false, snapshot: true, display: 'old' };
};
const launchOf = (s: Sessions, id: string) => (s.get(id) as unknown as { launch: LaunchInfo }).launch;

describe('which folders are projects', () => {
  it('gives the same answer as projectForCwd, without listing the roots', () => {
    for (const d of ['node_modules/x', '.hidden/x', 'plain/deep/er']) mk(path.join(root, d));
    fs.symlinkSync(path.join(root, 'plain'), path.join(root, 'alias'));
    fs.writeFileSync(path.join(root, 'file.txt'), 'x');
    const roots = scanRootsOf({ projectRoots: [root], androidRoot: '' });
    for (const d of [root, path.join(root, 'shop'), path.join(root, 'shop', 'sub'), path.join(root, 'plain', 'deep', 'er'), path.join(root, 'node_modules', 'x'),
      path.join(root, '.hidden', 'x'), path.join(root, 'alias'), path.join(root, 'file.txt'), path.join(root, 'nope'), tmp, '/']) {
      expect(projectFolderOf(d, roots)?.path ?? null, d).toBe(projectForCwd(d, roots));
    }
    expect(projectFolderOf(path.join(root, 'shop', 'sub'), roots)).toEqual({ name: 'shop', path: path.join(root, 'shop') });
  });
});

describe('starting a folder session', () => {
  it('works in the folder; its checklist and uploads live in its own state folder, which Claude is given', async () => {
    const work = mk(path.join(tmp, 'work'));
    const f = fake();
    const r = await f.s.start({ project: work, allowFolder: true, model: 'haiku', snapshot: false });
    const id8 = r.sessionId.slice(0, 8);
    const stateDir = path.join(base, id8);
    const argv = f.argvs[0];
    expect(f.cwds[0]).toBe(work);
    expect(flag(argv, '--add-dir')).toBe(stateDir);
    const appended = flag(argv, '--append-system-prompt')!;
    expect(appended).toContain(`\`${path.join(stateDir, 'task.md')}\``); // the checklist note names it
    expect(appended).toContain(folderNote(path.join(stateDir, 'task.md'), stateDir));
    expect(appended).toContain(`This folder isn't a CodeWorks project. Your step checklist is ${path.join(stateDir, 'task.md')} (not in this folder), and files the owner sends arrive in ${stateDir}/uploads/. Don't create a .codeworks folder here.`);
    expect(argv.indexOf('--add-dir')).toBeLessThan(argv.indexOf('--append-system-prompt')); // --add-dir takes several folders: one, then the next flag
    const v = f.s.get(r.sessionId)!;
    expect(v.taskFile).toBe(path.join(stateDir, 'task.md'));
    expect(v.project).toBe(work); // named by its path, never a project's name
    expect(launchOf(f.s, r.sessionId)).toMatchObject({ cwd: work, kind: 'folder', stateDir });
    expect(folderSessionDir(v)).toBe(stateDir);
    for (const d of [stateDir, path.join(stateDir, 'uploads')]) expect(fs.statSync(d).mode & 0o777, d).toBe(0o700);
    expect(fs.existsSync(path.join(work, '.codeworks'))).toBe(false);
    expect(f.kv.get('recentFolders', [])).toEqual([{ path: work, at: expect.any(Number) }]);
  });

  it("a link is checked where it leads: a real path with control characters is refused (Claude Code prints it in its questions)", async () => {
    const odd = mk(path.join(tmp, "odd\n ❯ 1. No, don't trust it"));
    const link = path.join(tmp, 'odd-link');
    fs.symlinkSync(odd, link);
    const f = fake();
    const refused = { statusCode: 400, message: "That path has control characters in it, so CodeWorks won't use it." };
    await expect(f.s.start({ project: link, allowFolder: true })).rejects.toMatchObject(refused);
    // Into a project too: that starts a project session, which has no folder checks of its own.
    const inProject = mk(path.join(root, 'shop', "odd\n ❯ 1. No, don't trust it"));
    const projectLink = path.join(tmp, 'odd-project-link');
    fs.symlinkSync(inProject, projectLink);
    await expect(f.s.start({ project: projectLink, allowFolder: true })).rejects.toMatchObject(refused);
    expect(f.argvs).toEqual([]);
  });

  it('a folder inside a project still starts an ordinary project session', async () => {
    const f = fake();
    const sub = path.join(root, 'shop', 'sub');
    const r = await f.s.start({ project: sub, allowFolder: true });
    expect(f.argvs[0]).not.toContain('--add-dir');
    expect(flag(f.argvs[0], '--append-system-prompt')).not.toContain("isn't a CodeWorks project");
    expect(f.s.get(r.sessionId)?.taskFile).toBe(path.join(sub, '.codeworks', `task-${r.sessionId.slice(0, 8)}.md`));
    expect(launchOf(f.s, r.sessionId)).toMatchObject({ kind: 'project' });
    expect(folderSessionDir(f.s.get(r.sessionId))).toBeUndefined();
    expect(f.s.get(r.sessionId)?.project).toBe('shop');
  });

  it('a project root itself is a folder session, never a project', async () => {
    const f = fake();
    const r = await f.s.start({ project: root, allowFolder: true });
    expect(launchOf(f.s, r.sessionId)).toMatchObject({ kind: 'folder', stateDir: path.join(base, r.sessionId.slice(0, 8)) });
    expect(f.s.get(r.sessionId)?.project).toBe(root);
    // A hidden folder of a root is labelled by its path too, never like a project of the same name.
    const hidden = await f.s.start({ project: mk(path.join(root, '.scratch')), allowFolder: true });
    expect(f.s.get(hidden.sessionId)?.project).toBe(path.join(root, '.scratch'));
  });

  it('only POST /api/sessions and restarts may start one; Interview me never does', async () => {
    const work = mk(path.join(tmp, 'work-only'));
    const f = fake();
    const had = fs.existsSync(base) ? fs.readdirSync(base) : [];
    await expect(f.s.start({ project: work })).rejects.toMatchObject({ statusCode: 400, message: 'That folder is not inside a project.' });
    await expect(f.s.start({ project: work, allowFolder: true, interview: { idea: 'Parts screen' } })).rejects.toMatchObject({ statusCode: 400, message: 'Interviews start in a project folder.' });
    expect(f.argvs).toEqual([]);
    expect(fs.existsSync(base) ? fs.readdirSync(base) : []).toEqual(had); // nothing made for a refused start
  });

  it('refuses a folder Claude could not work in, a missing folder and a relative path, in plain words', async () => {
    const f = fake();
    const keys = mk(path.join(tmp, 'x', '.ssh'));
    await expect(f.s.start({ project: keys, allowFolder: true })).rejects.toMatchObject({ statusCode: 400, message: 'This folder is locked: holds logins or keys.' });
    await expect(f.s.start({ project: '/', allowFolder: true })).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/whole computer/) });
    await expect(f.s.start({ project: path.join(tmp, 'gone'), allowFolder: true })).rejects.toMatchObject({ statusCode: 404, message: 'That folder no longer exists' });
    await expect(f.s.start({ project: 'projects/shop', allowFolder: true })).rejects.toMatchObject({ statusCode: 400 });
    expect(f.argvs).toEqual([]);
  });

  it('remembers the folders sessions started in: newest first, once each, at most 15 besides the project folders', async () => {
    const f = fake();
    const a = mk(path.join(tmp, 'recent-a'));
    const b = mk(path.join(tmp, 'recent-b'));
    f.kv.set('recentFolders', Array.from({ length: MAX_RECENT_FOLDERS }, (_x, i) => ({ path: mk(path.join(tmp, `old-${i}`)), at: i })));
    await f.s.start({ project: a, allowFolder: true });
    await f.s.start({ project: b, allowFolder: true });
    await f.s.start({ project: path.join(root, 'shop'), allowFolder: true });
    fs.symlinkSync(a, path.join(tmp, 'recent-a-link'));
    await f.s.start({ project: path.join(tmp, 'recent-a-link'), allowFolder: true }); // the same folder again, reached through a link
    const recent = f.s.recentFolders();
    expect(recent.map((r) => r.path).slice(0, 4)).toEqual([a, path.join(root, 'shop'), b, path.join(tmp, 'old-0')]);
    // The project folder itself is kept on a count of its own: 15 other folders are still offered.
    expect(recent.filter((r) => !r.root)).toHaveLength(MAX_RECENT_FOLDERS);
    expect(recent.filter((r) => r.root).map((r) => r.path)).toEqual([path.join(root, 'shop')]);
    expect(recent.at(-1)?.path).toBe(path.join(tmp, 'old-12'));
  });

  it('starting many projects never pushes the other folders out; a folder inside a project counts as a folder', async () => {
    const f = fake();
    const projects = mk(path.join(tmp, 'many'));
    f.settings.projectRoots = [projects];
    const wip = mk(path.join(tmp, 'wip-kept'));
    await f.s.start({ project: wip, allowFolder: true });
    for (let i = 0; i < MAX_RECENT_FOLDERS + 2; i++) await f.s.start({ project: mk(path.join(projects, `p${i}`)), allowFolder: true });
    await f.s.start({ project: mk(path.join(projects, 'p0', 'src')), allowFolder: true });
    const recent = f.s.recentFolders();
    expect(recent[0]).toEqual({ path: path.join(projects, 'p0', 'src'), at: expect.any(Number) }); // not a project folder itself
    expect(recent[1]).toMatchObject({ path: path.join(projects, `p${MAX_RECENT_FOLDERS + 1}`), root: true }); // New session's default stays the newest
    expect(recent.map((r) => r.path)).toContain(wip);
    expect(recent.filter((r) => r.root)).toHaveLength(MAX_RECENT_FOLDERS);
  });

  it('folders that no longer exist are dropped when the next session starts', async () => {
    const f = fake();
    const here = mk(path.join(tmp, 'still-here'));
    f.kv.set('recentFolders', [{ path: path.join(tmp, 'e2e-gone-1'), at: 3 }, { path: here, at: 2 }, { path: 'relative/x', at: 1 }, { path: path.join(tmp, 'e2e-gone-2'), at: 0 }]);
    const now = mk(path.join(tmp, 'now-here'));
    await f.s.start({ project: now, allowFolder: true });
    expect(f.s.recentFolders().map((r) => r.path)).toEqual([now, here]);
  });

  it('a folder inside a project that the folder browser locks is refused too (.git, .android), and nothing is launched', async () => {
    const f = fake();
    for (const d of ['.git/hooks', '.android/avd']) mk(path.join(root, 'shop', d));
    await expect(f.s.start({ project: path.join(root, 'shop', '.git'), allowFolder: true })).rejects.toMatchObject({ statusCode: 400, message: "This folder is locked: a git repository's internals." });
    await expect(f.s.start({ project: path.join(root, 'shop', '.git', 'hooks'), interview: { idea: 'x' } })).rejects.toMatchObject({ statusCode: 400, message: "This folder is locked: a git repository's internals." });
    await expect(f.s.start({ project: path.join(root, 'shop', '.android', 'avd'), allowFolder: true })).rejects.toMatchObject({ statusCode: 400, message: 'This folder is locked: holds logins or keys.' });
    expect(f.argvs).toEqual([]);
    expect(f.s.startWhy({ real: path.join(root, 'shop', '.android'), kind: 'project', project: { name: 'shop', path: path.join(root, 'shop') } })).toBe('This folder is locked: holds logins or keys.');
    expect(f.s.startWhy({ real: path.join(root, 'shop'), kind: 'project', project: { name: 'shop', path: path.join(root, 'shop') } })).toBeNull();
  });

  it("never makes a folder session's own folder inside CodeWorks' data, not even for a moment", async () => {
    const f = fake();
    const work = mk(path.join(tmp, 'work-own'));
    const data = process.env.CODEWORKS_DATA_DIR!;
    const had = fs.existsSync(path.join(data, 'state'));
    f.s.stateBase = path.join(data, 'state', 'folder-sessions');
    await expect(f.s.start({ project: work, allowFolder: true })).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/can't be inside/) });
    expect(f.argvs).toEqual([]);
    expect(fs.existsSync(path.join(data, 'state'))).toBe(had);
  });
});

describe('Restart with Bypass of a folder session', () => {
  it('re-checks the folder as a folder, keeps its own state folder, and turns Bypass on', async () => {
    const work = mk(path.join(tmp, 'restart-me'));
    const f = fake();
    const r = await f.s.start({ project: work, allowFolder: true, model: 'sonnet' });
    const stateDir = path.join(base, r.sessionId.slice(0, 8));
    fs.writeFileSync(path.join(stateDir, 'task.md'), '- [ ] keep me\n');
    const again = await f.s.restartWithBypass(r.tmux);
    expect(f.killed).toEqual([r.tmux]);
    expect(again).toMatchObject({ sessionId: r.sessionId, cwd: work });
    const argv = f.argvs[1];
    expect(f.cwds[1]).toBe(work);
    expect(flag(argv, '--permission-mode')).toBe('bypassPermissions');
    expect(flag(argv, '--add-dir')).toBe(stateDir);
    expect(flag(argv, '--append-system-prompt')).toContain(folderNote(path.join(stateDir, 'task.md'), stateDir));
    expect(launchOf(f.s, r.sessionId)).toMatchObject({ kind: 'folder', stateDir });
    expect(fs.readFileSync(path.join(stateDir, 'task.md'), 'utf8')).toBe('- [ ] keep me\n');
  });

  it('after /clear it keeps the state folder it was launched with', async () => {
    const work = mk(path.join(tmp, 'clear-me'));
    const f = fake();
    const r = await f.s.start({ project: work, allowFolder: true });
    const stateDir = path.join(base, r.sessionId.slice(0, 8));
    f.hook(r.sessionId, 'session_start', { cwd: work });
    f.hook(r.sessionId, 'session_end', { reason: 'clear' });
    const next = '99999999-2222-3333-4444-555555555555';
    f.hook(next, 'session_start', { source: 'clear', cwd: work });
    expect(f.s.claudeIdFor(r.tmux)).toBe(next);
    await f.s.restartWithBypass(r.tmux);
    expect(flag(f.argvs[1], '--resume')).toBe(next);
    expect(flag(f.argvs[1], '--add-dir')).toBe(stateDir);
    expect(f.s.get(next)?.taskFile).toBe(path.join(stateDir, 'task.md'));
  });

  it('a session from before the kind was recorded restarts as what its folder is now: a root, a hidden or a dependency folder as a folder session', async () => {
    for (const folder of [root, mk(path.join(root, '.scratch')), mk(path.join(root, 'node_modules', 'x'))]) {
      const f = fake();
      const r = await f.s.start({ project: path.join(root, 'shop') });
      legacyLaunch(f.s, r.sessionId, folder);
      const again = await f.s.restartWithBypass(r.tmux);
      expect(f.killed, folder).toEqual([r.tmux]);
      expect(again.cwd).toBe(folder);
      expect(f.cwds[1]).toBe(folder);
      const stateDir = path.join(base, r.sessionId.slice(0, 8));
      expect(flag(f.argvs[1], '--add-dir')).toBe(stateDir);
      expect(flag(f.argvs[1], '--permission-mode')).toBe('bypassPermissions');
      expect(launchOf(f.s, r.sessionId)).toMatchObject({ kind: 'folder', stateDir, cwd: folder });
    }
    // With no launch record at all, the pane's start folder (from tmux) is classified the same way.
    const f = fake();
    const r = await f.s.start({ project: path.join(root, 'shop') });
    delete (f.s.get(r.sessionId) as { launch?: unknown }).launch;
    f.tmux.tmux = async (args: string[]) => (args[0] === 'display-message' ? `999999999\t${root}\n` : '');
    await f.s.restartWithBypass(r.tmux);
    expect(f.cwds[1]).toBe(root);
    expect(launchOf(f.s, r.sessionId)).toMatchObject({ kind: 'folder' });
  });

  it('…and where it may not be a session folder, it is refused before the pane is closed', async () => {
    const f = fake();
    const r = await f.s.start({ project: path.join(root, 'shop') });
    const shared = mk(path.join(root, '.shared-legacy'), 0o777);
    fs.chmodSync(shared, 0o777);
    legacyLaunch(f.s, r.sessionId, shared);
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/^This folder is shared/) });
    legacyLaunch(f.s, r.sessionId, path.join(root, 'gone-legacy'));
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toMatchObject({ statusCode: 404 });
    expect(f.killed).toEqual([]);
    expect(f.s.get(r.sessionId)?.tmux).toBe(r.tmux);
    expect(f.s.get(r.sessionId)?.status).not.toBe('failed');
  });

  it('a project session restarts only as a project session: refused before the pane is closed when its folder left every project', async () => {
    const f = fake();
    const shop = path.join(root, 'shop');
    const r = await f.s.start({ project: shop });
    f.settings.projectRoots = [shop]; // Settings made the project folder a root itself: no project holds it now
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/isn't inside a project any more/) });
    f.settings.projectRoots = [root];
    mk(path.join(shop, '.android'));
    (f.s.get(r.sessionId) as unknown as { launch: LaunchInfo }).launch.cwd = path.join(shop, '.android'); // started there before such folders were refused
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toMatchObject({ statusCode: 400, message: 'This folder is locked: holds logins or keys.' });
    expect(f.killed).toEqual([]);
    expect(f.s.get(r.sessionId)?.tmux).toBe(r.tmux);
    expect(f.argvs).toHaveLength(1);
  });

  it('checks before closing the pane: a folder that can no longer be used leaves the session running', async () => {
    const work = mk(path.join(tmp, 'goes-bad'));
    const f = fake();
    const r = await f.s.start({ project: work, allowFolder: true });
    fs.chmodSync(work, 0o777); // now shared with every user
    try {
      await expect(f.s.restartWithBypass(r.tmux)).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/^This folder is shared/) });
    } finally { fs.chmodSync(work, 0o755); }
    fs.rmSync(work, { recursive: true });
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toThrow('That folder no longer exists');
    expect(f.killed).toEqual([]);
    expect(f.s.get(r.sessionId)?.tmux).toBe(r.tmux);
  });
});

describe('To-do & plan for a folder session', () => {
  it('reads its own checklist only, never one in the folder', () => {
    const work = mk(path.join(tmp, 'progress'));
    const stateDir = mk(path.join(tmp, 'progress-state'));
    mk(path.join(work, '.codeworks'));
    fs.writeFileSync(path.join(work, '.codeworks', 'task.md'), '- [x] planted\n- [ ] by someone\n');
    const p = new ProgressTracker({ get: (_k: string, d: unknown) => d, set: () => undefined } as never);
    const v = { id: 's', cwd: work, taskFile: path.join(stateDir, 'task.md'), tasks: [], startedAt: 0, launch: { kind: 'folder', stateDir } };
    expect(p.compute(v as never, null).task).toBeNull();
    fs.writeFileSync(path.join(stateDir, 'task.md'), '- [x] one\n- [ ] two\n- [ ] three\n');
    expect(p.compute(v as never, null).task).toMatchObject({ done: 1, total: 3, source: 'step checklist' });
    // A project session still falls back to <its folder>/.codeworks/task.md, as before.
    const proj = { ...v, taskFile: undefined, launch: { kind: 'project' } };
    expect(p.compute(proj as never, null).task).toMatchObject({ done: 1, total: 2 });
  });
});

// ---------------------------------------------------------------- through the routes, with a fake tmux

function multipart(parts: Array<{ name: string; value?: string; filename?: string; type?: string; data?: Buffer }>) {
  const boundary = '----cwtest' + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"${p.filename ? `; filename="${p.filename}"` : ''}\r\n`));
    if (p.filename) chunks.push(Buffer.from(`Content-Type: ${p.type ?? 'application/octet-stream'}\r\n`));
    chunks.push(Buffer.from('\r\n'), p.data ?? Buffer.from(p.value ?? ''), Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), type: `multipart/form-data; boundary=${boundary}` };
}

describe('routes: a folder session in a home-like folder', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let homeLike: string;
  const created: Array<{ name: string; cwd: string; argv: string[] }> = [];
  const typed: Array<{ name: string; text: string }> = [];
  const wordsFrom: Array<string | null> = [];
  beforeAll(async () => {
    homeLike = mk(path.join(tmp, 'home', 'sam'));
    mk(path.join(homeLike, '.ssh'));
    mk(path.join(homeLike, '.config', 'rclone'));
    fs.writeFileSync(path.join(homeLike, '.config', 'rclone', 'rclone.conf'), '[drive]\ntoken = secret\n');
    fs.writeFileSync(path.join(homeLike, 'CLAUDE.md'), '# rules\n');
    t = makeCtx([root]);
    t.ctx.sessions.stateBase = base;
    const live = new Set<string>();
    // Never the real tmux: every call CodeWorks makes here is answered by this stand-in.
    Object.assign(t.ctx.tmux, {
      list: async () => [...live].map((name) => ({ name, created: 0, attached: 0, cwd: '', command: 'claude', dead: false })),
      has: async (n: string) => live.has(n),
      create: async (name: string, cwd: string, argv: string[]) => { created.push({ name, cwd, argv }); live.add(name); },
      kill: async (n: string) => { live.delete(n); },
      tmux: async () => '',
      screen: async () => '',
      paste: async (name: string, text: string) => { typed.push({ name, text }); },
      sendKeys: async (name: string, keys: string[]) => { typed.push({ name, text: keys.join(' ') }); },
    });
    // Dictation on fakes: what project folder it would take Whisper's words from.
    const speech = speechRoutes({
      clipPath: () => path.join(tmp, `clip-${Date.now()}-${Math.random().toString(16).slice(2)}.audio`),
      projectWords: async (dir) => { wordsFrom.push(dir); return ''; },
      transcribe: async (clip) => { fs.rmSync(clip, { force: true }); return 'text'; },
      speak: async () => Buffer.from(''),
      stop: () => undefined,
    });
    app = await buildApp(t.ctx, [v2Routes, fileRoutes, noteRoutes, boardRoutes, styleGuideRoutes, speech]);
  });
  afterAll(async () => { vi.restoreAllMocks(); await app.close(); await t.cleanup(); });
  const H = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers: H(), payload: payload as object });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: H() });
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();

  it('POST /api/sessions starts it (any folder Claude can work in), refuses the rest in plain words', async () => {
    const r = await post('/api/sessions', { project: homeLike, model: 'haiku', permissionMode: 'manual', snapshot: false });
    expect(r.statusCode, r.body).toBe(200);
    const { tmux, sessionId } = r.json();
    expect(tmux).toMatch(/^cw-/);
    const launched = created.find((c) => c.name === tmux)!;
    expect(launched.cwd).toBe(homeLike);
    expect(flag(launched.argv, '--add-dir')).toBe(path.join(base, sessionId.slice(0, 8)));
    expect(t.ctx.kv.get<Array<{ path: string }>>('recentFolders', [])[0].path).toBe(homeLike);
    expect((await post('/api/sessions', { project: 'home/sam' })).statusCode).toBe(400);
    const gone = await post('/api/sessions', { project: path.join(tmp, 'no-such-folder'), resume: '0aaaaaaa-1111-4222-8333-444444444444' });
    expect(gone.statusCode).toBe(404);
    expect(gone.json()).toEqual({ error: 'That folder no longer exists' });
    const keys = await post('/api/sessions', { project: path.join(homeLike, '.ssh') });
    expect(keys.statusCode).toBe(400);
    expect(keys.json().error).toBe('This folder is locked: holds logins or keys.');
  });

  it('the regression guard: every file route still refuses the folder itself (it never becomes a project)', async () => {
    const v = t.ctx.sessions.list().find((s) => s.cwd === homeLike)!;
    expect(v).toBeDefined();
    expect((await get(`/api/files/tree?${q({ project: homeLike })}`)).statusCode).toBe(403);
    expect((await get(`/api/files/read?${q({ project: homeLike, path: '.config/rclone/rclone.conf' })}`)).statusCode).toBe(403);
    expect((await get(`/api/files/read?${q({ project: homeLike, path: 'CLAUDE.md' })}`)).statusCode).toBe(403);
    expect((await get(`/api/git/status?${q({ project: homeLike })}`)).statusCode).toBe(403);
    expect((await get(`/api/notes?${q({ project: homeLike })}`)).statusCode).toBe(400);
    expect((await get(`/api/boards?${q({ project: homeLike })}`)).statusCode).toBe(400);
    expect((await get(`/api/style?${q({ project: homeLike })}`)).statusCode).toBe(400);
    expect((await get(`/api/tokens?${q({ project: homeLike })}`)).statusCode).toBe(400);
    expect(() => t.ctx.sessions.resolveProjectDir(homeLike)).toThrow(/project root/);
    expect(t.ctx.settings.get().projectRoots).toEqual([root]);
    expect(fs.existsSync(path.join(homeLike, '.codeworks'))).toBe(false);
  });

  it('files sent to it (drop, paste) land in its own uploads folder, never in the folder', async () => {
    const v = t.ctx.sessions.list().find((s) => s.cwd === homeLike)!;
    const uploads = path.join(base, v.id.slice(0, 8), 'uploads');
    const m = multipart([{ name: 'file', filename: 'notes.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4 fake') }]);
    const drop = await app.inject({ method: 'POST', url: `/api/sessions/${v.tmux}/drop`, headers: { ...H(), 'content-type': m.type }, payload: m.payload });
    expect(drop.statusCode, drop.body).toBe(200);
    expect(drop.json().files).toEqual([{ path: path.join(uploads, 'notes.pdf'), bytes: 13 }]);
    const png = multipart([{ name: 'file', filename: 'x.png', type: 'image/png', data: Buffer.from('\x89PNG fake') }]);
    const paste = await app.inject({ method: 'POST', url: `/api/sessions/${v.tmux}/upload`, headers: { ...H(), 'content-type': png.type }, payload: png.payload });
    expect(paste.statusCode, paste.body).toBe(200);
    expect(path.dirname(paste.json().path)).toBe(uploads);
    expect(fs.existsSync(path.join(homeLike, '.codeworks'))).toBe(false);
  });

  it('its To-do shows its own checklist and no plan', async () => {
    const v = t.ctx.sessions.list().find((s) => s.cwd === homeLike)!;
    fs.writeFileSync(path.join(base, v.id.slice(0, 8), 'task.md'), '- [x] look around\n- [ ] fix it\n');
    const r = (await get(`/api/sessions/${v.id}/progress`)).json();
    expect(r.task).toMatchObject({ done: 1, total: 2, source: 'step checklist' });
    expect(r.plan).toBeNull();
  });

  it('a session whose folder is neither a project nor its own: 409, nothing saved', async () => {
    const r = await post('/api/sessions', { project: path.join(root, 'shop'), model: 'haiku' });
    expect(r.statusCode, r.body).toBe(200);
    const { tmux, sessionId } = r.json();
    // Claude moved out of the project into the home-like folder: that folder is still never a project.
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sessionId, project: 'shop', agent: 'main', kind: 'cwd_changed', summary: '', payload: { cwd: homeLike } });
    expect(t.ctx.sessions.get(sessionId)?.cwd).toBe(homeLike);
    const m = multipart([{ name: 'file', filename: 'a.txt', type: 'text/plain', data: Buffer.from('a') }]);
    const drop = await app.inject({ method: 'POST', url: `/api/sessions/${tmux}/drop`, headers: { ...H(), 'content-type': m.type }, payload: m.payload });
    expect(drop.statusCode).toBe(409);
    expect(drop.json().error).toBe("This session's folder isn't a project, so files can't be saved for it.");
    expect(t.ctx.health.lastError).toBeNull(); // a refusal, not a server error
    expect(fs.existsSync(path.join(homeLike, '.codeworks'))).toBe(false);
    // Back in its project, files go to the project's uploads as before.
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sessionId, project: 'shop', agent: 'main', kind: 'cwd_changed', summary: '', payload: { cwd: path.join(root, 'shop', 'sub') } });
    const ok = await app.inject({ method: 'POST', url: `/api/sessions/${tmux}/drop`, headers: { ...H(), 'content-type': m.type }, payload: m.payload });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(path.dirname(ok.json().files[0].path)).toBe(path.join(root, 'shop', '.codeworks', 'uploads'));
  });
  /** A picked element of a Browser window, as the browser hub keeps it (services/browser.ts PickItem). */
  const pickItem = (id: string, n: number) => ({
    id, n, backendNodeId: n, png: Buffer.from('\x89PNG pick'), pageUrl: 'http://localhost:5173/', title: 'Shop', rect: null,
    info: { tag: 'button', id: 'cw-pick-probe', classes: ['buy'], text: 'Buy now', selector: '#cw-pick-probe', html: '<button id="cw-pick-probe" class="buy">Buy now</button>' },
  });
  const SOURCE = 'export const Buy = () => <button id="cw-pick-probe" className="buy">Buy now</button>;\n';
  const phoneSend = (tmuxName: string) => {
    const m = multipart([{ name: 'session', value: tmuxName }, { name: 'mode', value: 'send' }, { name: 'file', filename: 'notes.pdf', type: 'application/pdf', data: Buffer.from('%PDF fake') }]);
    return app.inject({ method: 'POST', url: '/api/phone/send', headers: { ...H(), 'content-type': m.type }, payload: m.payload });
  };

  it("Browser shots, Pick and phone files go to a folder session's own uploads (one at a root itself too), and Pick never searches its folder", async () => {
    // The picked element's id is in a file in the folder, and in a project under the root: neither may be searched.
    fs.writeFileSync(path.join(homeLike, 'Probe.tsx'), SOURCE);
    mk(path.join(root, 'shop', 'src'));
    fs.writeFileSync(path.join(root, 'shop', 'src', 'Button.tsx'), SOURCE);
    const atRoot = await post('/api/sessions', { project: root, model: 'haiku' });
    expect(atRoot.statusCode, atRoot.body).toBe(200);
    const rootView = t.ctx.sessions.get(atRoot.json().sessionId)!;
    expect(folderSessionDir(rootView)).toBe(path.join(base, rootView.id.slice(0, 8)));
    const homeView = t.ctx.sessions.list().find((s) => s.cwd === homeLike && folderSessionDir(s))!;
    vi.spyOn(browsers, 'screenshot').mockResolvedValue({ png: Buffer.from('\x89PNG shot'), url: 'http://localhost:5173/', title: 'Shop' });
    vi.spyOn(browsers, 'picksOf').mockImplementation(() => [pickItem('p1', 1)] as never);
    for (const v of [homeView, rootView]) {
      const uploads = path.join(folderSessionDir(v)!, 'uploads');
      const shot = await post('/api/browser/shot', { session: v.id, win: 'w1' });
      expect(shot.statusCode, shot.body).toBe(200);
      expect(path.dirname(shot.json().path)).toBe(uploads);
      const pick = await post('/api/browser/pick', { session: v.id, win: 'w1', picks: [{ id: 'p1', note: 'make it red' }] });
      expect(pick.statusCode, pick.body).toBe(200);
      const text: string = pick.json().text;
      expect(text).toContain(`Screenshot: ${uploads}/pick-`);
      expect(text).toContain('Made in: not found by its id, text or classes; search for it.');
      expect(text).not.toMatch(/Probe\.tsx|Button\.tsx/);
      const phone = await phoneSend(v.tmux!);
      expect(phone.statusCode, phone.body).toBe(200);
      expect(phone.json().files.map((f: string) => path.dirname(f))).toEqual([uploads]);
      expect(typed.slice(-2)).toEqual([{ name: v.tmux, text: `${phone.json().files[0]} (file from my phone)` }, { name: v.tmux, text: 'Enter' }]);
    }
    expect(fs.existsSync(path.join(root, '.codeworks'))).toBe(false);
    expect(fs.existsSync(path.join(homeLike, '.codeworks'))).toBe(false);
    // The control: a project session's files go to its project, and Pick finds where the element is made there.
    const inShop = await post('/api/sessions', { project: path.join(root, 'shop'), model: 'haiku' });
    const pick = await post('/api/browser/pick', { session: inShop.json().sessionId, win: 'w2', picks: [{ id: 'p1', note: '' }] });
    expect(pick.statusCode, pick.body).toBe(200);
    expect(pick.json().text).toContain('Made in: src/Button.tsx:1');
    expect(pick.json().text).toContain(`Screenshot: ${path.join(root, 'shop', '.codeworks', 'uploads')}/pick-`);
  });

  it('a session whose folder is neither a project nor its own gets 409 for Browser shots, Pick and phone files too, and nothing is saved', async () => {
    const r = await post('/api/sessions', { project: path.join(root, 'shop'), model: 'haiku' });
    const { tmux, sessionId } = r.json();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sessionId, project: 'shop', agent: 'main', kind: 'cwd_changed', summary: '', payload: { cwd: homeLike } });
    vi.spyOn(browsers, 'screenshot').mockResolvedValue({ png: Buffer.from('\x89PNG shot'), url: 'http://localhost:5173/', title: 'Shop' });
    vi.spyOn(browsers, 'picksOf').mockImplementation(() => [pickItem('p1', 1)] as never);
    const why = "This session's folder isn't a project, so files can't be saved for it.";
    const shot = await post('/api/browser/shot', { session: sessionId, win: 'w3' });
    expect([shot.statusCode, shot.json().error]).toEqual([409, why]);
    const pick = await post('/api/browser/pick', { session: sessionId, win: 'w3', picks: [{ id: 'p1', note: '' }] });
    expect([pick.statusCode, pick.json().error]).toEqual([409, why]);
    const phone = await phoneSend(tmux);
    expect([phone.statusCode, phone.json().error]).toEqual([409, why]);
    expect(t.ctx.health.lastError).toBeNull();
    expect(fs.existsSync(path.join(homeLike, '.codeworks'))).toBe(false);
    expect(fs.readdirSync(homeLike).filter((n) => /^(browser|pick|phone)-|notes\.pdf/.test(n))).toEqual([]);
  });

  it("dictation takes Whisper's words from the session's project only: never a folder session's folder or a root", async () => {
    const start = async (project: string) => { const r = await post('/api/sessions', { project, model: 'haiku' }); expect(r.statusCode, r.body).toBe(200); return r.json().sessionId as string; };
    const ids = [await start(homeLike), await start(root), await start(path.join(root, 'shop', 'sub'))];
    wordsFrom.length = 0;
    for (const id of ids) {
      const m = multipart([{ name: 'session', value: id }, { name: 'audio', filename: 'a.webm', type: 'audio/webm', data: Buffer.from('fake') }]);
      const r = await app.inject({ method: 'POST', url: '/api/dictate', headers: { ...H(), 'content-type': m.type }, payload: m.payload });
      expect(r.statusCode, r.body).toBe(200);
    }
    expect(wordsFrom).toEqual([null, null, path.join(root, 'shop')]);
  });
});
