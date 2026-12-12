import type { DB } from '../../lib/db.js';

/**
 * The Learning dial's levels and the one table that keeps a project's level. Pure words and a small store: nothing
 * here runs a session, reads a file or asks the network.
 *
 * Five levels, in the order the dial shows them: Just do it (today's behaviour, nothing added), Explain (Claude gives its
 * reasons), Pair (Claude leaves gaps marked TODO(human) for the person), Coach (Claude asks questions and does not edit the
 * named files) and Off (the session may look and plan but edits nothing). A level is a learning aid and a clear rule between a
 * student and the tool; it is not exam security (the student owns the server and the Linux user).
 */
export const LEVELS = ['just-do-it', 'explain', 'pair', 'coach', 'off'] as const;
export type Level = (typeof LEVELS)[number];
export const DEFAULT_LEVEL: Level = 'just-do-it';

export const LEVEL_LABELS: Readonly<Record<Level, string>> = {
  'just-do-it': 'Just do it',
  explain: 'Explain',
  pair: 'Pair',
  coach: 'Coach',
  off: 'Off',
};

/** One plain sentence for each level (the dial's hint, Status & helpers and Help use these words). */
export const LEVEL_WORDS: Readonly<Record<Level, string>> = {
  'just-do-it': 'Claude does the work, as CodeWorks always has.',
  explain: 'Claude does the work and explains its reasons as it goes.',
  pair: 'Claude leaves gaps marked TODO(human) for you to fill in, and each one becomes a "Your turn" task.',
  coach: 'Claude asks you questions and does not edit the files you name; you write them.',
  off: 'Claude may read, look things up and plan, but it edits nothing.',
};

export const isLevel = (x: unknown): x is Level => typeof x === 'string' && (LEVELS as readonly string[]).includes(x);

/** The most files a Coach level can name, and the longest one name. */
export const MAX_FILES = 20;
export const MAX_FILE_NAME = 200;
/** A name may hold at most MAX_STARS * 2 `*` characters (cleanFiles counts each `*`, so `**` is two): a pattern has a few wildcards, not dozens. */
export const MAX_STARS = 4;

/**
 * The file names a Coach level protects, cleaned: relative to the project, with `/` between parts, no `..`, no leading
 * slash, no control characters, at most MAX_FILES of at most MAX_FILE_NAME characters. Throws an Error in plain words.
 */
export function cleanFiles(input: unknown): string[] {
  if (input === undefined || input === null || input === '') return [];
  // One name per line, as the field and Help say: a comma can be part of a file's name, so it never splits one.
  const raw = Array.isArray(input) ? input : typeof input === 'string' ? input.split('\n') : null;
  if (!raw) throw new Error('The files must be a list of names, one per line');
  const out: string[] = [];
  for (const r of raw) {
    if (typeof r !== 'string') throw new Error('Each file name must be text');
    let n = r.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!n) continue;
    if (/[\u0000-\u001f\u007f]/.test(n)) throw new Error('A file name has a control character');
    if (n.startsWith('/')) throw new Error(`"${n.slice(0, 40)}" starts with a slash: name files from the project's top folder, like src/main.py`);
    if (n.split('/').some((p) => p === '..')) throw new Error('A file name may not contain ..');
    if (n.length > MAX_FILE_NAME) throw new Error(`A file name is over ${MAX_FILE_NAME} characters`);
    if ((n.match(/\*/g) ?? []).length > MAX_STARS * 2) throw new Error(`A file name may have at most ${MAX_STARS} wildcards`);
    n = n.replace(/\/{2,}/g, '/');
    if (!out.includes(n)) out.push(n);
  }
  if (out.length > MAX_FILES) throw new Error(`Name at most ${MAX_FILES} files or folders`);
  return out;
}

/** One path part against one name part, where `*` is any run of characters (a `**` inside a part counts as one `*`). Two pointers, no regular expression. */
function partMatch(pat: string, str: string): boolean {
  let p = 0, s = 0, star = -1, back = 0;
  while (s < str.length) {
    if (p < pat.length && pat[p] === '*') { star = p++; back = s; } else if (p < pat.length && pat[p] === str[s]) { p++; s++; } else if (star >= 0) { p = star + 1; s = ++back; } else return false;
  }
  while (p < pat.length && pat[p] === '*') p++;
  return p === pat.length;
}

