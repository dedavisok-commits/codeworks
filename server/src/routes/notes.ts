import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { hashBytes, readRegularFile } from '../services/boardWatcher.js';
import { looksSecret } from '../lib/secretish.js';
import { keepCodeworksPrivate } from '../lib/privateFolder.js';

/**
 * The Notepad window: the owner's notes, plain text files in <project>/.codeworks/notes/<name>.md, so Claude can read
 * one by its path ("Give to Claude"). "Save as file" writes a copy anywhere in the project (docs/spec.md...).
 * Writes carry the hash they were based on, so an edit made meanwhile (by Claude, or another Notepad window) is never
 * overwritten silently: the answer is 409 with what is on disk now.
 * Saving or renaming a note makes the project's .codeworks and notes folders readable only by the owner's account
 * (lib/privateFolder.ts; a LEAVE_AS_IS project's are left as they are), and a saved or renamed note file is 0600. What a note
 * reads back carries `secretish`: whether its first 256 KB look like they hold a key or password (the check Clipboard
 * history uses), so the window can warn that Give to Claude would send it to Claude.
 */

export const NOTE_NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
/**
 * How much of a note the secret check reads. It runs synchronously on every read and autosave, and the whole of a 2 MB
 * note takes about 0.2 s, so only the start is checked (a cut in the middle of a character reads as one replacement mark).
 */
export const SECRET_CHECK_BYTES = 256 * 1024;
const secretish = (bytes: Buffer): boolean => looksSecret(bytes.subarray(0, SECRET_CHECK_BYTES).toString('utf8'));

/**
 * Make a note file 0600, opened without following a link and changed only when it is a plain file owned by this
 * account. Best effort: the note has been renamed already, so a file it can't change is left as it is.
 */
const makeNotePrivate = (file: string) => {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return; }
  try {
    const st = fs.fstatSync(fd);
    if (st.isFile() && st.uid === process.getuid?.() && (st.mode & 0o7777) !== 0o600) fs.fchmodSync(fd, 0o600);
  } catch { /* left as it is */ } finally { fs.closeSync(fd); }
};

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

