import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import { safeUploadDir, uniqueDest } from './v2.js';

/**
 * Design board assets: the images the owner already sent to this server (<project>/.codeworks/uploads/: phone-*.png,
 * browser-*.png, files dropped from the desktop) listed for "Insert image", served for thumbnails and insertion, and a
 * PNG snapshot of a board frame saved there so it can be handed to Claude.
 */

/** The image types a board can insert, by lower-case extension. SVG is deliberately absent (it can carry script). */
export const IMAGE_TYPES: Readonly<Record<string, string>> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
export const MAX_LISTED = 500;
export const MAX_SERVED_BYTES = 50 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 25 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface UploadInfo { name: string; bytes: number; mtime: number; mime: string }

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** Mime type for an upload's file name, or null when it is not an image the board can insert. */
export function imageMime(name: string): string | null {
  return IMAGE_TYPES[path.extname(name).slice(1).toLowerCase()] ?? null;
}

/** Do the first bytes of a file really look like `mime`? (A renamed text or HTML file is not served as an image.) */
export function looksLike(mime: string, head: Buffer): boolean {
  switch (mime) {
    case 'image/png': return head.length >= 8 && head.subarray(0, 8).equals(PNG_MAGIC);
    case 'image/jpeg': return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case 'image/gif': { const sig = head.toString('latin1', 0, 6); return sig === 'GIF87a' || sig === 'GIF89a'; }
    case 'image/webp': return head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP';
    default: return false;
  }
}

/** A bare file name inside the uploads folder: no folders, no dot files, no NUL; anything else is refused. */
export function uploadName(name: unknown): string {
  if (typeof name !== 'string' || !name || name.length > 255) throw bad(400, 'name (a file in .codeworks/uploads) is required');
  if (name !== path.basename(name) || /[/\\\0]/.test(name) || name.startsWith('.')) throw bad(400, 'name must be a plain file name inside .codeworks/uploads');
  return name;
}

/**
 * <project>/.codeworks/uploads WITHOUT creating it (null when it does not exist yet). `project` must already be the
 * real path (resolveProjectDir). Refuses a .codeworks or uploads folder that is a symlink or resolves outside the project.
 */
export function existingUploadDir(project: string): string | null {
  const dir = path.join(project, '.codeworks', 'uploads');
  for (const p of [path.dirname(dir), dir]) {
    let st: fs.Stats;
    try { st = fs.lstatSync(p); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
    if (st.isSymbolicLink()) throw bad(400, 'Upload folder is a symlink; refusing');
    if (!st.isDirectory()) return null;
  }
  const real = fs.realpathSync(dir);
  if (!real.startsWith(project + path.sep)) throw bad(400, 'Upload folder resolves outside the project');
  return real;
}

/** The first `n` bytes of an open file. */
function headOf(fd: number, n = 16): Buffer {
  const buf = Buffer.alloc(n);
  const got = fs.readSync(fd, buf, 0, n, 0);
  return buf.subarray(0, got);
}

/** Opens a regular file without following a symlink at its last path component; null if that is not possible. */
function openPlainFile(file: string): number | null {
  try { return fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); } catch { return null; }
}

/** Images in the uploads folder, newest first (at most MAX_LISTED). Symlinks, dot files and non-images are skipped. */
export function listUploads(dir: string): UploadInfo[] {
  const candidates: UploadInfo[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isFile() || ent.name.startsWith('.')) continue; // isFile() is false for symlinks and folders
    const mime = imageMime(ent.name);
    if (!mime) continue;
    try {
      const st = fs.lstatSync(path.join(dir, ent.name));
      if (st.isFile()) candidates.push({ name: ent.name, bytes: st.size, mtime: st.mtimeMs, mime });
    } catch { /* removed meanwhile */ }
  }
  candidates.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
  // Sniff only as many as we return: a folder with thousands of files stays fast.
  const out: UploadInfo[] = [];
  for (const c of candidates) {
    if (out.length >= MAX_LISTED) break;
    const fd = openPlainFile(path.join(dir, c.name));
    if (fd === null) continue;
    try { if (looksLike(c.mime, headOf(fd))) out.push(c); } finally { fs.closeSync(fd); }
  }
  return out;
}

