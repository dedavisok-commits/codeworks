import fs from 'node:fs';
import path from 'node:path';
import type { KV } from '../lib/db.js';

/**
 * Mark up pictures before they go to Claude (the feature "Mark up pictures before they go to Claude"): the Conversation
 * window's message box, the Phone window and the Browser window open a picture from the session's uploads folder in a
 * small drawing editor, and Save puts a marked copy beside it. The rules about which files may be shown, saved over or
 * removed live here, so the routes stay thin and the tests can reach them directly.
 */

/** Pictures the editor can open: what a browser can draw on a canvas. */
export const PICTURE_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
};
/** The largest picture served to the editor, and the largest marked copy taken back. */
export const MAX_PICTURE_BYTES = 50 * 1024 * 1024;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** How many marked copies CodeWorks remembers the earlier versions of (the oldest are forgotten first). */
export const MAX_LINEAGE = 1000;
const LINEAGE_KEY = 'markupSources';

const refuse = (msg: string, code = 400) => Object.assign(new Error(msg), { statusCode: code });

/**
 * `file` as a picture directly inside `uploads` (never a subfolder, never through a link), or a refusal (400/404/415).
 * `uploads` is the session's uploads folder (routes/v2.ts uploadDirFor), already checked and made.
 */
export function pictureIn(uploads: string, file: unknown): string {
  if (typeof file !== 'string' || !path.isAbsolute(file) || file.length > 4096 || /[\u0000-\u001f]/.test(file)) throw refuse('Bad picture path');
  const dir = fs.realpathSync(uploads);
  // The folder part may be written through a link (the project's own path): compare real folders, but the file itself
  // must be a plain file, never a link to something else.
  let parent: string;
  try { parent = fs.realpathSync(path.dirname(file)); } catch { throw refuse('That picture is no longer there.', 404); }
  if (parent !== dir) throw refuse("That picture isn't in this session's uploads folder.", 403);
  const real = path.join(dir, path.basename(file));
  if (!PICTURE_TYPES[path.extname(real).toLowerCase()]) throw refuse('Only pictures (PNG, JPEG, WebP, GIF or BMP) can be marked up.', 415);
  let st: fs.Stats;
  try { st = fs.lstatSync(real); } catch { throw refuse('That picture is no longer there.', 404); }
  if (!st.isFile()) throw refuse('That picture is no longer there.', 404);
  return real;
}

/** The name of the marked copy of `from`: `<name>-marked.png`, never `-marked-marked` when a marked copy is marked again. */
export function markedName(from: string): string {
  const stem = path.basename(from, path.extname(from)).replace(/-marked(-\d+)?$/, '') || 'picture';
  return `${stem}-marked.png`;
}

/** Is this a PNG file's start (what a canvas's toBlob('image/png') makes)? */
export const isPng = (b: Buffer) => b.length > PNG_MAGIC.length && b.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);

type Lineage = Record<string, string[]>;
const readLineage = (kv: KV): Lineage => {
  const v = kv.get<unknown>(LINEAGE_KEY, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Lineage) : {};
};

/**
 * The earlier versions of a picture: the pictures each marked copy was made from, oldest last. A marked copy made
 * without removing its original remembers it, so a later Save that removes originals (a blur) removes all of them.
 */
export function earlierVersions(kv: KV, file: string): string[] {
  const l = readLineage(kv)[file];
  return Array.isArray(l) ? l.filter((x) => typeof x === 'string') : [];
}

export interface SavedMarkup { path: string; bytes: number; removed: string[] }

/**
 * Save the marked copy `png` of `from` (already checked with pictureIn) in the same uploads folder as
 * `<name>-marked.png` (`-1`, `-2`… when taken, as every upload). With `removeOriginal` (always when something was
 * blurred) the picture it came from, every earlier version of it and every copy marked from any of those (and the copies
 * made from those) are deleted from the uploads folder, so the unblurred picture isn't left anywhere Claude reads the
 * files the owner sends. `removed` lists them all.
 */
export function saveMarkup(kv: KV, uploads: string, from: string, png: Buffer, removeOriginal: boolean, uniqueDest: (dir: string, name: string) => string): SavedMarkup {
  if (!isPng(png)) throw refuse('The marked picture must be a PNG.', 415);
  if (png.length > MAX_PICTURE_BYTES) throw refuse('The marked picture is larger than 50 MB; nothing was saved.', 413);
  const dir = path.dirname(from);
  const dest = uniqueDest(dir, markedName(from));
  const tmp = `${dest}.part-${process.pid}-${Date.now()}`;
  // 'wx' never follows a link planted under the temporary name; the rename puts the whole file there at once.
  fs.writeFileSync(tmp, png, { flag: 'wx', mode: 0o644 });
  fs.renameSync(tmp, dest);
  const lineage = readLineage(kv);
  const sources = [from, ...earlierVersions(kv, from)];
  const removed: string[] = [];
  if (removeOriginal) {
    // Only files directly in this uploads folder count (an earlier version can't point anywhere else), and only plain
    // files are removed. One already gone still links its other copies.
    const gone = new Set<string>();
    const take = (f: string) => {
      if (typeof f !== 'string' || f === dest || path.dirname(f) !== dir || gone.has(f)) return false;
      gone.add(f);
      try { if (fs.lstatSync(f).isFile()) removed.push(f); } catch { /* already gone */ }
      return true;
    };
    for (const f of sources) take(f);
    // Every copy made from any of them (a copy marked earlier without a blur still shows what this one hides), and the
    // copies made from those, until nothing new turns up.
    for (let grew = true; grew;) {
      grew = false;
      for (const [k, made] of Object.entries(lineage)) {
        if (Array.isArray(made) && made.some((x) => gone.has(x)) && take(k)) grew = true;
      }
    }
    for (const f of removed) fs.rmSync(f, { force: true });
    for (const f of [...sources, ...gone]) delete lineage[f];
    delete lineage[dest];
  } else lineage[dest] = sources;
  // Insertion order is age: forget the oldest beyond the cap.
  const keys = Object.keys(lineage);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_LINEAGE))) delete lineage[k];
  kv.set(LINEAGE_KEY, lineage);
  return { path: dest, bytes: png.length, removed };
}
