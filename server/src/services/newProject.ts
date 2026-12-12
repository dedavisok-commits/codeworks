import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from '../config.js';
import { readAccessConfig } from '../lib/cfAccess.js';
import { knownOwnerName, profile } from '../profile/index.js';
import { SAFE_GIT } from './projects.js';
import { projectTreeProblem, treePathProblem, treeProblem, writeTree } from '../lib/safeTree.js';
import { pointerOf, refreshIndexSoon, withPointer } from './rulesIndex.js';

const run = promisify(execFile);

/**
 * New project and Rules & memory. A new project is a folder under a project root with git and a
 * CLAUDE.md made from his main CLAUDE.md (~/.claude/CLAUDE.md): a section of it is copied only when he ticks it (they
 * apply everywhere anyway). No section is copied on its own any more: the one that said it must spread to every folder
 * (the off-limits rule) was removed, so `required` is always
 * false. Near its top it gets the rules index's pointer block instead (services/rulesIndex.ts), and the index is
 * refreshed in the background once the project is made. His own text goes under "Project notes". Memory entries go where
 * Claude Code keeps that folder's memory:
 * ~/.claude/projects/<folder with every non-alphanumeric character as "-">/memory/, one file each plus MEMORY.md.
 */

/** Where ~/.claude is. Unit tests point it at a throwaway folder (only the test harness sets this variable). */
const home = () => process.env.CODEWORKS_TEST_CLAUDE_HOME || os.homedir();
export const MAIN_CLAUDE_MD = () => path.join(home(), '.claude', 'CLAUDE.md');
export const PROJECT_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MAX_TEXT = 64 * 1024;

/**
 * Folder names the project scanner skips (SKIP in services/projects.ts listProjectDirs; keep the two the same). A project
 * made with one of these names would never show on Home or in the project list. Hidden names ("." first) are already
 * refused by PROJECT_NAME.
 */
const SCANNER_SKIPS = new Set(['node_modules', 'vendor', 'lost+found']);

/** Why a new project can't have this name, or null when it can. */
export function projectNameProblem(name: string): string | null {
  if (!PROJECT_NAME.test(name)) return 'Use letters, numbers, dots, dashes or underscores for the name (up to 64), starting with a letter or number';
  if (SCANNER_SKIPS.has(name)) return `"${name}" is a name the project list skips (it is kept for dependency folders), so the project would never show; pick another name`;
  return null;
}

/** One "## " section of the main CLAUDE.md. `required` is always false now (see above); the interface still reads it. */
export interface Section { id: string; title: string; text: string; required: boolean; why?: string }

