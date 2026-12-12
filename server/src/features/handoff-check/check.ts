import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * The cold-start check of a handoff file: is it something a fresh conversation can carry on from? Plain code reading plain
 * text: it never runs a command, never opens a named file (only lstat inside the session's folder), and never follows a link. Two levels: `blocks` (no goal, no next steps, empty,
 * too short, a pasted error) hold a fresh clear; `warns` (a named file or command not found) are shown only, because Claude often
 * names a file it is about to create. Text is cut before any pattern runs, and every pattern is anchored and bounded.
 */
export interface Findings { blocks: string[]; warns: string[] }

const MAX_LINES = 4000;
const MAX_LINE = 400;
const MIN_CHARS = 200;
const MIN_LINES = 5;
const MAX_NAMES = 40;
const MAX_COMMANDS = 30;
/** Code blocks read for commands: no language, or a shell one. */
const SHELL_FENCE = /^(?:|sh|bash|zsh|shell|console|shell-session|terminal)$/i;

export interface Probe {
  folder: string;
  /** What a path inside the folder is, looked at part by part with lstat and never through a link: 'unchecked' when a link or a non-folder stands in the middle of it. */
  kind?: (p: string) => 'file' | 'dir' | 'link' | 'unchecked' | null;
  /** Whether a program of this name is on PATH. */
  onPath?: (name: string) => boolean;
  /** The scripts in <folder>/package.json, or null when there is none. */
  scripts?: () => string[] | null;
}