export default async function noteRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (project: unknown): string => {
    if (typeof project !== 'string' || !path.isAbsolute(project)) throw bad(400, 'project must be an absolute folder path');
    try { return ctx.sessions.resolveProjectDir(project); } catch (e) { throw bad(400, (e as Error).message); }
  };
  const noteName = (name: unknown): string => {
    if (typeof name !== 'string' || !NOTE_NAME_RE.test(name)) throw bad(400, 'Note names use letters, digits, spaces, "-" and "_" (max 61 characters)');
    return name;
  };
  /**
   * <project>/.codeworks/notes, refusing a .codeworks or notes folder that resolves outside the project. With `create`
   * (a note is about to be written) it is made when missing, and both folders are made private.
   */
  const notesDir = (project: string, create: boolean): string => {
    const dir = path.join(project, '.codeworks', 'notes');
    if (create) fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(dir)) {
      const real = fs.realpathSync(dir);
      if (real !== dir && !real.startsWith(project + path.sep)) throw bad(400, '.codeworks/notes resolves outside the project');
    }
    if (create) keepCodeworksPrivate(path.dirname(dir), ['notes']);
    return dir;
  };
  const fileOf = (dir: string, name: string) => path.join(dir, `${name}.md`);
  /** The note's bytes (regular files only, never through a symlink), or null when there is none. */
  const readNote = (file: string): Buffer | null => {
    try { if (!fs.lstatSync(file).isFile()) throw bad(400, 'That note is not a plain file'); } catch (e) { if ((e as { statusCode?: number }).statusCode) throw e; return null; }
    const buf = readRegularFile(file, MAX_NOTE_BYTES);
    if (!buf) throw bad(413, 'That note is not readable here (over 2 MB, or a linked file)');
    return buf;
  };
  /** Write `file` through a temporary file renamed over it. `mode`: 0600 for a note, 0644 for a project file (Save as file). */
  const writeAtomic = (file: string, data: string, mode = 0o644) => {
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(tmp, 'w', mode);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    try { fs.renameSync(tmp, file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  };
  const textOf = (text: unknown): string => {
    if (typeof text !== 'string') throw bad(400, 'text must be a string');
    if (Buffer.byteLength(text) > MAX_NOTE_BYTES) throw bad(413, 'A note can be at most 2 MB');
    return text;
  };

  app.get('/api/notes', async (req) => {
    const project = projectDir((req.query as { project?: string }).project);
    const dir = notesDir(project, false);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { /* no notes yet */ }
    const notes = names.filter((f) => f.endsWith('.md') && NOTE_NAME_RE.test(f.slice(0, -3))).flatMap((f) => {
      const file = path.join(dir, f);
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile()) return [];
        const head = readRegularFile(file, MAX_NOTE_BYTES)?.subarray(0, 400).toString('utf8') ?? '';
        return [{ name: f.slice(0, -3), mtime: st.mtimeMs, size: st.size, preview: head.replace(/\s+/g, ' ').trim().slice(0, 120) }];
      } catch { return []; }
    }).sort((a, b) => b.mtime - a.mtime);
    return { notes, dir };
  });

  /** GET ?project&name -> { text, hash, path, mtime, secretish }; with hashOnly=1 just { hash, mtime } (the Notepad's change check). */
  app.get('/api/notes/read', async (req) => {
    const q = req.query as { project?: string; name?: string; hashOnly?: string };
    const project = projectDir(q.project);
    const file = fileOf(notesDir(project, false), noteName(q.name));
    const buf = readNote(file);
    if (!buf) throw bad(404, 'No such note');
    const mtime = fs.statSync(file).mtimeMs;
    if (q.hashOnly === '1') return { hash: hashBytes(buf), mtime };
    const text = buf.toString('utf8');
    return { text, hash: hashBytes(buf), path: file, mtime, secretish: secretish(buf) };
  });

  /** PUT { project, name, text, baseHash: string | null } — null: a new note (409 if one exists); else the hash it was based on. */
  app.put('/api/notes/write', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: unknown; name?: unknown; text?: unknown; baseHash?: unknown };
    const project = projectDir(b.project);
    const name = noteName(b.name);
    const text = textOf(b.text);
    if (b.baseHash !== null && typeof b.baseHash !== 'string') throw bad(400, 'baseHash must be the hash the edit was based on, or null for a new note');
    const file = fileOf(notesDir(project, true), name);
    const cur = readNote(file);
    const curHash = cur ? hashBytes(cur) : null;
    if (curHash !== b.baseHash) {
      return reply.code(409).send({ error: cur ? 'The note changed on disk since you opened it' : 'The note was deleted on disk', hash: curHash, text: cur?.toString('utf8') ?? null });
    }
    writeAtomic(file, text, 0o600);
    return { hash: hashBytes(text), path: file, secretish: secretish(Buffer.from(text, 'utf8')) };
  });

  app.post('/api/notes/rename', async (req) => {
    const b = (req.body ?? {}) as { project?: unknown; from?: unknown; to?: unknown };
    const project = projectDir(b.project);
    const dir = notesDir(project, false);
    const from = fileOf(dir, noteName(b.from));
    const to = fileOf(dir, noteName(b.to));
    if (!readNote(from)) throw bad(404, 'No such note');
    if (fs.existsSync(to)) throw bad(409, 'There is already a note with that name');
    fs.renameSync(from, to);
    makeNotePrivate(to);
    keepCodeworksPrivate(path.dirname(dir), ['notes']);
    return { ok: true, path: to };
  });

  app.post('/api/notes/delete', async (req) => {
    const b = (req.body ?? {}) as { project?: unknown; name?: unknown };
    const project = projectDir(b.project);
    const file = fileOf(notesDir(project, false), noteName(b.name));
    if (!readNote(file)) throw bad(404, 'No such note');
    fs.rmSync(file);
    return { ok: true };
  });

  /**
   * POST { project, name, to, overwrite? } — "Save as file": a copy of the note (as saved) at a path inside the project,
   * e.g. docs/spec.md. Never outside the project or inside .git; an existing file is replaced only with overwrite.
   */
  app.post('/api/notes/export', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: unknown; name?: unknown; to?: unknown; overwrite?: unknown };
    const project = projectDir(b.project);
    const buf = readNote(fileOf(notesDir(project, false), noteName(b.name)));
    if (!buf) throw bad(404, 'No such note (save it first)');
    if (typeof b.to !== 'string' || !b.to.trim() || b.to.length > 400 || b.to.includes('\0')) throw bad(400, 'to must be a path inside the project, like docs/spec.md');
    const dest = path.resolve(project, b.to.trim());
    const rel = path.relative(project, dest);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw bad(400, 'The file must be inside the project folder');
    if (rel.split(path.sep).some((p) => p === '.git')) throw bad(400, 'Not inside .git');
    // The nearest folder that exists must really be inside the project before any folder is created under it
    // (a symlinked folder could otherwise get new folders made outside the project).
    const inside = (p: string) => { const r = fs.realpathSync(p); return r === project || r.startsWith(project + path.sep); };
    let anc = path.dirname(dest);
    while (!fs.existsSync(anc)) anc = path.dirname(anc);
    if (!inside(anc)) throw bad(400, 'That folder resolves outside the project');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!inside(path.dirname(dest))) throw bad(400, 'That folder resolves outside the project');
    let exists = false;
    try { const st = fs.lstatSync(dest); exists = true; if (!st.isFile()) throw bad(400, 'That path is a folder or a link, not a file'); } catch (e) { if ((e as { statusCode?: number }).statusCode) throw e; }
    if (exists && b.overwrite !== true) return reply.code(409).send({ error: `${rel} already exists`, exists: true, path: dest });
    writeAtomic(dest, buf.toString('utf8'));
    return { path: dest };
  });
}
