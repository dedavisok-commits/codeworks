import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { folderRoutes, type FolderEntry } from '../src/routes/folders.js';
import { LOCKED, NEVER_OPENED, SKIPPED, lockedSentence, resetFolderSafetyCache, type SafetyOptions } from '../src/lib/folderSafety.js';
import { makeCtx, type TestCtx } from './testctx.js';

// GET /api/folders (the folder browser) on a throwaway tree with a fake home, mount table and user list.

let tmp: string;
let home: string;
let root: string;
let t: TestCtx;
let app: FastifyInstance;
let safety: SafetyOptions;
const uid = process.getuid!();
const asRoot = uid === 0;

/** mkdir -p under tmp, every level made 0755 (config.ts sets umask 077), the last one `mode`. */
const mk = (p: string, mode = 0o755) => {
  let cur = tmp;
  for (const part of path.relative(tmp, p).split(path.sep)) {
    cur = path.join(cur, part);
    if (!fs.existsSync(cur)) { fs.mkdirSync(cur); fs.chmodSync(cur, 0o755); }
  }
  fs.chmodSync(p, mode);
  return p;
};
/** Every name, mtime and mode under dir, names read as bytes (to prove a request changed nothing). */
const snapshot = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (d: Buffer) => {
    let names: Buffer[];
    try { names = fs.readdirSync(d, { encoding: 'buffer' }); } catch { return; }
    for (const n of names) {
      const p = Buffer.concat([d, Buffer.from('/'), n]);
      const st = fs.lstatSync(p);
      out.push(`${p.toString('latin1')} ${st.mtimeMs} ${st.mode}`);
      if (st.isDirectory()) walk(p);
    }
  };
  walk(Buffer.from(dir));
  return out.sort();
};

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfolders-')));
  home = mk(path.join(tmp, 'home', 'sam'));
  for (const d of ['alpha', 'beta/.ssh', 'item9', 'item10', 'Zeta', 'wip', '.hidden', '.ssh', 'proj/.git', 'proj/src', '.config/rclone', '.config/nvim']) mk(path.join(home, d));
  mk(path.join(home, '.private'), 0o700);
  fs.writeFileSync(path.join(home, 'notes.txt'), 'not a folder');
  fs.symlinkSync(path.join(home, 'alpha'), path.join(home, 'link-to-alpha'));
  fs.symlinkSync(path.join(home, 'notes.txt'), path.join(home, 'link-to-file'));
  fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(home, 'broken-link'));
  fs.mkdirSync(path.join(home, 'line\nbreak'));
  fs.mkdirSync(Buffer.concat([Buffer.from(home + '/bad'), Buffer.from([0xff, 0xfe])]));
  root = mk(path.join(tmp, 'projects'));
  for (const d of ['shop/sub', 'node_modules', '.cache']) mk(path.join(root, d));
  for (let i = 0; i < 30; i++) mk(path.join(tmp, 'big', `f${i}`));
  for (const d of ['ram', 'drive', 'net/x', 'noperm']) mk(path.join(tmp, d));
  fs.chmodSync(path.join(tmp, 'noperm'), 0o000);
  fs.symlinkSync(path.join(tmp, 'loop'), path.join(tmp, 'loop'));
  fs.symlinkSync(path.join(tmp, 'net', 'x'), path.join(home, 'net-link')); // links into the network drive below
  fs.symlinkSync('../../net', path.join(home, '.netdot'));
  fs.symlinkSync(home, path.join(tmp, 'home-link'));
  const mi = (id: number, dev: string, point: string, type: string) => `${id} 1 ${dev} / ${point} rw,relatime shared:${id} - ${type} src rw`;
  fs.writeFileSync(path.join(tmp, 'mountinfo'), [
    mi(1, '252:0', '/', 'ext4'), mi(2, '0:22', '/proc', 'proc'), mi(3, '0:5', '/tmp', 'tmpfs'),
    mi(4, '0:70', path.join(tmp, 'ram'), 'tmpfs'), mi(5, '259:7', path.join(tmp, 'drive'), 'ext4'), mi(6, '0:71', path.join(tmp, 'net'), 'nfs4'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(tmp, 'passwd'), `root:x:0:0:root:/root:/bin/bash\nsam:x:${uid}:${uid}::/home/sam:/bin/bash\n`);
  safety = { home, dataDir: path.join(tmp, 'cw-data'), claudeDir: path.join(tmp, 'claude'), stateDir: path.join(tmp, 'state'), uid, mountinfo: path.join(tmp, 'mountinfo'), passwd: path.join(tmp, 'passwd') };
  t = makeCtx([root]);
  t.ctx.sessions.stateBase = path.join(tmp, 'state', 'folder-sessions');
  app = await buildApp(t.ctx, [folderRoutes(safety)]);
});
beforeEach(() => resetFolderSafetyCache());
afterAll(async () => {
  await app.close();
  await t.cleanup();
  fs.chmodSync(path.join(tmp, 'noperm'), 0o755);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const get = (url: string, a: FastifyInstance = app) => a.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
const list = async (p?: string, hidden = false, a?: FastifyInstance) => {
  const r = await get(`/api/folders?${new URLSearchParams({ ...(p !== undefined ? { path: p } : {}), ...(hidden ? { hidden: '1' } : {}) })}`, a);
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as { path: string; parent: string | null; home: string; entries: FolderEntry[]; total: number; truncated: boolean; partial: boolean; here: { pickable: boolean; pickWhy?: string; kind: string; project?: string } };
};
const entry = (l: { entries: FolderEntry[] }, name: string) => l.entries.find((e) => e.name === name);

describe('GET /api/folders', () => {
  it('needs a login', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/folders' })).statusCode).toBe(401);
  });

  it("lists the home folder's subfolders by default: folders only, sorted like Explorer, no hidden ones", async () => {
    const l = await list();
    expect(l).toMatchObject({ path: home, parent: path.dirname(home), home, truncated: false, partial: false, here: { kind: 'folder', pickable: true } });
    expect(l.entries.map((e) => e.name)).toEqual(['alpha', 'bad\\xff\\xfe', 'beta', 'broken-link', 'item9', 'item10', 'line\\x0abreak', 'link-to-alpha', 'net-link', 'proj', 'wip', 'Zeta']);
    expect(l.total).toBe(12);
    expect(entry(l, 'alpha')).toEqual({ name: 'alpha', path: path.join(home, 'alpha'), hidden: false, pickable: true });
    expect(entry(l, 'notes.txt')).toBeUndefined();
    expect(entry(l, 'link-to-file')).toBeUndefined();
  });

  it('a link to a folder shows where it leads; a link that leads nowhere is shown but locked', async () => {
    const l = await list();
    expect(entry(l, 'link-to-alpha')).toMatchObject({ link: path.join(home, 'alpha'), pickable: true });
    expect(entry(l, 'broken-link')).toMatchObject({ link: path.join(tmp, 'nowhere'), locked: 'a link that leads nowhere', pickable: false });
  });

  it('names that are not plain text are shown escaped, never opened or picked', async () => {
    const l = await list();
    expect(entry(l, 'line\\x0abreak')).toMatchObject({ locked: expect.stringMatching(/control characters/), pickable: false });
    expect(entry(l, 'bad\\xff\\xfe')).toMatchObject({ locked: expect.stringMatching(/isn't plain text/), pickable: false });
  });

  it('hidden folders only with Show hidden folders, the locks either way, and never .git', async () => {
    const shown = await list(home, true);
    expect(entry(shown, '.hidden')).toMatchObject({ hidden: true, pickable: true });
    expect(entry(shown, '.ssh')).toMatchObject({ hidden: true, locked: LOCKED.keys, pickable: false, pickWhy: lockedSentence(LOCKED.keys) });
    expect(entry(shown, '.private')).toMatchObject({ locked: LOCKED.private, pickable: false });
    expect((await list(path.join(home, 'beta'))).entries).toEqual([]);
    expect((await list(path.join(home, 'beta'), true)).entries).toMatchObject([{ name: '.ssh', locked: LOCKED.keys }]);
    expect((await list(path.join(home, 'proj'), true)).entries.map((e) => e.name)).toEqual(['src']);
  });

  it('a locked folder is refused with its reason, also through a link or a typed path inside it', async () => {
    for (const p of [path.join(home, 'beta', '.ssh'), path.join(home, '.ssh', 'deeper'), path.join(home, 'proj', '.git')]) {
      const r = await get(`/api/folders?path=${encodeURIComponent(p)}`);
      expect(r.statusCode, p).toBe(403);
      expect(r.json().error, p).toMatch(/^This folder is locked: /);
    }
    fs.symlinkSync(path.join(home, '.ssh'), path.join(tmp, 'sneaky'));
    try {
      const r = await get(`/api/folders?path=${encodeURIComponent(path.join(tmp, 'sneaky'))}`);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: lockedSentence(LOCKED.keys), locked: LOCKED.keys });
    } finally { fs.rmSync(path.join(tmp, 'sneaky')); }
  });

  it.skipIf(asRoot)("a folder CodeWorks can't open: 403 with its owner, and marked in its parent's list", async () => {
    const r = await get(`/api/folders?path=${encodeURIComponent(path.join(tmp, 'noperm'))}`);
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: "CodeWorks can't open this folder: it belongs to sam", noAccess: 'sam' });
    const inside = await get(`/api/folders?path=${encodeURIComponent(path.join(tmp, 'noperm', 'x'))}`);
    expect(inside.statusCode).toBe(403);
    expect(inside.json().noAccess).toBe('sam');
    expect(entry(await list(tmp), 'noperm')).toMatchObject({ noAccess: 'sam', pickable: false });
  });

  it('404 for a folder that is missing or never listed; 400 for a bad path, a file or a loop', async () => {
    const code = async (p: string) => (await get(`/api/folders?path=${encodeURIComponent(p)}`)).statusCode;
    expect(await code(path.join(tmp, 'nope'))).toBe(404);
    expect(await code('/proc')).toBe(404);
    expect(await code('/proc/self/cwd')).toBe(404);
    expect(await code(path.join(tmp, 'net', 'x'))).toBe(404); // a network drive is never opened
    expect(await code('relative/path')).toBe(400);
    expect(await code(`${tmp}/a\u0001b`)).toBe(400);
    expect(await code(path.join(home, 'notes.txt'))).toBe(400);
    expect(await code(path.join(tmp, 'loop'))).toBe(400);
    expect((await get(`/api/folders?path=${encodeURIComponent(path.join(home, 'notes.txt'))}`)).json().error).toMatch(/is a file, not a folder/);
  });

  it('marks drives of their own and never lists a network drive', async () => {
    const l = await list(tmp);
    expect(entry(l, 'ram')?.mount).toBe('cleared at restart');
    expect(entry(l, 'drive')?.mount).toBe('separate drive, not covered by snapshots');
    expect(entry(l, 'net')).toBeUndefined();
    expect(entry(l, 'big')?.mount).toBeUndefined();
  });

  it('marks project folders; a root itself is not a project, a folder inside a project is that project\'s', async () => {
    const r = await list(root, true);
    expect(r.here).toEqual({ kind: 'folder', pickable: true });
    expect(entry(r, 'shop')).toMatchObject({ project: 'shop', pickable: true });
    expect(entry(r, 'node_modules')?.project).toBeUndefined();
    expect(entry(r, '.cache')?.project).toBeUndefined();
    const shop = await list(path.join(root, 'shop'));
    expect(shop.here).toEqual({ kind: 'project', project: 'shop', pickable: true });
    expect(entry(shop, 'sub')).toEqual({ name: 'sub', path: path.join(root, 'shop', 'sub'), hidden: false, pickable: true });
    expect((await list(path.join(root, 'shop', 'sub'))).here).toEqual({ kind: 'project', project: 'shop', pickable: true });
  });

  it('says why the listed folder itself can\'t be picked', async () => {
    const l = await list('/');
    expect(l.parent).toBeNull();
    expect(l.here).toMatchObject({ kind: 'folder', pickable: false, pickWhy: expect.stringMatching(/whole computer/) });
    for (const n of ['proc', 'sys', 'dev', 'run', 'snap', 'boot', 'lost+found', 'bin', 'sbin', 'lib', 'lib64']) expect(entry(l, n), n).toBeUndefined();
    expect(entry(l, 'root')).toMatchObject({ locked: LOCKED.user, pickable: false });
    expect(entry(l, 'usr')).toMatchObject({ pickable: false, pickWhy: '/usr belongs to root: Claude would need sudo to write the required CLAUDE.md there' });
  });

  it('caps a listing: at most so many folders (total and truncated say so), so many entries read, so much time', async () => {
    const small = await buildApp(t.ctx, [folderRoutes({ ...safety, limits: { maxShown: 3 } })]);
    try {
      const l = await list(path.join(tmp, 'big'), false, small);
      expect(l.entries.map((e) => e.name)).toEqual(['f0', 'f1', 'f2']);
      expect(l).toMatchObject({ total: 30, truncated: true, capped: false, partial: false });
    } finally { await small.close(); }
    const few = await buildApp(t.ctx, [folderRoutes({ ...safety, limits: { maxRead: 5 } })]);
    try {
      const l = await list(path.join(tmp, 'big'), false, few);
      expect(l.entries.length).toBe(5);
      // Reading stopped part way: `total` counts only what was read, and `capped` says so (the window can't tell otherwise).
      expect(l).toMatchObject({ total: 5, truncated: true, capped: true });
    } finally { await few.close(); }
    expect(await list(path.join(tmp, 'big'))).toMatchObject({ total: 30, truncated: false, capped: false });
    const late = await buildApp(t.ctx, [folderRoutes({ ...safety, limits: { budgetMs: -1 } })]);
    try { expect(await list(path.join(tmp, 'big'), false, late)).toMatchObject({ partial: true, entries: [] }); } finally { await late.close(); }
  });

  it('changes nothing: no folder made, nothing written, no recent folder recorded', async () => {
    const before = snapshot(tmp);
    const kvBefore = JSON.stringify(t.ctx.kv.get('recentFolders', null));
    for (const p of [home, root, path.join(root, 'shop'), tmp, '/', path.join(tmp, 'nope'), path.join(home, '.ssh')]) await get(`/api/folders?hidden=1&path=${encodeURIComponent(p)}`);
    await get('/api/folders/places');
    await get('/api/folders/recent');
    expect(snapshot(tmp)).toEqual(before);
    expect(JSON.stringify(t.ctx.kv.get('recentFolders', null))).toBe(kvBefore);
    expect(fs.existsSync(path.join(tmp, 'state'))).toBe(false);
  });
});

