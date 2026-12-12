import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { keepCodeworksPrivate } from '../../lib/privateFolder.js';

/** Where Explain it back keeps its two files per run, inside the project: `.codeworks/explain/<id>.diff` and `<id>.md`. */
export const EXPLAIN_DIR = path.join('.codeworks', 'explain');

export const newRunId = () => crypto.randomBytes(4).toString('hex');
export const diffRelFor = (id: string) => path.join(EXPLAIN_DIR, `${id}.diff`);
export const reportRelFor = (id: string) => path.join(EXPLAIN_DIR, `${id}.md`);

/**
 * Writes the diff file link-safely: every folder on the way is looked at with lstat and a link (or a file where a folder
 * should be) refuses the write; folders are made one at a time (0700); the file is made new (O_EXCL, O_NOFOLLOW, 0600),
 * and the real path of the opened file must be inside the project. `root` is the project's real path. Returns the
 * project-relative path. A file with that name is never overwritten.
 */
export function writeExplainFile(root: string, rel: string, text: string): string {
  const realRoot = fs.realpathSync(root);
  const parts = rel.split(path.sep);
  if (path.isAbsolute(rel) || parts.some((p) => !p || p === '.' || p === '..')) throw Object.assign(new Error('Not a path inside the project.'), { statusCode: 400 });
  let cur = realRoot;
  for (const part of parts.slice(0, -1)) {
    cur = path.join(cur, part);
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(cur); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (st?.isSymbolicLink() || (st && !st.isDirectory())) throw Object.assign(new Error(`${path.relative(realRoot, cur)} is not a plain folder, so nothing was written there.`), { statusCode: 400 });
    if (!st) fs.mkdirSync(cur, { mode: 0o700 });
  }
  // The folder holds a student's code and their report: private, and never committed (a .gitignore of `*`, when it has none).
  keepCodeworksPrivate(path.join(realRoot, '.codeworks'), ['explain']);
  const ignore = path.join(cur, '.gitignore');
  try { fs.writeFileSync(ignore, '*\n', { flag: 'wx', mode: 0o600 }); } catch { /* there already (the project's own, or a link): left as it is */ }
  const abs = path.join(cur, parts[parts.length - 1]);
  let fd: number;
  try { fd = fs.openSync(abs, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST' || (e as NodeJS.ErrnoException).code === 'ELOOP') throw Object.assign(new Error('That file name is already taken. Try again.'), { statusCode: 409 });
    throw e;
  }
  try {
    const real = fs.realpathSync(`/proc/self/fd/${fd}`);
    if (!real.startsWith(realRoot + path.sep)) { fs.closeSync(fd); fs.unlinkSync(abs); throw Object.assign(new Error('That file landed outside the project, so it was removed.'), { statusCode: 400 }); }
    fs.writeFileSync(fd, text);
  } finally { try { fs.closeSync(fd); } catch { /* closed above */ } }
  return rel;
}
