import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Reading and writing a project's files without trusting a path twice (Linux). A path that was checked and is then used again
 * can be swapped for a link in between, and the second use follows it out of the project. So nothing here rebuilds a path
 * after checking it: a folder is opened ONCE, part by part, each part with O_DIRECTORY|O_NOFOLLOW from the folder before it
 * (a link in the way refuses), the open folder's place is checked against the project's, and everything after that goes
 * through that open folder: `/proc/self/fd/<fd>/<name>` names a file in the folder that was opened, whatever happens to the
 * folder's path afterwards. Before each create or rename the open folder's place is checked again (if the folder was moved
 * out of the project in the meantime, nothing is written), and a new file's own place is checked once it exists. Every
 * feature that reads or writes project files uses this (the feature contract, section 10).
 *
 *   openDirInside(root, rel) / withDirInside(root, rel, fn)   the folder as an open handle (withDirInside always closes it)
 *   writeFileAt(dir, name, data)    a new file in it (never over another), or a whole replacement through a new file renamed over it
 *   readFileAt / tryReadFileAt / readFileInside   a regular file with one name, read from the descriptor it was opened as
 *   removeAt, existsAt, listAt      inside it
 *
 * Every error is a plain-words Error with `statusCode` (and no path of this machine in it, `/proc/...` least of all). A
 * name that is taken is `code: 'EEXIST'` with status 409. A closed handle throws: its descriptor number may be someone else's by now.
 */

const refuse = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const inside = (p: string, realRoot: string) => p.startsWith(realRoot + path.sep);
const O_DIR = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;

/** Turns what the file system threw into a refusal in plain words. EEXIST stays recognisable by its code. */
function wrap(e: unknown, doing = 'use that file'): Error & { statusCode: number } {
  const code = (e as NodeJS.ErrnoException)?.code ?? '';
  if ((e as { statusCode?: number })?.statusCode) return e as Error & { statusCode: number };
  if (code === 'EEXIST') return Object.assign(refuse('A file with that name is already there.', 409), { code: 'EEXIST' });
  if (code === 'ENAMETOOLONG') return refuse('That name is too long.');
  if (code === 'EACCES' || code === 'EPERM') return refuse(`CodeWorks may not ${doing} there.`, 403);
  if (code === 'ENOSPC' || code === 'EDQUOT') return refuse('The disk is full, so nothing was written.', 507);
  if (code === 'EROFS') return refuse('That place is read-only.', 403);
  if (code === 'ERR_INVALID_ARG_VALUE' || code === 'EINVAL') return refuse('That is not a usable file name.');
  return refuse(`CodeWorks could not ${doing}${code ? ` (${code})` : ''}.`, 500);
}

/** Where an open descriptor is, as the kernel says; null when it is gone or has no ordinary path. */
function fdPlace(fd: number): string | null {
  try {
    const p = fs.readlinkSync(`/proc/self/fd/${fd}`);
    if (!path.isAbsolute(p) || p.endsWith(' (deleted)') || p.includes('\0')) return null;
    return p;
  } catch { return null; }
}

/** An open folder inside a project. `path` names it by descriptor (`/proc/self/fd/N`): join file names onto that, never onto a path. */
export interface DirHandle {
  readonly fd: number;
  /** `/proc/self/fd/<fd>`: stays the opened folder even if its place in the tree is swapped for a link. */
  readonly path: string;
  /** The folder's real path when it was opened (inside the project). For messages and for checks; never for opening. */
  readonly real: string;
  /** The project's real path: what every file read through this handle must still be inside. */
  readonly root: string;
  readonly closed: boolean;
  close(): void;
}

const handle = (fd: number, real: string, root: string): DirHandle => {
  let open = true;
  return {
    fd, path: `/proc/self/fd/${fd}`, real, root,
    get closed() { return !open; },
    close() { if (open) { open = false; try { fs.closeSync(fd); } catch { /* closed */ } } },
  };
};

/** Throws once the handle is closed, and when the open folder is no longer inside the project (moved out, or deleted). */
function live(dir: DirHandle, checkPlace = false): void {
  if (dir.closed) throw refuse('That folder was closed.', 500);
  if (checkPlace) {
    const p = fdPlace(dir.fd);
    if (!p || !(p === dir.root || inside(p, dir.root))) throw refuse('That folder is no longer inside the project, so nothing was written there.', 409);
  }
}

export interface OpenDirOptions {
  /** Make the folders that are missing (one at a time, mode `mode`). */
  create?: boolean;
  mode?: number;
}