describe('what is listed is what was checked', () => {
  it('a folder swapped for another after the checks: the folder really opened is checked again, and a locked one is refused', async () => {
    // As if alpha were swapped for a link to ~/.ssh between the checks and the opening: the open handle says where it is.
    const real = fs.promises.readlink.bind(fs.promises);
    const spy = vi.spyOn(fs.promises, 'readlink').mockImplementation((async (p: fs.PathLike, ...rest: unknown[]) => (
      String(p).startsWith('/proc/self/fd/') ? path.join(home, '.ssh') : (real as (...a: unknown[]) => Promise<string>)(p, ...rest))) as typeof fs.promises.readlink);
    try {
      const r = await get(`/api/folders?path=${encodeURIComponent(path.join(home, 'alpha'))}`);
      expect(r.statusCode).toBe(403);
      expect(r.json()).toEqual({ error: lockedSentence(LOCKED.keys), locked: LOCKED.keys });
    } finally { spy.mockRestore(); }
    expect((await list(path.join(home, 'alpha'))).path).toBe(path.join(home, 'alpha'));
  });

  it('a link to a locked folder is shown locked in its parent, whatever its own name', async () => {
    fs.symlinkSync(path.join(home, '.ssh'), path.join(home, 'keys-here'));
    try {
      expect(entry(await list(), 'keys-here')).toMatchObject({ link: path.join(home, '.ssh'), locked: LOCKED.keys, pickable: false });
    } finally { fs.rmSync(path.join(home, 'keys-here')); }
  });
});

