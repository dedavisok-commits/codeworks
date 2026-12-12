import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from '../../config.js';
import { looksSecret } from '../../lib/secretish.js';
import { redactThenCut } from '../../lib/redactCut.js';
import { gitStr } from '../../services/gitops.js';
import { SECOND } from '../../services/accounts.js';
import { MEMORY_INDEX_MAX_BYTES, MEMORY_INDEX_MAX_LINES, readUnder } from '../rule-budget/budget.js';

/**
 * Helper memory: the private notes a helper (a subagent) keeps between sessions, in a folder named after the helper:
 * ~/.claude/agent-memory/<name>/ (every project), <project>/.claude/agent-memory/<name>/ (this project, shared through git) and
 * <project>/.claude/agent-memory-local/<name>/ (this project, kept out of git). The layout is Claude Code's, from its subagent
 * documentation; the three places are named here and only here.
 *
 * Safety: the three roots are fixed. A folder is named by a plain name found again by listing the root, never by a path from the
 * browser. Every part of a path is looked at with lstat and a link is never followed (a link is listed as a link; Clear moves the
 * link itself). Clear never deletes: it moves the folder into CodeWorks' own holding area, kept HOLD_DAYS days, and only when the
 * listing the person was shown still matches (the token). Note text is masked, and a note that looks like it holds a key is hidden.
 */

/** 'user' is the Main account's ~/.claude, 'user2' the claude2 account's folder (services/accounts.ts), each with its own helper memory. */
export type Scope = 'project' | 'local' | 'user' | 'user2';
export const SCOPES: readonly Scope[] = ['project', 'local', 'user', 'user2'];
export const SCOPE_TEXT: Record<Scope, string> = {
  project: 'this project, shared through git',
  local: 'this project, kept out of git',
  user: 'every project (your own ~/.claude)',
  user2: `every project (the ${path.basename(SECOND.dir)} account's folder)`,
};
export const HOLD_DAYS = 30;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const MAX_FOLDERS = 200;
const MAX_ENTRIES = 2000;
/** Per request, over every folder: how many folders are listed and how many entries are walked in all. */
const MAX_FOLDERS_ALL = 300;
const MAX_WALK_ALL = 20_000;
/** MEMORY.md is read (its lines counted) only up to this size; a bigger one is simply "longer" (the limit Claude loads is 25 KB). */
const MAX_INDEX_READ = 100 * 1024;
const MAX_DEPTH = 4;
const MAX_SHOWN_FILES = 50;
const MAX_NOTES = 100;
const MAX_NOTE = 64 * 1024;

const homeDir = () => process.env.CODEWORKS_TEST_CLAUDE_HOME || os.homedir();
export const heldRoot = () => path.join(DATA_DIR, 'helper-memory-held');

/** The three roots for a project (its real path), as [scope, base folder that must hold no link, root folder]. */
export function rootsOf(projectReal: string): Array<{ scope: Scope; base: string; root: string }> {
  return [
    { scope: 'project', base: path.join(projectReal, '.claude'), root: path.join(projectReal, '.claude', 'agent-memory') },
    { scope: 'local', base: path.join(projectReal, '.claude'), root: path.join(projectReal, '.claude', 'agent-memory-local') },
    { scope: 'user', base: path.join(homeDir(), '.claude'), root: path.join(homeDir(), '.claude', 'agent-memory') },
    { scope: 'user2', base: path.join(homeDir(), path.basename(SECOND.dir)), root: path.join(homeDir(), path.basename(SECOND.dir), 'agent-memory') },
  ];
}

/** A root that is a real folder (not a link, and its base not a link), or null. */
function openRoot(base: string, root: string): string | null {
  try {
    if (fs.lstatSync(base).isSymbolicLink() || !fs.lstatSync(base).isDirectory()) return null;
    const st = fs.lstatSync(root);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    return fs.realpathSync(root);
  } catch { return null; }
}