/**
 * Opens `<root>/<rel>` (rel: project-relative, no `..`) as a folder handle. Returns null when a part is missing (and not
 * `create`). Throws (400) when a part is a link or not a folder, or when the opened folder is not inside the project. The
 * caller closes the handle (or uses withDirInside).
 */
export function openDirInside(root: string, rel: string, opts: OpenDirOptions = {}): DirHandle | null {
  const realRoot = fs.realpathSync(root);
  const parts = rel === '' || rel === '.' ? [] : rel.split(path.sep);
  if (path.isAbsolute(rel) || rel.includes('\0') || parts.some((p) => !p || p === '.' || p === '..')) throw refuse('Not a path inside the project.');
  let fd = fs.openSync(realRoot, O_DIR);
  let walked = '';
  try {
    for (const part of parts) {
      walked = walked ? path.join(walked, part) : part;
      const at = `/proc/self/fd/${fd}/${part}`;
      const notPlain = () => refuse(`${walked} is a link or a file, not a plain folder, so nothing was read or written there.`);
      let next: number;
      try { next = fs.openSync(at, O_DIR); } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          if (!opts.create) { fs.closeSync(fd); fd = -1; return null; }
          try { fs.mkdirSync(at, { mode: opts.mode ?? 0o755 }); } catch (m) { if ((m as NodeJS.ErrnoException).code !== 'EEXIST') throw wrap(m, 'make a folder'); }
          try { next = fs.openSync(at, O_DIR); } catch { throw notPlain(); }
        } else if (code === 'ELOOP' || code === 'ENOTDIR') throw notPlain();
        else throw wrap(e, 'open a folder');
      }
      fs.closeSync(fd);
      fd = next;
    }
    const place = fdPlace(fd);
    if (!place || !(place === realRoot || inside(place, realRoot))) throw refuse(`${rel || 'That folder'} leads outside the project, so nothing was read or written there.`);
    const h = handle(fd, place, realRoot);
    fd = -1;
    return h;
  } catch (e) { throw wrap(e, 'open that folder'); } finally { if (fd >= 0) { try { fs.closeSync(fd); } catch { /* closed */ } } }
}

/** openDirInside, then `fn` with the handle, and the handle is always closed. Returns null (fn not called) when the folder is missing. */
export function withDirInside<T>(root: string, rel: string, fn: (dir: DirHandle) => T, opts: OpenDirOptions = {}): T | null {
  const dir = openDirInside(root, rel, opts);
  if (!dir) return null;
  try { return fn(dir); } finally { dir.close(); }
}

const plainName = (name: string) => {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\0')) throw refuse('Not a plain file name.');
  return name;
};

export interface WriteOptions {
  /** Replace a file that is there (through a new file renamed over it, keeping its permissions). A link, folder or other kind of thing with that name is left alone (returns false). Default: the file must be new. */
  replace?: boolean;
  mode?: number;
}

const NEW = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;

/** Makes the file at `at` (a `/proc/self/fd/<dir>/<name>` path), writes and fsyncs it; whatever goes wrong, nothing is left under that name. */
function putNew(dir: DirHandle, at: string, data: string | Uint8Array, mode: number, copyFrom?: fs.Stats): void {
  const fd = fs.openSync(at, NEW, mode);
  let ok = false;
  try {
    const place = fdPlace(fd);
    if (!place || !inside(place, dir.root)) throw refuse('That file landed outside the project, so it was removed.', 409);
    if (copyFrom) {
      fs.fchmodSync(fd, copyFrom.mode & 0o7777);
      if (process.getuid?.() === 0) { try { fs.fchownSync(fd, copyFrom.uid, copyFrom.gid); } catch { /* keeps the writer as owner */ } }
    } else fs.fchmodSync(fd, mode & ~process.umask());
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    ok = true;
  } finally {
    fs.closeSync(fd);
    if (!ok) { try { fs.unlinkSync(at); } catch { /* gone */ } }
  }
}

const syncDir = (dir: DirHandle) => { try { fs.fsyncSync(dir.fd); } catch { /* a convenience */ } };

/**
 * Writes `data` to a file named `name` in the open folder. Default: the file is created new (a name that is taken, a link
 * included, throws with code EEXIST and status 409). With `replace`: written to a temporary name (with the old file's
 * permissions), fsynced, and renamed over `name` inside the same open folder; returns false (nothing changed) when `name`
 * is a link, a folder or anything else that is not a regular file. Returns true when written. A write that fails leaves no
 * file under the final name.
 */
