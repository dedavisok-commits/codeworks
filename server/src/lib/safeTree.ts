import fs from 'node:fs';
import path from 'node:path';

/**
 * The safe tree writer (Project recipes): a set of text files by path from a folder's top, written into a folder
 * that is already there. Folders are made on the way. It refuses a path that leaves the folder (`..`, a leading `/`), a
 * `.git` part, a link anywhere on the way (a planted link must not redirect a write), and any file that exists already:
 * nothing is overwritten. The same checks guard a recipe's saved files, a new project's first-commit files and the scratch
 * copy a recipe's test writes. Pure Node (no CodeWorks imports) so every user of it can trust the same lines.
 */

export const TREE_LIMITS = {
  /** Files in one tree. */
  files: 400,
  /** One file's text, in bytes. */
  fileBytes: 256 * 1024,
  /** All the text, in bytes. */
  totalBytes: 4 * 1024 * 1024,
  /** Folders deep. */
  depth: 10,
  /** A whole path, in characters, and one part of it. */
  pathLength: 200,
  segmentLength: 100,
} as const;

/** Why this path from a folder's top can't be written, or null when it can. */
export function treePathProblem(rel: string): string | null {
  if (typeof rel !== 'string' || !rel) return 'a path is empty';
  if (rel.length > TREE_LIMITS.pathLength) return `${rel.slice(0, 40)}…: the path is longer than ${TREE_LIMITS.pathLength} characters`;
  if (/[\u0000-\u001f\u007f\\]/.test(rel)) return `${JSON.stringify(rel).slice(0, 60)}: a path has no control characters or backslashes`;
  if (rel.startsWith('/')) return `${rel}: a path starts inside the folder, not at /`;
  const parts = rel.split('/');
  if (parts.length > TREE_LIMITS.depth) return `${rel}: more than ${TREE_LIMITS.depth} folders deep`;
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return `${rel}: a path has no empty, "." or ".." parts`;
    if (part.length > TREE_LIMITS.segmentLength) return `${rel}: a part of the path is longer than ${TREE_LIMITS.segmentLength} characters`;
    if (part.toLowerCase() === '.git') return `${rel}: .git is git's own`;
  }
  return null;
}

/**
 * Why this set of files can't be a tree, or null: every path (treePathProblem), the size limits, no path that is also a folder
 * of another (a/b and a/b/c), and no two paths that differ only in capitals (a filesystem that ignores case would merge them).
 */
export function treeProblem(files: Record<string, string>): string | null {
  const names = Object.keys(files);
  if (names.length > TREE_LIMITS.files) return `more than ${TREE_LIMITS.files} files`;
  let total = 0;
  const lower = new Set<string>();
  const folders = new Set<string>();
  for (const n of names) {
    const bad = treePathProblem(n);
    if (bad) return bad;
    const text = files[n];
    if (typeof text !== 'string') return `${n}: its text must be a string`;
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > TREE_LIMITS.fileBytes) return `${n}: ${Math.ceil(bytes / 1024)} KB is more than the ${TREE_LIMITS.fileBytes / 1024} KB one file may be`;
    total += bytes;
    const key = n.toLowerCase();
    if (lower.has(key)) return `${n}: two paths differ only in capital letters`;
    lower.add(key);
    const parts = n.split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/').toLowerCase());
  }
  if (total > TREE_LIMITS.totalBytes) return `${Math.ceil(total / 1024)} KB of text is more than the ${TREE_LIMITS.totalBytes / 1024 / 1024} MB a tree may hold`;
  for (const n of names) if (folders.has(n.toLowerCase())) return `${n} is both a file and a folder`;
  return null;
}

/**
 * Why a file can't be part of a new project's first-commit tree, or null: CodeWorks and Claude Code read their settings, hooks,
 * MCP servers and private instructions from these places, so a feature (a recipe, a course kit) can never write them through
 * the tree: any `.claude` or `.codeworks` folder at any depth, `.mcp.json`, `CLAUDE.local.md`, and the folders that hold
 * logins and keys (`.ssh`, `.aws`, `.kube`, `.docker`, `.gnupg`). A feature that must bring skills or Plan files writes the
 * narrow set itself (features/recipes/skillsPlan.ts).
 */
export function projectTreeProblem(rel: string): string | null {
  const parts = rel.split('/');
  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === '.claude' || low === '.codeworks') return `${rel}: ${part} holds Claude Code's and CodeWorks' own settings, hooks and notes; a tree never writes there`;
    if (['.ssh', '.aws', '.kube', '.docker', '.gnupg'].includes(low)) return `${rel}: ${part} holds logins and keys`;
  }
  const base = parts[parts.length - 1].toLowerCase();
  if (base === '.gitattributes') return `${rel}: .gitattributes can name filters that git runs when files are added, so a tree never writes one`;
  if (base === '.mcp.json' || base === 'claude.local.md') return `${rel}: ${parts[parts.length - 1]} is a settings or private-instructions file Claude Code reads; a tree never writes it`;
  return null;
}

const O_WRITE_NEW = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW;
const inside = (root: string, p: string) => p === root || p.startsWith(root + path.sep);
const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

/**
 * Write the files under `root`, which must be a real folder (not a link). Each folder on the way is made with a plain mkdir
 * (never recursive), or must already be a real folder; each file is made with an exclusive write, so an existing file, a link
 * or a dangling link is refused. Checks the whole tree first (treeProblem) and then writes; if a write fails, the files this
 * call made are removed again (never a file it did not make) and the error is thrown. Returns the paths written, in order.
 */