export interface Walked { seen: number; files: string[]; count: number; bytes: number; links: number; newest: number; truncated: boolean; listing: string }
/** Walk a helper's folder without following a link: file count, bytes, newest change, the first paths, and a fingerprint. */
export function walk(dir: string): Walked {
  const out: Walked = { seen: 0, files: [], count: 0, bytes: 0, links: 0, newest: 0, truncated: false, listing: '' };
  const parts: string[] = [];
  let seen = 0;
  const go = (abs: string, rel: string, depth: number) => {
    let names: string[];
    try { names = fs.readdirSync(abs).sort(); } catch { return; }
    for (const n of names) {
      if (++seen > MAX_ENTRIES) { out.truncated = true; return; }
      const a = path.join(abs, n);
      const r = rel ? `${rel}/${n}` : n;
      let st: fs.Stats;
      try { st = fs.lstatSync(a); } catch { continue; }
      if (st.isSymbolicLink()) { out.links++; parts.push(`l:${r}`); if (out.files.length < MAX_SHOWN_FILES) out.files.push(`${r} (a link)`); continue; }
      if (st.isDirectory()) { if (depth < MAX_DEPTH) go(a, r, depth + 1); else out.truncated = true; continue; }
      if (!st.isFile()) continue;
      out.count++; out.bytes += st.size; out.newest = Math.max(out.newest, st.mtimeMs);
      parts.push(`f:${r}:${st.size}:${Math.floor(st.mtimeMs)}`);
      if (out.files.length < MAX_SHOWN_FILES) out.files.push(r);
    }
  };
  go(dir, '', 0);
  out.seen = seen;
  out.listing = crypto.createHash('sha1').update(parts.join('\n')).digest('hex');
  return out;
}

export interface HelperFolder {
  scope: Scope; scopeText: string; name: string;
  /** Set when the entry is not a plain folder (a link, a file): then nothing below is filled in. */
  problem?: string;
  files: string[]; count: number; bytes: number; links: number; newest: number | null; truncated: boolean;
  index: null | { lines: number | null; bytes: number; longer: boolean };
  /** A helper definition with this name was found in the project's or the user's helpers folder. */
  defined: boolean;
  /** Files of this folder that git tracks (project scope only; null when git could not say). */
  tracked: number | null;
  /** What the Clear button must send back: it changes when anything in the folder changes. */
  token: string;
}
export interface HelperMemoryReport { project: string; folders: HelperFolder[]; roots: Array<{ scope: Scope; scopeText: string; found: boolean }>; limits: { lines: number; bytes: number }; holdDays: number; note: string }