/**
 * Whether `name` (with `*` and `**`) matches `rel`, both split on `/`. A whole part `**` matches any number of parts (a table over
 * the two lists); any other part is matched by partMatch. The work is bounded by the lengths, which the callers cap
 * (a name has at most MAX_FILE_NAME characters, a path at most 1000), so no input makes it slow.
 */
export function nameMatches(name: string, rel: string): boolean {
  const pp = name.split('/');
  const sp = rel.split('/');
  // ok[i][j]: the first i name parts match the first j path parts. Two rows are enough.
  let prev = new Array<boolean>(sp.length + 1).fill(false);
  prev[0] = true;
  for (let i = 1; i <= pp.length; i++) {
    const cur = new Array<boolean>(sp.length + 1).fill(false);
    if (pp[i - 1] === '**') {
      cur[0] = prev[0];
      for (let j = 1; j <= sp.length; j++) cur[j] = prev[j] || cur[j - 1] || prev[j - 1];
    } else {
      for (let j = 1; j <= sp.length; j++) cur[j] = prev[j - 1] && partMatch(pp[i - 1], sp[j - 1]);
    }
    prev = cur;
  }
  return prev[sp.length];
}

/**
 * Whether a path (relative to the project) is one of the protected files. A name matches the file, a folder it names (with or
 * without a trailing slash: everything below it), or a wildcard pattern. No names at all protects every file in the project
 * except CodeWorks' own `.codeworks` folder (where the session keeps its step checklist).
 */
export function isProtected(rel: string, files: readonly string[]): boolean {
  const p = rel.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.startsWith('../') || p === '..' || p.length > 1000) return false;
  if (!files.length) return !(p === '.codeworks' || p.startsWith('.codeworks/'));
  return files.some((f) => {
    const n = f.replace(/\/$/, '');
    if (p === n || p.startsWith(`${n}/`)) return true;
    return n.includes('*') && (nameMatches(n, p) || nameMatches(`${n}/**`, p));
  });
}

/** Whether a shell command's text names one of the protected files (a plain look at the words; it is not a sandbox). */
export function commandNames(command: string, files: readonly string[]): boolean {
  if (!files.length) return false; // "every file" cannot be told from text; the edit tools are what this level guards
  const text = command.slice(0, 8000);
  return files.some((f) => {
    const n = f.replace(/\/$/, '');
    if (n.includes('*')) {
      const bit = n.split('*')[0].replace(/\/$/, '');
      return bit.length > 0 && text.includes(bit);
    }
    return text.includes(n);
  });
}

/* ------------------------------------------------------- the store ------------------------------------------------------ */

export const LEVELS_TABLE = 'f_learning_dial__levels';

export interface Setting { level: Level; files: string[]; setAt: number }

export function migrate(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS ${LEVELS_TABLE} (project TEXT PRIMARY KEY, level TEXT NOT NULL, files TEXT NOT NULL DEFAULT '[]', set_at INTEGER NOT NULL)`);
}

export function readSetting(db: DB, project: string): Setting | null {
  const r = db.prepare(`SELECT level, files, set_at FROM ${LEVELS_TABLE} WHERE project = ?`).get(project) as { level: string; files: string; set_at: number } | undefined;
  if (!r || !isLevel(r.level)) return null;
  let files: string[];
  try { files = cleanFiles(JSON.parse(r.files) as unknown); } catch { files = []; }
  return { level: r.level, files, setAt: r.set_at };
}

export function writeSetting(db: DB, project: string, level: Level, files: string[], now: number): Setting {
  db.prepare(`INSERT INTO ${LEVELS_TABLE} (project, level, files, set_at) VALUES (?, ?, ?, ?) ON CONFLICT(project) DO UPDATE SET level = excluded.level, files = excluded.files, set_at = excluded.set_at`)
    .run(project, level, JSON.stringify(files), now);
  return { level, files, setAt: now };
}

export function eraseSetting(db: DB, project: string): void {
  db.prepare(`DELETE FROM ${LEVELS_TABLE} WHERE project = ?`).run(project);
}