export function writeTree(root: string, files: Record<string, string>): string[] {
  const bad = treeProblem(files);
  if (bad) throw Object.assign(new Error(`Can't write these files: ${bad}`), { statusCode: 400 });
  let st: fs.Stats;
  try { st = fs.lstatSync(root); } catch { throw Object.assign(new Error(`${root} isn't there`), { statusCode: 400 }); }
  if (!st.isDirectory()) throw Object.assign(new Error(`${root} isn't a plain folder`), { statusCode: 400 });
  const realRoot = fs.realpathSync(root);
  const madeFiles: string[] = [];
  const madeDirs: string[] = [];
  const names = Object.keys(files).sort();
  try {
    for (const rel of names) {
      const parts = rel.split('/');
      let at = root;
      for (const seg of parts.slice(0, -1)) {
        at = path.join(at, seg);
        let s: fs.Stats | null = null;
        try { s = fs.lstatSync(at); } catch (e) { if (code(e) !== 'ENOENT') throw e; }
        if (!s) { fs.mkdirSync(at, { mode: 0o755 }); madeDirs.push(at); }
        else if (!s.isDirectory()) throw Object.assign(new Error(`${rel}: ${seg} is a ${s.isSymbolicLink() ? 'link' : 'file'}, not a folder; nothing was overwritten`), { statusCode: 409 });
      }
      const target = path.join(at, parts[parts.length - 1]);
      let fd: number;
      try { fd = fs.openSync(target, O_WRITE_NEW, 0o644); } catch (e) {
        if (code(e) === 'EEXIST' || code(e) === 'ELOOP') throw Object.assign(new Error(`${rel} is already there (or is a link); nothing was overwritten`), { statusCode: 409 });
        throw e;
      }
      madeFiles.push(target); // made by the open above, so removed again if anything after fails
      try {
        if (!fs.fstatSync(fd).isFile()) throw Object.assign(new Error(`${rel} didn't open as a plain file`), { statusCode: 409 });
        fs.writeSync(fd, files[rel]);
      } finally { fs.closeSync(fd); }
      // The folder it went into must still be inside the root (a folder swapped for a link meanwhile would put it elsewhere).
      if (!inside(realRoot, fs.realpathSync(path.dirname(target)))) throw Object.assign(new Error(`${rel} would be outside the folder; it was not kept`), { statusCode: 409 });
    }
  } catch (e) {
    for (const f of madeFiles) { try { fs.unlinkSync(f); } catch { /* already gone */ } }
    for (const d of madeDirs.reverse()) { try { fs.rmdirSync(d); } catch { /* not empty or gone: left */ } }
    throw e;
  }
  return names;
}

/** A file read from a folder: its text, or why it is left out. */
export type TreeEntry = { path: string; bytes: number; text: string } | { path: string; bytes: number; skipped: 'binary' | 'too-large' | 'link' | 'unreadable' };

/** Is this buffer text? No NUL byte in its first 8 KB and valid UTF-8 throughout. */
export function isTextBuffer(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(buf); return true; } catch { return false; }
}

/**
 * Read one plain file of a folder, never following a link (no link on the way, none as the file): its text, or why not.
 * `rel` goes through treePathProblem first. A path that is not there answers null.
 */
export function readTreeFile(root: string, rel: string): TreeEntry | null {
  if (treePathProblem(rel)) return null;
  let at = root;
  const parts = rel.split('/');
  for (const seg of parts.slice(0, -1)) {
    at = path.join(at, seg);
    let s: fs.Stats;
    try { s = fs.lstatSync(at); } catch { return null; }
    if (!s.isDirectory()) return null;
  }
  const full = path.join(at, parts[parts.length - 1]);
  let l: fs.Stats;
  try { l = fs.lstatSync(full); } catch { return null; }
  if (l.isSymbolicLink()) return { path: rel, bytes: l.size, skipped: 'link' };
  if (!l.isFile()) return null;
  if (l.size > TREE_LIMITS.fileBytes) return { path: rel, bytes: l.size, skipped: 'too-large' };
  let fd: number;
  // O_NONBLOCK: a FIFO or device swapped in after the lstat above opens without waiting for a writer (then fstat refuses it).
  try { fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) { return code(e) === 'ELOOP' ? { path: rel, bytes: l.size, skipped: 'link' } : { path: rel, bytes: l.size, skipped: 'unreadable' }; }
  try {
    const s = fs.fstatSync(fd); // the handle's own file, not whatever the name points at now
    if (!s.isFile()) return null;
    // The folder it was opened in must still be inside the root (a folder on the way swapped for a link meanwhile would have
    // led elsewhere), as writeTree checks for what it writes.
    let realRoot: string;
    let realDir: string;
    try { realRoot = fs.realpathSync(root); realDir = fs.realpathSync(path.dirname(full)); } catch { return { path: rel, bytes: l.size, skipped: 'unreadable' }; }
    if (!inside(realRoot, realDir)) return { path: rel, bytes: l.size, skipped: 'link' };
    if (s.size > TREE_LIMITS.fileBytes) return { path: rel, bytes: s.size, skipped: 'too-large' };
    const buf = Buffer.alloc(s.size);
    let got = 0;
    while (got < buf.length) { const n = fs.readSync(fd, buf, got, buf.length - got, got); if (n <= 0) break; got += n; }
    const data = buf.subarray(0, got);
    if (!isTextBuffer(data)) return { path: rel, bytes: got, skipped: 'binary' };
    return { path: rel, bytes: got, text: data.toString('utf8') };
  } catch { return { path: rel, bytes: l.size, skipped: 'unreadable' }; } finally { fs.closeSync(fd); }
}
