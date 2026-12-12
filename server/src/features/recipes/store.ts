import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';
import { memorySlug, validateEntry, type MemoryEntry } from '../../services/newProject.js';
import { readTreeFile, treePathProblem, writeTree } from '../../lib/safeTree.js';

/**
 * Where recipes are kept: CodeWorks' own data folder, never a project, so a session can't change a recipe by
 * editing its project (the reason services/upNext.ts keeps its data out of projects). One folder per recipe:
 *
 *   <DATA_DIR>/recipes/<id>/recipe.json    what it is (RecipeMeta)
 *   <DATA_DIR>/recipes/<id>/files/<tree>   the saved files, by their path in the project
 *
 * The same shape can be a plain folder inside a course repository later. Written once and never changed except for its
 * test result; "Apply" reads it and never changes it.
 */

export const RECIPE_ID = /^[a-z0-9][a-z0-9-]{0,60}$/;
export const NAME_MAX = 80;
export const DESCRIPTION_MAX = 500;
export const COMMAND_MAX = 500;

export interface RecipeFileInfo { path: string; bytes: number; sha256: string }
export interface RecipeCheck { name: string; ok: boolean; detail: string }
export interface RecipeTest {
  /** When the checks last ran (ms). */
  at: number;
  ok: boolean;
  checks: RecipeCheck[];
  /** The result of the recipe's own test command, when its owner pressed Run: kept apart from the built-in checks. */
  command?: { at: number; ok: boolean; exit: number | null; output: string; sandboxed?: boolean };
}
export interface RecipeMeta {
  schema: 1;
  id: string;
  name: string;
  description: string;
  createdAt: number;
  /** The versions it was made with: CodeWorks' and Claude Code's (null when Claude Code isn't on this server's path). */
  madeWith: { codeworks: string; claudeCode: string | null };
  /** The folder name of the project it was made from (never its path). */
  from: string;
  files: RecipeFileInfo[];
  memories: MemoryEntry[];
  /** The project's window layout (the worksheet's saved layout), or null. */
  layout: unknown | null;
  /** A command that tests the project; only ever run when its owner presses Run, after seeing it in full. */
  testCommand: string | null;
  test: RecipeTest | null;
}

export const recipesDir = () => path.join(DATA_DIR, 'recipes');
const recipeDir = (id: string) => path.join(recipesDir(), id);

export const sha256 = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

/** A new id from the name: its words, then four random hex digits (so two recipes never share one). */
export function newRecipeId(name: string): string {
  const words = memorySlug(name).replace(/^-+/, '').slice(0, 40).replace(/-+$/, '') || 'recipe';
  return `${words}-${crypto.randomBytes(2).toString('hex')}`;
}

function ensureDir() { fs.mkdirSync(recipesDir(), { recursive: true, mode: 0o700 }); }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
/** Why a recipe's saved test result isn't one (its shape), or null. */
function testProblem(t: unknown): string | null {
  if (!isObj(t) || typeof t.at !== 'number' || typeof t.ok !== 'boolean' || !Array.isArray(t.checks) || t.checks.length > 20) return 'shape';
  for (const c of t.checks) if (!isObj(c) || !str(c.name, 200) || typeof c.ok !== 'boolean' || !str(c.detail, 2000)) return 'a check';
  if (t.command !== undefined) {
    const c = t.command;
    if (!isObj(c) || typeof c.at !== 'number' || typeof c.ok !== 'boolean' || !(c.exit === null || typeof c.exit === 'number') || !str(c.output, 8192) || !(c.sandboxed === undefined || typeof c.sandboxed === 'boolean')) return 'command result';
  }
  return null;
}

/** Why a parsed recipe.json isn't a recipe (every field checked: it is a file a session could write), or null. */
export function metaProblem(j: Partial<RecipeMeta>, id: string): string | null {
  if (j.schema !== 1 || j.id !== id) return 'schema or id';
  if (typeof j.name !== 'string' || !j.name || j.name.length > NAME_MAX) return 'name';
  if (typeof j.description !== 'string' || j.description.length > DESCRIPTION_MAX) return 'description';
  if (typeof j.createdAt !== 'number' || !Number.isFinite(j.createdAt)) return 'createdAt';
  if (!isObj(j.madeWith) || typeof j.madeWith.codeworks !== 'string' || !(j.madeWith.claudeCode === null || typeof j.madeWith.claudeCode === 'string')) return 'madeWith';
  if (typeof j.from !== 'string' || j.from.length > 200) return 'from';
  if (!Array.isArray(j.files) || j.files.length > 400) return 'files';
  for (const f of j.files) if (!isObj(f) || typeof f.path !== 'string' || treePathProblem(f.path) || typeof f.bytes !== 'number' || typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) return 'a file entry';
  if (!Array.isArray(j.memories) || j.memories.length > 100) return 'memories';
  for (const m of j.memories) { if (typeof validateEntry(m) === 'string') return 'a memory entry'; }
  if (j.layout !== null && j.layout !== undefined && JSON.stringify(j.layout).length > 64 * 1024) return 'layout';
  if (!(j.testCommand === null || (typeof j.testCommand === 'string' && j.testCommand.length <= COMMAND_MAX))) return 'testCommand';
  if (j.test !== null && j.test !== undefined && testProblem(j.test)) return 'test';
  return null;
}