export function writeFileAt(dir: DirHandle, name: string, data: string | Uint8Array, opts: WriteOptions = {}): boolean {
  plainName(name);
  live(dir, true);
  const mode = opts.mode ?? 0o644;
  try {
    if (!opts.replace) { putNew(dir, `${dir.path}/${name}`, data, mode); syncDir(dir); return true; }
    let old: fs.Stats | undefined;
    try { old = fs.lstatSync(`${dir.path}/${name}`); if (!old.isFile()) return false; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
    const tmp = `.${name}.${crypto.randomBytes(5).toString('hex')}.tmp`;
    try {
      putNew(dir, `${dir.path}/${tmp}`, data, mode, old);
      live(dir, true); // the folder may have been moved out while the file was written
      // Checked once more just before the rename: the name may have become something else since.
      try { if (!fs.lstatSync(`${dir.path}/${name}`).isFile()) { removeAt(dir, tmp); return false; } } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') { removeAt(dir, tmp); return false; } }
      fs.renameSync(`${dir.path}/${tmp}`, `${dir.path}/${name}`);
      syncDir(dir);
      return true;
    } catch (e) { try { fs.unlinkSync(`${dir.path}/${tmp}`); } catch { /* not made, or renamed */ } throw e; }
  } catch (e) { throw wrap(e, 'write that file'); }
}

/** Unlinks `name` inside the open folder (nothing if it is not there; other failures throw). Never follows a link: a link is removed itself. */
export function removeAt(dir: DirHandle, name: string): void {
  plainName(name);
  live(dir);
  try { fs.unlinkSync(`${dir.path}/${name}`); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw wrap(e, 'remove that file'); }
}

/** The names in the open folder. */
export function listAt(dir: DirHandle): string[] {
  live(dir);
  try { return fs.readdirSync(dir.path); } catch (e) { throw wrap(e, 'list that folder'); }
}

/** Is there anything with this name (a link counts, even a dangling one) in the open folder? */
export function existsAt(dir: DirHandle, name: string): boolean {
  plainName(name);
  live(dir);
  try { fs.lstatSync(`${dir.path}/${name}`); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw wrap(e, 'look at that file'); }
}

/** Why a read gave nothing: so a caller can tell a file that is refused from one that is not there. */
export type ReadRefusal = 'missing' | 'link' | 'not-a-file' | 'hard-link' | 'too-big' | 'outside' | 'unreadable';
export type ReadResult = { ok: true; data: Buffer; cut?: boolean } | { ok: false; reason: ReadRefusal };

/**
 * One regular file in the open folder, read from the descriptor it was opened as. Refused, with the reason: a link
 * (O_NOFOLLOW), a FIFO, device or folder (never waited on: O_NONBLOCK, then not a regular file), more than one name (a hard
 * link: no path tells where its other name is), over `maxBytes`, or whose own place (read from the open file) is outside the project.
 * With `head`, a file over `maxBytes` is not refused: its first `maxBytes` are read and the result says `cut`.
 */
export function tryReadFileAt(dir: DirHandle, name: string, maxBytes: number, realRoot?: string, head = false): ReadResult {
  plainName(name);
  live(dir);
  let fd: number;
  try { fd = fs.openSync(`${dir.path}/${name}`, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { ok: false, reason: code === 'ENOENT' ? 'missing' : code === 'ELOOP' ? 'link' : code === 'ENXIO' || code === 'EISDIR' ? 'not-a-file' : 'unreadable' };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { ok: false, reason: 'not-a-file' };
    if (st.nlink !== 1) return { ok: false, reason: 'hard-link' };
    if (st.size > maxBytes && !head) return { ok: false, reason: 'too-big' };
    const top = realRoot ?? dir.root;
    const place = fdPlace(fd);
    if (!place || !inside(place, top)) return { ok: false, reason: 'outside' };
    const size = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(size);
    let off = 0;
    while (off < size) { const n = fs.readSync(fd, buf, off, size - off, off); if (!n) break; off += n; }
    return st.size > size ? { ok: true, data: buf.subarray(0, off), cut: true } : { ok: true, data: buf.subarray(0, off) };
  } catch { return { ok: false, reason: 'unreadable' }; } finally { fs.closeSync(fd); }
}

/** tryReadFileAt for callers that only need the bytes or nothing. */
export function readFileAt(dir: DirHandle, name: string, maxBytes: number, realRoot?: string): Buffer | null {
  const r = tryReadFileAt(dir, name, maxBytes, realRoot);
  return r.ok ? r.data : null;
}

/** `readFileAt` for a project-relative path: opens the folder part by part first. Null for anything it refuses, a bad folder included. */
export function readFileInside(root: string, rel: string, maxBytes: number): Buffer | null {
  try {
    const d = path.dirname(rel);
    return withDirInside(root, d === '.' ? '' : d, (dir) => readFileAt(dir, path.basename(rel), maxBytes)) ?? null;
  } catch { return null; }
}