/** The main CLAUDE.md's "## " sections (each with its "### " parts), in order. Text before the first one is left out. */
export function parseSections(md: string): Section[] {
  const out: Section[] = [];
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let cur: string[] | null = null;
  let inFence = false;
  const flush = () => {
    if (!cur) return;
    const text = cur.join('\n').replace(/\n+$/, '') + '\n';
    const title = cur[0].replace(/^##\s+/, '').trim();
    const id = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || `section-${out.length + 1}`;
    out.push({ id: out.some((s) => s.id === id) ? `${id}-${out.length + 1}` : id, title, text, required: false });
  };
  for (const l of lines) {
    if (/^```/.test(l)) inFence = !inFence;
    if (!inFence && /^##\s+/.test(l) && !/^###/.test(l)) { flush(); cur = [l]; continue; }
    if (cur) cur.push(l);
  }
  flush();
  return out;
}

/** The new project's CLAUDE.md: a title, the copied sections, then the owner's own notes. */
export function buildClaudeMd(name: string, sections: Section[], notes: string): string {
  const parts = [`# ${name}`, ...sections.map((s) => s.text.trimEnd())];
  if (notes.trim()) parts.push(`## Project notes\n\n${notes.trim()}`);
  return parts.join('\n\n') + '\n';
}

/** Claude Code's memory folder for a project folder. */
export function memoryDirFor(projectDir: string, homeDir = home()): string {
  return path.join(homeDir, '.claude', 'projects', projectDir.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
}

export const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference'] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];
export interface MemoryEntry { name: string; description: string; type: MemoryType; body: string }
export interface MemoryFile extends MemoryEntry { file: string; /** its title in MEMORY.md ("- [Title](file.md) — …"), when listed there */ title?: string }

export const memorySlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'note';

/** One memory file, in the format Claude Code's memory uses (frontmatter: name, description, metadata.type). */
export function memoryFileText(e: MemoryEntry): string {
  const q = (s: string) => JSON.stringify(s.replace(/[\r\n]+/g, ' ').trim());
  return `---\nname: ${memorySlug(e.name)}\ndescription: ${q(e.description || e.name)}\nmetadata:\n  type: ${e.type}\n---\n\n${e.body.trim()}\n`;
}

export function validateEntry(x: unknown): MemoryEntry | string {
  const e = x as Partial<MemoryEntry> | null;
  if (!e || typeof e.name !== 'string' || !e.name.trim()) return 'Each memory entry needs a title';
  if (typeof e.body !== 'string' || !e.body.trim()) return `"${e.name.trim()}" needs some text`;
  const type = (MEMORY_TYPES as readonly string[]).includes(String(e.type)) ? e.type as MemoryType : 'project';
  if (e.name.length > 120 || (e.description ?? '').length > 300 || e.body.length > MAX_TEXT) return `"${e.name.trim().slice(0, 40)}" is too long`;
  return { name: e.name.trim(), description: typeof e.description === 'string' ? e.description.trim() : '', type, body: e.body };
}

/** A path that must be a plain file or not exist yet: never a link (a planted link must not redirect a write). */
function assertNoLink(p: string) {
  try { if (fs.lstatSync(p).isSymbolicLink()) throw Object.assign(new Error(`${p} is a link; refusing to write through it`), { statusCode: 400 }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
}

/** Write a file atomically (temporary name, then rename), refusing links. */
export function writeFileSafe(p: string, text: string) {
  assertNoLink(p);
  const tmp = `${p}.cw-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o644 });
  try { fs.renameSync(tmp, p); } catch (e) { try { fs.unlinkSync(tmp); } catch { /* already gone */ } throw e; }
}

/** A memory folder's path (~/.claude/projects, the project's folder there, memory/, MEMORY.md) must hold no links. */
function assertMemoryPathNoLinks(dir: string) {
  for (const d of [path.dirname(path.dirname(dir)), path.dirname(dir), dir, path.join(dir, 'MEMORY.md')]) assertNoLink(d);
}

/** Add memory entries: one file each (a new name when taken) and a line each in MEMORY.md. Returns the files written. */
export function addMemories(dir: string, entries: MemoryEntry[]): string[] {
  if (!entries.length) return [];
  assertMemoryPathNoLinks(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const index = path.join(dir, 'MEMORY.md');
  assertNoLink(index);
  let idx = fs.existsSync(index) ? fs.readFileSync(index, 'utf8') : '';
  const written: string[] = [];
  for (const e of entries) {
    const base = memorySlug(e.name);
    let file = `${base}.md`;
    for (let n = 2; fs.existsSync(path.join(dir, file)) || written.includes(file); n++) file = `${base}-${n}.md`;
    writeFileSafe(path.join(dir, file), memoryFileText(e));
    written.push(file);
    const hook = (e.description || e.body).replace(/\s+/g, ' ').trim().slice(0, 140);
    idx = `${idx.replace(/\n*$/, idx ? '\n' : '')}- [${e.name.replace(/[[\]]/g, '')}](${file}) — ${hook}\n`;
  }
  writeFileSafe(index, idx);
  return written;
}

/**
 * A frontmatter value as written: a double-quoted one is a JSON/YAML string (memoryFileText and Claude Code write
 * description: "say \\"hi\\""), so its escapes are read back; a single-quoted one has '' for a quote; else as is.
 */
export function frontmatterValue(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try { const x: unknown = JSON.parse(v); if (typeof x === 'string') return x; } catch { /* not JSON: just the quotes off */ }
    return v.slice(1, -1);
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

/**
 * One plain file's text from a folder (already real), or null: never through a link (O_NOFOLLOW), never waiting on a FIFO or
 * device (O_NONBLOCK, then the handle must be a plain file), at most `max` bytes, and only while the folder it opened in is
 * still the folder asked for.
 */
function readPlainText(realDir: string, name: string, max: number): string | null {
  const full = path.join(realDir, name);
  let fd: number;
  try { fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    if (fs.realpathSync(path.dirname(full)) !== realDir) return null;
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < buf.length) { const n = fs.readSync(fd, buf, got, buf.length - got, got); if (n <= 0) break; got += n; }
    return buf.subarray(0, got).toString('utf8');
  } catch { return null; } finally { fs.closeSync(fd); }
}

/** The memory entries a folder has (its MEMORY.md and the files beside it). */
export function readMemories(dir: string): { index: string | null; entries: MemoryFile[] } {
  let names: string[];
  let realDir: string;
  try { realDir = fs.realpathSync(dir); names = fs.readdirSync(realDir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md').sort(); } catch { return { index: null, entries: [] }; }
  const entries: MemoryFile[] = [];
  for (const file of names.slice(0, 500)) {
    try {
      const t = readPlainText(realDir, file, MAX_TEXT);
      if (t === null) continue;
      const fm = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(t);
      const get = (k: string) => fm ? frontmatterValue(new RegExp(`^\\s*${k}:\\s*(.*)$`, 'm').exec(fm[1])?.[1] ?? '') : '';
      const type = get('type');
      entries.push({ file, name: get('name') || file.replace(/\.md$/, ''), description: get('description'), type: (MEMORY_TYPES as readonly string[]).includes(type) ? type as MemoryType : 'project', body: (fm ? fm[2] : t).trim() });
    } catch { /* unreadable: skip */ }
  }
  const index = readPlainText(realDir, 'MEMORY.md', MAX_TEXT * 4);
  for (const m of (index ?? '').matchAll(/^\s*-\s*\[([^\]]+)\]\(([^)]+)\)/gm)) { const e = entries.find((x) => x.file === m[2].trim()); if (e && !e.title) e.title = m[1].trim(); }
  return { index, entries };
}

export interface CreateRequest {
  root: string; name: string; optional: string[]; notes: string; memories: MemoryEntry[];
  /** Builds the CLAUDE.md from the ticked sections (in the main file's order); default buildClaudeMd. */
  claudeMd?: (name: string, chosen: Section[], notes: string) => string;
  /** More files for the first commit, by name in the new folder (plain names only, e.g. ".gitignore"). */
  files?: Record<string, string>;
  /**
   * More files for the first commit by path from the project's top, folders allowed (lib/safeTree.ts: no `..`, no `.git`, no
   * links, nothing overwritten, size limits). Not CLAUDE.md, and no path that is one of `files`. Written before `git add`.
   */
  tree?: Record<string, string>;
  /** The first commit's message (default "New project: CLAUDE.md"). */
  commitMessage?: string;
  /** Made by the e2e run (lib/testRuns.ts isTestRun), to be thrown away after it: it gets the pointer block, but the rules
   *  index is not refreshed for it (services/rulesIndex.ts). */
  testRun?: boolean;
}

/**
 * Why the new project's memory folder can't be used, or null. Claude Code turns every character but letters and numbers
 * into "-", so parts-app, parts_app and parts.app (or shop/parts and shop-parts) share one folder in
 * ~/.claude/projects (memory and transcripts): never add a new project to one that is already there (any folder that
 * has had a session has it, even before it has memory/), or that a folder beside it, or beside its parent, would use.
 */
function memoryClash(dir: string, mem: string, homeDir: string): string | null {
  const parent = path.dirname(dir);
  let twin: string | undefined;
  for (const where of [parent, path.dirname(parent)]) {
    try { twin = fs.readdirSync(where).map((n) => path.join(where, n)).find((p) => p !== dir && memoryDirFor(p, homeDir) === mem); } catch { /* can't be listed: no name to give */ }
    if (twin) break;
  }
  let memExists = true;
  try { fs.lstatSync(path.dirname(mem)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; memExists = false; }
  if (!memExists && !twin) return null;
  const whose = twin ? `${twin} already uses it` : 'it already exists (another folder whose path gives the same name there, or a project that was removed)';
  return `Claude Code would keep this project's memory and transcripts in ${path.dirname(mem)}, and ${whose}. The two would share them; pick another name.`;
}

/** The first folder on the way down to p that doesn't exist yet (what a recursive mkdir of p would make). */
function firstMissing(p: string): string {
  let top = p;
  while (path.dirname(top) !== top && !fs.existsSync(path.dirname(top))) top = path.dirname(top);
  return top;
}

/** A name or email as git keeps it: no control characters and no angle brackets (git drops those), trimmed. */
const identPart = (v: string) => v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 200);

/**
 * Who a project's commits are by when git knows nobody here (on a client server the first commit
 * failed with "Author identity unknown"): the owner's name (the profile's full name, else the name typed at setup, else
 * "CodeWorks user") and email (the one Cloudflare Access lets in on a client server, from access.json, else this
 * account on this server, as git itself would guess it).
 */
export function fallbackGitIdentity(dataDir = DATA_DIR): { name: string; email: string } {
  const typed = identPart(profile().ownerFullName ?? knownOwnerName(dataDir) ?? '');
  const name = /[\p{L}\p{N}]/u.test(typed) ? typed : 'CodeWorks user'; // git refuses a name of only punctuation
  const access = readAccessConfig(dataDir);
  let user = 'codeworks';
  try { user = os.userInfo().username || user; } catch { /* no passwd entry: the neutral name */ }
  const own = identPart(`${user}@${os.hostname() || 'localhost'}`).replace(/\s+/g, '');
  const email = 'config' in access ? identPart(access.config.email).replace(/\s+/g, '') : '';
  return { name, email: /^[^@\s]+@[^@\s]+$/.test(email) ? email : own };
}

/**
 * git can't tell who is committing in dir (no user.name or user.email anywhere, nothing it can work out): set the missing
 * one for this repo only (git config in the project, never --global), so the first commit can't fail on it. An identity
 * git already has (the owner's box has a global one, or GIT_AUTHOR_* in the environment) is left exactly as it is.
 * Answers what was set, or null.
 */
export async function ensureGitIdentity(dir: string, identity: () => { name: string; email: string } = fallbackGitIdentity): Promise<string | null> {
  const known = async () => {
    for (const v of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
      try { await run('git', ['var', v], { cwd: dir }); } catch { return false; }
    }
    return true;
  };
  if (await known()) return null;
  const has = async (key: string) => {
    try { return (await run('git', ['config', '--get', key], { cwd: dir })).stdout.trim() !== ''; } catch { return false; }
  };
  const id = identity();
  const set: string[] = [];
  if (!(await has('user.name'))) { await run('git', ['config', 'user.name', id.name], { cwd: dir }); set.push(`name ${id.name}`); }
  if (!(await has('user.email'))) { await run('git', ['config', 'user.email', id.email], { cwd: dir }); set.push(`email ${id.email}`); }
  return set.length ? set.join(', ') : null;
}

/**
 * Make the folder, its CLAUDE.md (with the rules index's pointer block near its top, when this server has an index; when its
 * block can't be read, without it, and pointerNote says why), git with a first commit, and the memory entries, then start
 * the index's refresh in the background (never awaited; never for an e2e run's project, r.testRun). Nothing is
 * overwritten: an existing folder, a name the project list skips, or a memory folder another folder already has is refused
 * before anything is written. If the CLAUDE.md or the memory can't be written, what this call made (the new folder, the
 * new memory folder) is removed again. A git failure leaves the project made and is reported in gitError.
 */
export async function createProject(r: CreateRequest, sections: Section[], homeDir = home()): Promise<{ dir: string; claudeMd: string; memory: string[]; commit: string | null; gitError: string | null; gitIdentity: string | null; pointerNote: string | null }> {
  const bad = projectNameProblem(r.name);
  if (bad) throw Object.assign(new Error(bad), { statusCode: 400 });
  const dir = path.join(fs.realpathSync(r.root), r.name);
  if (fs.existsSync(dir)) throw Object.assign(new Error(`${dir} already exists`), { statusCode: 409 });
  const mem = memoryDirFor(dir, homeDir);
  assertMemoryPathNoLinks(mem);
  const clash = memoryClash(dir, mem, homeDir);
  if (clash) throw Object.assign(new Error(clash), { statusCode: 409 });
  const chosen = sections.filter((s) => r.optional.includes(s.id));
  const pointer = pointerOf();
  const built = (r.claudeMd ?? buildClaudeMd)(r.name, chosen, r.notes);
  const claudeMd = pointer && 'block' in pointer ? withPointer(built, pointer.block) : built;
  const pointerNote = pointer && 'note' in pointer ? pointer.note : null;
  if (pointerNote) console.warn(`New project ${r.name}: ${pointerNote}`);
  const files = Object.entries(r.files ?? {});
  for (const [f] of files) if (f === 'CLAUDE.md' || f !== path.basename(f) || f === '.' || f === '..' || f === '.git') throw Object.assign(new Error(`Can't add ${f} to a new project`), { statusCode: 400 });
  const tree = r.tree ?? {};
  const treeBad = treeProblem(tree);
  if (treeBad) throw Object.assign(new Error(`Can't add those files to a new project: ${treeBad}`), { statusCode: 400 });
  for (const t of Object.keys(tree)) {
    if (t.toLowerCase() === 'claude.md' || files.some(([f]) => f.toLowerCase() === t.toLowerCase())) throw Object.assign(new Error(`Can't add ${t} to a new project: the project already gets a file of that name`), { statusCode: 400 });
    if (treePathProblem(t)) throw Object.assign(new Error(`Can't add ${t} to a new project`), { statusCode: 400 });
    const forbidden = projectTreeProblem(t);
    if (forbidden) throw Object.assign(new Error(`Can't add those files to a new project: ${forbidden}`), { statusCode: 400 });
  }
  const memTop = firstMissing(mem);
  fs.mkdirSync(dir, { mode: 0o755 }); // not recursive: the root exists, and only this one folder is made
  let memory: string[];
  try {
    writeFileSafe(path.join(dir, 'CLAUDE.md'), claudeMd);
    for (const [f, text] of files) writeFileSafe(path.join(dir, f), text);
    writeTree(dir, tree);
    memory = addMemories(mem, r.memories);
  } catch (e) {
    // Only what this call made: the folder (mkdir above is not recursive, so it is new) and the memory folders it added.
    for (const made of [dir, memTop]) { try { fs.rmSync(made, { recursive: true, force: true }); } catch { /* the first error is the one to report */ } }
    throw e;
  }
  let commit: string | null = null;
  let gitError: string | null = null;
  let gitIdentity: string | null = null;
  let step = 'git init';
  try {
    await run('git', ['init', '-q'], { cwd: dir });
    step = 'git config (a name and email for the commits)';
    gitIdentity = await ensureGitIdentity(dir);
    step = 'git add';
    // GIT_LITERAL_PATHSPECS: a file name is a file name, never a pathspec (":(glob)", "*"), whatever a feature put in the tree.
    const literal = { ...process.env, GIT_LITERAL_PATHSPECS: '1' };
    await run('git', [...SAFE_GIT, 'add', '--', 'CLAUDE.md', ...files.map(([f]) => f)], { cwd: dir, env: literal, timeout: 20_000 });
    // -f: a file of the tree the tree's own .gitignore would skip is still part of what was asked for.
    if (Object.keys(tree).length) await run('git', [...SAFE_GIT, 'add', '-f', '--', ...Object.keys(tree)], { cwd: dir, env: literal, timeout: 20_000 });
    step = 'git commit';
    await run('git', [...SAFE_GIT, '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', r.commitMessage ?? 'New project: CLAUDE.md'], { cwd: dir, timeout: 20_000 });
    step = 'git rev-parse';
    commit = (await run('git', ['rev-parse', '--short', 'HEAD'], { cwd: dir })).stdout.trim();
  } catch (e) {
    // git missing, no identity (one that couldn't be set), signing or a hook failed: the project is still made; the caller shows why there's no commit.
    const err = e as Error & { code?: unknown; stderr?: string };
    gitError = `${step} failed: ${err.code === 'ENOENT' ? 'git is not installed (or not on the PATH)' : (err.stderr?.trim() || err.message)}`.slice(0, 500);
  }
  if (!r.testRun) refreshIndexSoon(`the new project ${r.name}`);
  return { dir, claudeMd, memory, commit, gitError, gitIdentity, pointerNote };
}

const sha1 = (t: string) => crypto.createHash('sha1').update(t).digest('hex');

/**
 * What a CLAUDE.md is: 'missing' only when it truly isn't there (ENOENT); 'ok' with its text and hash; otherwise it is
 * there but can't be shown ('too-large', 'not-a-file' including a link, 'unreadable'), with the reason in error. Only an
 * 'ok' file (same hash) or a 'missing' one is ever saved over.
 */
export type ClaudeMdState = 'ok' | 'missing' | 'too-large' | 'not-a-file' | 'unreadable';
export interface ClaudeMd { state: ClaudeMdState; text: string | null; hash: string | null; error?: string }

/** CLAUDE.md of a project folder, with a hash so a save never overwrites a change made meanwhile. */
export function readClaudeMd(dir: string): ClaudeMd { return readRuleFile(dir, 'CLAUDE.md'); }

/** A rules file of a project folder by its plain file name (CLAUDE.md, AGENTS.md): readClaudeMd's reading, refusing links, non-files and big files. */
export function readRuleFile(dir: string, name: string): ClaudeMd {
  const p = path.join(dir, name);
  const no = (state: ClaudeMdState, error?: string): ClaudeMd => ({ state, text: null, hash: null, ...(error ? { error } : {}) });
  let st: fs.Stats;
  try { st = fs.lstatSync(p); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? no('missing') : no('unreadable', `${name} can't be looked at (${code ?? (e as Error).message}), so it is left alone.`);
  }
  if (st.isSymbolicLink()) return no('not-a-file', `${name} is a link; CodeWorks does not open or save through links, so it is left alone.`);
  if (!st.isFile()) return no('not-a-file', `${name} is not a plain file, so it is left alone.`);
  if (st.size > MAX_TEXT * 4) return no('too-large', `${name} is ${Math.ceil(st.size / 1024)} KB, more than the ${MAX_TEXT * 4 / 1024} KB this window opens, so it is left alone. Edit it some other way.`);
  try {
    const t = fs.readFileSync(p, 'utf8');
    return { state: 'ok', text: t, hash: sha1(t) };
  } catch (e) {
    return no('unreadable', `${name} is there but can't be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}), so it is left alone.`);
  }
}

/**
 * Make a file that must not exist yet, atomically: a temporary file hard-linked into place, which fails when anything
 * is there (no rename over it). False when something is there. A filesystem without hard links gets an exclusive write.
 */
export function createFileExclusive(p: string, text: string): boolean {
  const tmp = `${p}.cw-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o644 });
  try {
    try { fs.linkSync(tmp, p); return true; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return false;
      if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') throw e;
    }
    try { fs.writeFileSync(p, text, { flag: 'wx', mode: 0o644 }); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e; }
  } finally { try { fs.unlinkSync(tmp); } catch { /* already gone */ } }
}

/**
 * Save CLAUDE.md only over the version the window opened (same hash), or make it when it truly isn't there (baseHash
 * null). Anything else (changed meanwhile, made meanwhile, too large, not a plain file, unreadable) is a conflict with
 * the current state, and nothing is written.
 */
export function saveClaudeMd(dir: string, text: string, baseHash: string | null): { hash: string } | { conflict: ClaudeMd } {
  const p = path.join(dir, 'CLAUDE.md');
  const body = text.endsWith('\n') ? text : `${text}\n`;
  // Counted in bytes, as readClaudeMd does: a save it could not open again afterwards is refused.
  if (Buffer.byteLength(body, 'utf8') > MAX_TEXT * 4) throw Object.assign(new Error('CLAUDE.md is too long'), { statusCode: 413 });
  const now = readClaudeMd(dir);
  if (now.state === 'missing' && baseHash === null) {
    if (!createFileExclusive(p, body)) return { conflict: readClaudeMd(dir) };
  } else if (now.state === 'ok' && now.hash === baseHash) {
    writeFileSafe(p, body);
  } else return { conflict: now };
  return { hash: sha1(body) };
}