/** One recipe's meta, or null when it isn't there or can't be read as one. */
export function readMeta(id: string): RecipeMeta | null {
  if (!RECIPE_ID.test(id)) return null;
  try {
    const dir = recipeDir(id);
    if (!fs.lstatSync(dir).isDirectory()) return null;
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'recipe.json'), 'utf8')) as Partial<RecipeMeta>;
    if (metaProblem(j, id)) return null;
    return j as RecipeMeta;
  } catch { return null; }
}

/** Every recipe, newest first. */
export function listMetas(): RecipeMeta[] {
  let names: string[];
  try { names = fs.readdirSync(recipesDir()); } catch { return []; }
  return names.filter((n) => RECIPE_ID.test(n)).map(readMeta).filter((m): m is RecipeMeta => !!m).sort((a, b) => b.createdAt - a.createdAt);
}

/** The saved text of one file of a recipe (null when missing or not a plain file). */
export function readSaved(id: string, rel: string): string | null {
  const e = readTreeFile(path.join(recipeDir(id), 'files'), rel);
  return e && 'text' in e ? e.text : null;
}

/** Each saved file's identity and change time (inode, size, ctime in ns), or "-" when it can't be looked at: what a cache keys on. */
export function savedFilesSig(meta: RecipeMeta): string[] {
  return meta.files.map((f) => {
    if (treePathProblem(f.path)) return '-';
    try { const st = fs.lstatSync(path.join(recipeDir(meta.id), 'files', f.path), { bigint: true }); return `${f.path}:${st.ino}:${st.size}:${st.ctimeNs}:${st.mtimeNs}`; } catch { return '-'; }
  });
}

/** Write recipe.json again (atomically). */
export function writeMeta(meta: RecipeMeta) {
  const dir = recipeDir(meta.id);
  const tmp = path.join(dir, `recipe.json.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, path.join(dir, 'recipe.json'));
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* the first error is the one to report */ }
    throw e;
  }
}

/**
 * Make a new recipe folder: built under a hidden name and renamed into place, so a half-written recipe is never listed.
 * `files` goes through the safe tree writer (no links, no overwrite, size limits).
 */
export function createRecipe(meta: RecipeMeta, files: Record<string, string>) {
  ensureDir();
  const final = recipeDir(meta.id);
  if (fs.existsSync(final)) throw Object.assign(new Error('That recipe id is taken'), { statusCode: 409 });
  const tmp = path.join(recipesDir(), `.new-${meta.id}-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(tmp, { mode: 0o700 });
  try {
    fs.mkdirSync(path.join(tmp, 'files'), { mode: 0o700 });
    writeTree(path.join(tmp, 'files'), files);
    fs.writeFileSync(path.join(tmp, 'recipe.json'), JSON.stringify(meta, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, final);
  } catch (e) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* the first error is the one to report */ }
    throw e;
  }
}

export function removeRecipe(id: string): boolean {
  if (!RECIPE_ID.test(id) || !readMeta(id)) return false;
  fs.rmSync(recipeDir(id), { recursive: true, force: true });
  return true;
}

/** A scratch folder for a test, inside the recipes folder (never /tmp). Remove it with dropScratch. */
export function makeScratch(): string {
  ensureDir();
  return fs.mkdtempSync(path.join(recipesDir(), '.scratch-'));
}
export function dropScratch(dir: string) {
  if (path.dirname(dir) === recipesDir() && path.basename(dir).startsWith('.scratch-')) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left; the next start's sweep takes it */ } }
}

/** Scratch folders left by a crash (older than an hour). */
export function sweepScratch(now = Date.now()) {
  let names: string[];
  try { names = fs.readdirSync(recipesDir()); } catch { return; }
  for (const n of names) {
    if (!n.startsWith('.scratch-') && !n.startsWith('.new-')) continue;
    const p = path.join(recipesDir(), n);
    try { if (now - fs.lstatSync(p).mtimeMs > 3600_000) fs.rmSync(p, { recursive: true, force: true }); } catch { /* skip */ }
  }
}

/**
 * The saved files of a recipe, by path, read through the safe reader. Each must match its hash in recipe.json and, when `expect`
 * is given (the hashes CodeWorks' own database holds for a recipe saved on this server), match that too, with exactly the same
 * paths: recipe.json and files/ are plain files any program of this account can change, the database is not.
 * `files` has no prototype, so a path called "constructor" or "__proto__" is only a name.
 */
export function readSavedTree(meta: RecipeMeta, expect?: Record<string, string>): { files: Record<string, string>; problems: string[] } {
  const files: Record<string, string> = Object.create(null);
  const problems: string[] = [];
  if (expect) {
    const have = new Set(meta.files.map((f) => f.path));
    const want = Object.keys(expect);
    if (have.size !== want.length || want.some((p) => !have.has(p))) problems.push('its list of files is not the one saved on this server');
  }
  for (const f of meta.files) {
    const bad = treePathProblem(f.path);
    if (bad) { problems.push(bad); continue; }
    const text = readSaved(meta.id, f.path);
    if (text === null) problems.push(`${f.path} is missing or can't be read`);
    else if (sha256(text) !== f.sha256 || (expect && (!Object.hasOwn(expect, f.path) || sha256(text) !== expect[f.path]))) problems.push(`${f.path} has changed since the recipe was saved`);
    else files[f.path] = text;
  }
  return { files, problems };
}