/** A file-name-safe fragment ("Login screen" -> "Login-screen"), at most 40 characters. */
export function nameFragment(s: string): string {
  return s.normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'frame';
}

export default async function boardAssetsRoutes(app: FastifyInstance, ctx: Ctx) {
  const projectDir = (project: unknown): string => {
    if (typeof project !== 'string' || !path.isAbsolute(project)) throw bad(400, 'project must be an absolute folder path');
    try { return ctx.sessions.resolveProjectDir(project); } catch (e) { throw bad(400, (e as Error).message); }
  };

  /** GET /api/boards/uploads?project=… -> [{ name, bytes, mtime, mime }], newest first. Never creates the folder. */
  app.get('/api/boards/uploads', async (req) => {
    const project = projectDir((req.query as { project?: string }).project);
    const dir = existingUploadDir(project);
    return dir ? listUploads(dir) : [];
  });

  /** GET /api/boards/uploads/file?project=…&name=… -> the image bytes with their content type. */
  app.get('/api/boards/uploads/file', async (req, reply) => {
    const q = req.query as { project?: string; name?: string };
    const project = projectDir(q.project);
    const name = uploadName(q.name);
    const mime = imageMime(name);
    if (!mime) throw bad(415, 'Only png, jpg, gif and webp images can be inserted');
    const dir = existingUploadDir(project);
    if (!dir) throw bad(404, 'No such upload');
    const file = path.join(dir, name);
    let st: fs.Stats;
    try { st = fs.lstatSync(file); } catch { throw bad(404, 'No such upload'); }
    if (st.isSymbolicLink()) throw bad(400, 'That upload is a symlink; refusing');
    if (!st.isFile()) throw bad(404, 'No such upload');
    if (path.dirname(fs.realpathSync(file)) !== dir) throw bad(400, 'That upload resolves outside the uploads folder');
    // O_NOFOLLOW + fstat: a file swapped for a symlink after the checks above is still refused.
    const fd = openPlainFile(file);
    if (fd === null) throw bad(400, 'That upload cannot be opened (symlink?)');
    let body: Buffer;
    try {
      const fst = fs.fstatSync(fd);
      if (!fst.isFile()) throw bad(404, 'No such upload');
      if (fst.size > MAX_SERVED_BYTES) throw bad(413, 'That image is larger than 50 MB');
      if (!looksLike(mime, headOf(fd))) throw bad(415, `${name} is not really a ${mime.slice(6).toUpperCase()} image`);
      body = fs.readFileSync(fd);
    } finally { fs.closeSync(fd); }
    return reply
      .header('content-type', mime)
      .header('cache-control', 'private, max-age=300')
      .header('content-security-policy', "default-src 'none'")
      .send(body);
  });

  /**
   * POST /api/boards/uploads { project, name, frame?, png } -> { path, bytes }: a PNG of a board (or one frame of it)
   * saved in <project>/.codeworks/uploads/ so its path can be handed to Claude.
   */
  app.post('/api/boards/uploads', async (req) => {
    const b = (req.body ?? {}) as { project?: string; name?: string; frame?: string; png?: string };
    const project = projectDir(b.project);
    if (typeof b.name !== 'string' || !b.name.trim()) throw bad(400, 'name (the board) is required');
    if (typeof b.png !== 'string') throw bad(400, 'png (base64) is required');
    const buf = Buffer.from(b.png.replace(/^data:image\/png;base64,/, ''), 'base64');
    if (buf.length > MAX_SNAPSHOT_BYTES) throw bad(413, 'PNG is larger than 25 MB');
    if (!looksLike('image/png', buf)) throw bad(400, 'Not a PNG image');
    const dir = safeUploadDir(project);
    const stamp = new Date().toISOString().replace(/\.\d+Z$/, '').replace(/[:T]/g, '-');
    const label = [b.name, typeof b.frame === 'string' && b.frame.trim() ? b.frame : ''].filter(Boolean).map(nameFragment).join('-');
    const dest = uniqueDest(dir, `board-${label}-${stamp}.png`);
    fs.writeFileSync(dest, buf, { flag: 'wx', mode: 0o644 });
    return { path: dest, bytes: buf.length };
  });
}