/** Names of helpers that have a definition file in the project's or the user's helpers folder (plugin helpers are not looked at). */
function definedNames(projectReal: string): Set<string> {
  const out = new Set<string>();
  for (const dir of [path.join(projectReal, '.claude', 'agents'), path.join(homeDir(), '.claude', 'agents')]) {
    let names: string[];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.md')).slice(0, 300); } catch { continue; }
    for (const n of names) {
      out.add(n.replace(/\.md$/, ''));
      const r = readUnder(dir, [n], 8 * 1024);
      if (r && 'text' in r) {
        const m = /^name:[ \t]*["']?([A-Za-z0-9._:-]{1,100})/m.exec(r.text.slice(0, 2000));
        if (m) out.add(m[1]);
      }
    }
  }
  return out;
}

async function trackedCounts(projectReal: string): Promise<Map<string, number> | null> {
  try {
    const out = await gitStr(projectReal, ['ls-files', '-z', '--', '.claude/agent-memory']);
    const m = new Map<string, number>();
    for (const p of out.split('\0')) {
      const parts = p.split('/');
      if (parts.length >= 4 && parts[0] === '.claude' && parts[1] === 'agent-memory') m.set(parts[2], (m.get(parts[2]) ?? 0) + 1);
    }
    return m;
  } catch { return null; }
}

export async function listHelperMemory(projectReal: string, walkAll = MAX_WALK_ALL): Promise<HelperMemoryReport> {
  const folders: HelperFolder[] = [];
  const roots: HelperMemoryReport['roots'] = [];
  const defined = definedNames(projectReal);
  let tracked: Map<string, number> | null | undefined;
  const walkBudget = { left: walkAll };
  let listed = 0;
  for (const { scope, base, root } of rootsOf(projectReal)) {
    const real = openRoot(base, root);
    roots.push({ scope, scopeText: SCOPE_TEXT[scope], found: !!real });
    if (!real) continue;
    let names: string[];
    try { names = fs.readdirSync(real).sort(); } catch { continue; }
    for (const name of names.slice(0, MAX_FOLDERS)) {
      if (!NAME.test(name)) continue;
      if (++listed > MAX_FOLDERS_ALL) break;
      const abs = path.join(real, name);
      const empty = { scope, scopeText: SCOPE_TEXT[scope], name, files: [], count: 0, bytes: 0, links: 0, newest: null, truncated: false, index: null, defined: defined.has(name), tracked: null };
      let st: fs.Stats;
      try { st = fs.lstatSync(abs); } catch { continue; }
      if (st.isSymbolicLink()) { folders.push({ ...empty, problem: 'is a link, so it is not opened', token: crypto.createHash('sha1').update(`link:${name}`).digest('hex') }); continue; }
      if (!st.isDirectory()) { folders.push({ ...empty, problem: 'is not a folder', token: crypto.createHash('sha1').update(`file:${name}:${st.size}`).digest('hex') }); continue; }
      // Over every folder, only so much is walked in one request. A folder is walked whole (so its token is the one Clear computes) or not at all.
      if (walkBudget.left < MAX_ENTRIES) { folders.push({ ...empty, problem: 'was not counted: there is too much in the other folders to look at in one go, so it cannot be cleared from here yet', token: '' }); continue; }
      const w = walk(abs);
      walkBudget.left -= w.seen;
      const idx = readUnder(abs, ['MEMORY.md'], MAX_INDEX_READ);
      let index: HelperFolder['index'] = null;
      if (idx && 'text' in idx) {
        const lines = idx.text === '' ? 0 : idx.text.split('\n').length - (idx.text.endsWith('\n') ? 1 : 0);
        index = { lines, bytes: idx.bytes, longer: lines > MEMORY_INDEX_MAX_LINES || idx.bytes > MEMORY_INDEX_MAX_BYTES };
      } else if (idx) index = { lines: null, bytes: idx.bytes ?? 0, longer: (idx.bytes ?? 0) > MEMORY_INDEX_MAX_BYTES };
      let t: number | null = null;
      if (scope === 'project') { tracked ??= await trackedCounts(projectReal); t = tracked ? (tracked.get(name) ?? 0) : null; }
      folders.push({ ...empty, files: w.files, count: w.count, bytes: w.bytes, links: w.links, newest: w.newest || null, truncated: w.truncated, index, tracked: t, token: w.listing });
    }
  }
  return { project: projectReal, folders, roots, limits: { lines: MEMORY_INDEX_MAX_LINES, bytes: MEMORY_INDEX_MAX_BYTES }, holdDays: HOLD_DAYS, note: folders.length ? '' : 'No helper memory found. Helpers keep notes only when their definition asks for it.' };
}

export interface Note { file: string; bytes: number; text: string; hidden?: string }
/** The top-level .md notes of one helper folder, masked; one that looks like it holds a key is hidden behind a plain line. */
export function readNotes(projectReal: string, scope: Scope, name: string): { notes: Note[]; more: number } | { error: string; status: number } {
  const loc = locate(projectReal, scope, name);
  if ('error' in loc) return loc;
  let names: string[];
  try { names = fs.readdirSync(loc.abs).filter((n) => n.endsWith('.md')).sort(); } catch { return { notes: [], more: 0 }; }
  names.sort((a, b) => (a === 'MEMORY.md' ? -1 : b === 'MEMORY.md' ? 1 : a.localeCompare(b)));
  const notes: Note[] = [];
  for (const n of names.slice(0, MAX_NOTES)) {
    const r = readUnder(loc.abs, [n], MAX_NOTE);
    if (!r) continue;
    if ('why' in r) { notes.push({ file: n, bytes: r.bytes ?? 0, text: '', hidden: `${n} ${r.why}` }); continue; }
    if (looksSecret(r.text)) { notes.push({ file: n, bytes: r.bytes, text: '', hidden: 'Hidden: this note looks like it holds a key or password.' }); continue; }
    const m = redactThenCut(r.text, 20_000, { lineCut: 'ellipsis' });
    notes.push(m.stillSecret ? { file: n, bytes: r.bytes, text: '', hidden: 'Hidden: this note looks like it holds a key or password.' } : { file: n, bytes: r.bytes, text: m.text });
  }
  return { notes, more: Math.max(0, names.length - MAX_NOTES) };
}

/** The helper folder asked for, found again by listing its root (never a path from the caller). */
function locate(projectReal: string, scope: Scope, name: string): { abs: string; real: string } | { error: string; status: number } {
  if (!SCOPES.includes(scope)) return { error: 'scope must be project, local, user or user2', status: 400 };
  if (typeof name !== 'string' || !NAME.test(name)) return { error: 'That is not a helper folder name.', status: 400 };
  const r = rootsOf(projectReal).find((x) => x.scope === scope)!;
  const real = openRoot(r.base, r.root);
  if (!real) return { error: 'There is no helper memory of that kind here.', status: 404 };
  let names: string[];
  try { names = fs.readdirSync(real); } catch { return { error: 'There is no helper memory of that kind here.', status: 404 }; }
  if (!names.includes(name)) return { error: `There is no helper memory folder named ${name}.`, status: 404 };
  const abs = path.join(real, name);
  let st: fs.Stats;
  try { st = fs.lstatSync(abs); } catch { return { error: `There is no helper memory folder named ${name}.`, status: 404 }; }
  if (st.isSymbolicLink() || !st.isDirectory()) return { error: `${name} is a link or not a folder, so notes are not opened.`, status: 409 };
  return { abs, real };
}

const projectHash = (projectReal: string) => crypto.createHash('sha1').update(projectReal).digest('hex').slice(0, 10);

/**
 * Move a helper's folder into the holding area (kept HOLD_DAYS days; copy to another filesystem, then remove, when a rename can't
 * cross). Only when `token` is the one the listing gave for the folder as it is now. A link is moved as the link, never followed.
 * Returns where it went.
 */
export async function clearHelperMemory(projectReal: string, scope: Scope, name: string, token: unknown, now = Date.now()): Promise<{ held: string; from: string; restoreAs: string; root: string; warning?: string } | { error: string; status: number }> {
  if (typeof token !== 'string' || !/^[0-9a-f]{40}$/.test(token)) return { error: 'Clear needs the listing you were shown (reload the block and try again).', status: 400 };
  if (!SCOPES.includes(scope)) return { error: 'scope must be project, local, user or user2', status: 400 };
  if (typeof name !== 'string' || !NAME.test(name)) return { error: 'That is not a helper folder name.', status: 400 };
  const r = rootsOf(projectReal).find((x) => x.scope === scope)!;
  const real = openRoot(r.base, r.root);
  if (!real) return { error: 'There is no helper memory of that kind here.', status: 404 };
  let names: string[];
  try { names = fs.readdirSync(real); } catch { return { error: 'There is no helper memory of that kind here.', status: 404 }; }
  if (!names.includes(name)) return { error: `There is no helper memory folder named ${name}.`, status: 404 };
  const abs = path.join(real, name);
  let st: fs.Stats;
  try { st = fs.lstatSync(abs); } catch { return { error: `There is no helper memory folder named ${name}.`, status: 404 }; }
  const now2 = st.isSymbolicLink() ? crypto.createHash('sha1').update(`link:${name}`).digest('hex')
    : st.isDirectory() ? walk(abs).listing : crypto.createHash('sha1').update(`file:${name}:${st.size}`).digest('hex');
  if (now2 !== token) return { error: 'The folder changed since you looked. Nothing was moved; the list is reloaded.', status: 409 };
  // The holding area must be a real folder of ours, never a link (a planted link would send the notes elsewhere).
  try {
    fs.mkdirSync(heldRoot(), { recursive: true, mode: 0o700 });
    const hs = fs.lstatSync(heldRoot());
    if (hs.isSymbolicLink() || !hs.isDirectory()) return { error: 'CodeWorks\' holding folder for moved-aside notes is a link or not a folder, so nothing was moved.', status: 409 };
  } catch (e) { return { error: `CodeWorks can't use its holding folder (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}), so nothing was moved.`, status: 500 }; }
  const held = path.join(heldRoot(), `${now}__${projectHash(projectReal)}__${scope}__${name}`);
  // Step 1, atomic and on the same filesystem: take it out of the list under a name no listing shows (names never start with a dot).
  const clearing = path.join(real, `.cw-clearing-${now}-${name}`);
  try { fs.renameSync(abs, clearing); } catch (e) { return { error: `The folder could not be moved aside (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); nothing was changed.`, status: 500 }; }
  // Step 2: into the holding area (a rename, or a copy that keeps links as links when the holding folder is on another filesystem).
  try { fs.renameSync(clearing, held); return { held, from: abs, restoreAs: name, root: real }; } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') { try { fs.renameSync(clearing, abs); } catch { /* it stays under its clearing name */ } return { error: `The folder could not be moved to the holding area (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); it was put back.`, status: 500 }; }
  }
  try { fs.cpSync(clearing, held, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true }); } catch (e) {
    try { fs.rmSync(held, { recursive: true, force: true }); } catch { /* a partial copy may stay */ }
    try { fs.renameSync(clearing, abs); } catch { /* it stays under its clearing name */ }
    return { error: `The folder could not be copied to the holding area (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); it was put back.`, status: 500 };
  }
  // Step 3: remove the original (a link inside is removed as a link; nothing is followed). A failure here is a warning, not an error: the copy is safe.
  try { fs.rmSync(clearing, { recursive: true, force: true }); } catch (e) {
    return { held, from: abs, restoreAs: name, root: real, warning: `The copy is safe, but the original was only partly removed (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}); what is left is in ${clearing}.` };
  }
  return { held, from: abs, restoreAs: name, root: real };
}

const HELD = /^(\d{13})__([0-9a-f]{10})__(project|local|user|user2)__/;
/** Remove held folders older than HOLD_DAYS (or, with a project, every held folder of that project). Returns how many went. */
export function pruneHeld(now: number, onlyProject?: string): number {
  if (onlyProject !== undefined) { try { onlyProject = fs.realpathSync(onlyProject); } catch { /* as given */ } }
  let names: string[];
  try { names = fs.readdirSync(heldRoot()); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    const m = HELD.exec(name);
    if (!m) continue;
    const old = now - Number(m[1]) > HOLD_DAYS * 86_400_000;
    // An every-project (user) folder belongs to no project, so Delete project leaves it.
    const mine = onlyProject !== undefined && m[2] === projectHash(onlyProject) && m[3] !== 'user' && m[3] !== 'user2';
    if (!old && !mine) continue;
    try { fs.rmSync(path.join(heldRoot(), name), { recursive: true, force: true }); n++; } catch { /* left for the next time */ }
  }
  return n;
}