const GOAL = /\b(goal|objective|purpose|aim|task|what (?:we|i) (?:are|am|were) (?:doing|building|trying)|overview|summary)\b/i;
const STATE = /\b(done|completed|status|state|progress|so far|uncommitted|where (?:it|things) stand|current)\b/i;
const NEXT = /\b(next steps?|next up|to ?do|remaining|what(?: is|'?s) left|still to do|plan|follow[- ]?up)\b/i;
/** A heading-ish line: markdown heading, a bold label, or a short line ending in a colon. */
const HEADING = /^\s{0,3}(?:#{1,6}\s+(.{1,120})|\*\*([^*]{1,120})\*\*\s*(?::\s*)?|__([^_]{1,120})__\s*(?::\s*)?|([A-Za-z][^:]{0,60}):\s*)$/;
const LIST_ITEM = /^\s{0,8}(?:[-*+]|\d{1,3}[.)])\s+\S|^\s{0,8}- \[[ xX]\]\s+\S/;
const CLEAN = /[\u0000-\u001f\u007f-\u009f]/g;
const BUILTINS = new Set(['cd', 'echo', 'export', 'set', 'unset', 'source', 'alias', 'exit', 'if', 'for', 'while', 'then', 'fi', 'do', 'done', 'case', 'esac', 'true', 'false', 'test', 'read', 'type', 'ulimit', 'umask', 'wait', 'eval', 'exec', 'sudo']);

const clean = (s: string, n = 80) => s.replace(CLEAN, '').slice(0, n);
/** A path-looking word: has a slash or a dotted extension, no spaces or shell glue. */
const PATHISH = /^(?:\.{0,2}\/)?[\w@%+=:,.~-]+(?:\/[\w@%+=:,.~-]+)*(?:\.[A-Za-z0-9]{1,8}|\/)?$/;

export function checkHandoff(text: string, p: Probe): Findings {
  const blocks: string[] = [];
  const warns: string[] = [];
  const trimmed = text.trim();
  if (!trimmed) return { blocks: ['the file is empty'], warns };
  const lines = text.split('\n').slice(0, MAX_LINES).map((l) => l.slice(0, MAX_LINE));
  const real = lines.filter((l) => l.trim());
  if (trimmed.length < MIN_CHARS || real.length < MIN_LINES) blocks.push(`the file is only ${real.length} line${real.length === 1 ? '' : 's'} (${trimmed.length} characters), too short to carry the work`);
  else if (/^(?:API )?Error\b|^Traceback \(most recent call last\)|^\s*at \S+ \(/i.test(real[0]) && real.length < 12) blocks.push('the file looks like a pasted error, not a handoff');

  // Sections, by meaning: a heading line (or a labelled line) that says goal / state / next steps.
  let goal = false, state = false, next = false, nextItems = false;
  let inNext = false;
  for (const l of lines) {
    const h = HEADING.exec(l);
    if (h) {
      const label = (h[1] ?? h[2] ?? h[3] ?? h[4] ?? '').slice(0, 120);
      if (GOAL.test(label)) goal = true;
      if (STATE.test(label)) state = true;
      inNext = NEXT.test(label);
      if (inNext) next = true;
      continue;
    }
    if (inNext && LIST_ITEM.test(l)) nextItems = true;
    // "Next steps: do x" on one line counts too.
    const lab = /^\s{0,3}(?:[-*]\s+)?(?:\*\*)?([A-Za-z' ]{3,24})(?:\*\*)?\s*:\s*\S/.exec(l);
    if (lab) { if (GOAL.test(lab[1])) goal = true; if (STATE.test(lab[1])) state = true; if (NEXT.test(lab[1])) next = true; }
  }
  if (!goal) blocks.push('no goal found (a heading or a line like "Goal:")');
  if (!next) blocks.push('no next steps found (a heading or a line like "Next steps:")');
  else if (!nextItems && !lines.some((l) => /^\s{0,3}(?:[-*]\s+)?(?:\*\*)?next steps?(?:\*\*)?\s*:\s*\S/i.test(l))) warns.push('the next steps have no list items under them');
  if (!state) warns.push('no state found (what is done and what is in progress)');

  // Files named in backticks: checked only inside the session's folder, by lstat, never opened, never followed.
  const names = new Set<string>();
  const cmds: string[] = [];
  let fence = false, shell = false;
  for (const l of lines) {
    const f = /^\s{0,3}(?:```|~~~)\s*([\w+-]*)/.exec(l);
    if (f) { fence = !fence; shell = fence && SHELL_FENCE.test(f[1]); continue; }
    if (fence) { // only a shell block (or one with no language) holds commands; a ts or python example names no programs
      if (shell && cmds.length < MAX_COMMANDS) { const c = l.replace(/^\s*\$\s+/, '').trim(); if (c && !c.startsWith('#') && /^[A-Za-z./][\w./-]{0,60}(?:\s|$)/.test(c)) cmds.push(c.slice(0, 160)); }
      continue;
    }
    for (const m of l.matchAll(/`([^`\n]{1,200})`/g)) {
      const w = m[1].trim();
      if (/\s/.test(w)) { if (cmds.length < MAX_COMMANDS && /^(?:npm|npx|pnpm|yarn|node|python3?|git|make|cargo|go|php|composer|pytest|tsc|vitest)\s/.test(w)) cmds.push(w.slice(0, 160)); continue; }
      if (names.size < MAX_NAMES && (w.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(w)) && PATHISH.test(w) && !/^https?:/.test(w)) names.add(w);
    }
  }
  const kind = p.kind ?? ((x: string) => defaultKind(x, p.folder));
  // A session folder that is home or the top of the disk is not a project: an absolute name there is not "inside" it.
  const broad = isBroad(p.folder);
  const notChecked: string[] = [];
  const stopped: string[] = []; // inside the folder, but a link or a plain file on the way stops the look
  for (const n of names) {
    const abs = path.resolve(p.folder, n.replace(/^~\//, ''));
    if (n.startsWith('~') || (path.isAbsolute(n) && (broad || (abs !== p.folder && !abs.startsWith(p.folder + path.sep))))) { notChecked.push(clean(n)); continue; }
    if (abs !== p.folder && !abs.startsWith(p.folder + path.sep)) { notChecked.push(clean(n)); continue; } // ../ out of the folder
    const k = kind(abs);
    if (k === 'unchecked') stopped.push(clean(n));
    else if (k === null) warns.push(`it names \`${clean(n)}\`, which is not in the folder (it may be a file still to be created)`);
  }
  if (notChecked.length) warns.push(`${notChecked.length} named path${notChecked.length === 1 ? ' is' : 's are'} outside the folder and not checked`);
  if (stopped.length) warns.push(`${stopped.length} named path${stopped.length === 1 ? ' passes' : 's pass'} through a link or a file on the way and ${stopped.length === 1 ? 'is' : 'are'} not checked`);

  // Commands named: the first word looked up on PATH; "npm run x" against package.json. Nothing is run.
  const onPath = p.onPath ?? defaultOnPath;
  let scripts: string[] | null | undefined;
  const missing = new Set<string>();
  for (const c of cmds) {
    const parts = c.split(/\s+/);
    const first = parts[0];
    if (BUILTINS.has(first)) continue;
    if (first.startsWith('./') || first.startsWith('../') || first.includes('/')) {
      const abs = path.resolve(p.folder, first);
      if ((abs === p.folder || abs.startsWith(p.folder + path.sep)) && kind(abs) === null) missing.add(clean(first));
      continue;
    }
    if (!/^[A-Za-z][\w.+-]{0,40}$/.test(first)) continue;
    if (!onPath(first)) { missing.add(clean(first)); continue; }
    if ((first === 'npm' || first === 'pnpm' || first === 'yarn') && parts[1] === 'run' && parts[2] && /^[\w:.-]{1,60}$/.test(parts[2])) {
      if (scripts === undefined) scripts = p.scripts ? p.scripts() : defaultScripts(p.folder);
      if (scripts && !scripts.includes(parts[2])) warns.push(`it runs \`${first} run ${clean(parts[2], 60)}\`, but package.json has no such script`);
    }
  }
  for (const m of [...missing].slice(0, 10)) warns.push(`it uses \`${m}\`, which was not found on this server`);
  return { blocks, warns: warns.slice(0, 20) };
}

/** The session folder is home or the top of the disk (or one level below it): too broad to call every absolute name "inside" it. */
function isBroad(folder: string): boolean {
  return folder === '/' || folder === os.homedir() || folder.split('/').filter(Boolean).length < 2;
}

/**
 * What `abs` (inside `folder`) is, by lstat part by part from the folder's real path, never through a link: a link or a plain file in
 * the middle of the path stops the walk ('unchecked'); a link at the end exists as a link; a missing part is null.
 */
function defaultKind(abs: string, folder: string): 'file' | 'dir' | 'link' | 'unchecked' | null {
  try {
    let cur = fs.realpathSync(folder);
    const parts = path.relative(path.resolve(folder), abs).split(path.sep).filter(Boolean);
    if (!parts.length) return 'dir';
    for (let i = 0; i < parts.length; i++) {
      cur = path.join(cur, parts[i]);
      let st: fs.Stats;
      try { st = fs.lstatSync(cur); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOTDIR' ? 'unchecked' : null; }
      const last = i === parts.length - 1;
      if (st.isSymbolicLink()) return last ? 'link' : 'unchecked';
      if (!last && !st.isDirectory()) return 'unchecked';
      if (last) return st.isDirectory() ? 'dir' : 'file';
    }
    return null;
  } catch { return null; }
}

function defaultOnPath(name: string): boolean {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    try { fs.accessSync(path.join(dir, name), fs.constants.X_OK); return true; } catch { /* next */ }
  }
  return false;
}

/** package.json's script names, read through an open handle that refuses a link (and only if the folder's own path is clear of links). */
function defaultScripts(folder: string): string[] | null {
  let fd: number | null = null;
  try {
    if (defaultKind(path.join(folder, 'package.json'), folder) !== 'file') return null;
    fd = fs.openSync(path.join(fs.realpathSync(folder), 'package.json'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > 256 * 1024) return null;
    const buf = Buffer.alloc(st.size);
    fs.readSync(fd, buf, 0, st.size, 0);
    const j = JSON.parse(buf.toString('utf8')) as { scripts?: Record<string, unknown> };
    return j.scripts && typeof j.scripts === 'object' ? Object.keys(j.scripts) : [];
  } catch { return null; } finally { if (fd !== null) try { fs.closeSync(fd); } catch { /* closed */ } }
}