describe('network and add-on drives are never touched, not even through a link', () => {
  // tmp/net is an nfs4 mount in the fake mount table. Made unreadable, any look inside it would show (as a folder
  // CodeWorks can't open, or a link that leads nowhere) instead of the drive's reason.
  const shut = (fn: () => Promise<void>) => async () => {
    fs.chmodSync(path.join(tmp, 'net'), 0o000);
    try { await fn(); } finally { fs.chmodSync(path.join(tmp, 'net'), 0o755); }
  };
  const driveRow = () => ({ link: path.join(tmp, 'net', 'x'), locked: `a link into ${SKIPPED.drive}`, pickable: false, pickWhy: lockedSentence(`a link into ${SKIPPED.drive}`) });

  it.skipIf(asRoot)('opening a link into one: 404 with the drive\'s reason', shut(async () => {
    for (const p of [path.join(home, 'net-link'), path.join(home, '.netdot'), path.join(home, '.netdot', 'x', 'deeper')]) {
      const r = await get(`/api/folders?path=${encodeURIComponent(p)}`);
      expect(r.statusCode, p).toBe(404);
      expect(r.json().error, p).toBe(`${path.join(tmp, 'net')} is ${SKIPPED.drive}; CodeWorks doesn't show it.`);
    }
  }));

  it.skipIf(asRoot)('a link into one is listed locked, with where it leads', shut(async () => {
    expect(entry(await list(), 'net-link')).toMatchObject(driveRow());
    expect(entry(await list(home, true), '.netdot')).toMatchObject({ ...driveRow(), link: path.join(tmp, 'net') });
  }));

  it.skipIf(asRoot)('a recent folder that leads into one is offered as not usable, with the reason', shut(async () => {
    t.ctx.kv.set('recentFolders', [{ path: path.join(home, 'net-link'), at: 2 }, { path: path.join(home, 'wip'), at: 1 }]);
    try {
      expect((await get('/api/folders/recent')).json()).toEqual([
        { path: path.join(home, 'net-link'), at: 2, pickable: false, pickWhy: NEVER_OPENED },
        { path: path.join(home, 'wip'), at: 1, pickable: true },
      ]);
    } finally { t.ctx.kv.set('recentFolders', []); }
  }));
});

describe('a home folder configured through a link', () => {
  it("its listing locks the home's login and private settings folders by their real paths", async () => {
    const linked = await buildApp(t.ctx, [folderRoutes({ ...safety, home: path.join(tmp, 'home-link') })]);
    try {
      const l = await list(undefined, true, linked);
      expect(l.path).toBe(home);
      expect(entry(l, '.private')).toMatchObject({ locked: LOCKED.private, pickable: false });
      expect(entry(l, 'wip')).toMatchObject({ pickable: true });
      const config = await list(path.join(home, '.config'), true, linked);
      expect(entry(config, 'rclone')).toMatchObject({ locked: LOCKED.keys, pickable: false });
      expect(entry(config, 'nvim')).toMatchObject({ pickable: true });
      expect((await get(`/api/folders?path=${encodeURIComponent(path.join(home, '.config', 'rclone'))}`, linked)).statusCode).toBe(403);
    } finally { await linked.close(); }
  });
});

describe('places and recent folders', () => {
  it('Quick access: home, the data drive, the whole computer', async () => {
    const r = (await get('/api/folders/places')).json();
    expect(r.home).toBe(home);
    expect(r.quick[0]).toEqual({ label: 'Home', path: home });
    expect(r.quick.at(-1)).toEqual({ label: 'This computer', path: '/' });
    if (fs.existsSync('/data')) expect(r.quick).toContainEqual({ label: '/data', path: '/data' });
    expect(Array.isArray(r.recent)).toBe(true);
  });

  it('recent folders that still exist, newest first, with what they are now', async () => {
    t.ctx.kv.set('recentFolders', [
      { path: path.join(home, 'wip'), at: 3 }, { path: path.join(tmp, 'gone'), at: 2 }, { path: path.join(root, 'shop'), at: 1 }, { path: path.join(home, '.ssh'), at: 0 },
    ]);
    try {
      const recent = (await get('/api/folders/recent')).json();
      expect(recent).toEqual([
        { path: path.join(home, 'wip'), at: 3, pickable: true },
        { path: path.join(root, 'shop'), at: 1, project: 'shop', pickable: true },
        { path: path.join(home, '.ssh'), at: 0, pickable: false, pickWhy: lockedSentence(LOCKED.keys) },
      ]);
      expect((await get('/api/folders/places')).json().recent).toEqual(recent);
    } finally { t.ctx.kv.set('recentFolders', []); }
  });
});
