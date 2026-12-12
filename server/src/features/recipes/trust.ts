import crypto from 'node:crypto';
import type { Ctx } from '../../ctx.js';
import type { MemoryEntry } from '../../services/newProject.js';
import { readSavedTree, savedFilesSig, type RecipeMeta } from './store.js';

/**
 * What CodeWorks itself remembers about a recipe saved on this server, in its database (kv), written by the save route the
 * signed-in person uses. recipe.json and files/ are plain files any program of this account can edit, so nothing that matters
 * for running code trusts them alone: the test command, every file's hash, the memory entries and the layout are held here,
 * and a Run (and a start from a recipe) checks the folder against this record first. This is a check against a stray or
 * careless edit of the recipe's folder, not a wall against a program running as this same account: the database file is
 * writable by that account too. What stops such a program is the login and the sandbox, not this record.
 */
export interface Trust {
  /** The test command as the person typed it, or null. */
  command: string | null;
  /** Hash of recipe.json's fields that matter (digestOf). */
  digest: string;
  /** Every saved file's hash, by path. */
  files: Record<string, string>;
  /** The memory entries and window layout as saved: a start from the recipe uses these, not recipe.json's. */
  memories: MemoryEntry[];
  layout: unknown | null;
}

const key = (id: string) => `feature:recipes:trust:${id}`;

/** A hash of the parts of recipe.json that decide what a recipe does (not its test result, which changes). */
export function digestOf(m: RecipeMeta): string {
  const files = [...m.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((f) => [f.path, f.sha256]);
  return crypto.createHash('sha256').update(JSON.stringify({ id: m.id, name: m.name, files, testCommand: m.testCommand, memories: m.memories, layout: m.layout ?? null })).digest('hex');
}

export function saveTrust(ctx: Ctx, m: RecipeMeta) {
  const files: Record<string, string> = {};
  for (const f of m.files) files[f.path] = f.sha256;
  const t: Trust = { command: m.testCommand, digest: digestOf(m), files, memories: m.memories, layout: m.layout ?? null };
  ctx.kv.set(key(m.id), t);
}

export function readTrust(ctx: Ctx, id: string): Trust | null {
  const t = ctx.kv.get<unknown>(key(id), null) as Partial<Trust> | null;
  return t && typeof t === 'object' && typeof t.digest === 'string' && t.files && typeof t.files === 'object' ? (t as Trust) : null;
}

/** Why a recipe with a record here no longer matches it (recipe.json was changed after it was saved), or null. */
export function mismatchReason(ctx: Ctx, m: RecipeMeta): string | null {
  const t = readTrust(ctx, m.id);
  return t && digestOf(m) !== t.digest ? 'recipe.json changed after the recipe was saved on this server (its files, memory entries, layout or command are not the saved ones)' : null;
}

export function dropTrust(ctx: Ctx, id: string) { ctx.kv.set(key(id), null); }

/**
 * Why a recipe's test command must not run, or null. It needs CodeWorks' own record (the recipe was saved here by the
 * signed-in person), the same command in it and in recipe.json, recipe.json's fields as recorded, and every file as recorded.
 */
export function runProblem(ctx: Ctx, m: RecipeMeta): string | null {
  const t = readTrust(ctx, m.id);
  if (!t) return 'This recipe was not saved on this server by its owner, so its test command is not run';
  if (!m.testCommand || t.command !== m.testCommand) return 'The recipe\'s test command is not the one saved on this server, so it is not run';
  if (digestOf(m) !== t.digest) return 'The recipe changed since it was saved on this server, so its test command is not run';
  const { problems } = readSavedTree(m, t.files);
  return problems.length ? `The recipe's files changed since it was saved (${problems[0]}), so its test command is not run` : null;
}

const shown = new Map<string, { sig: string; why: string | null }>();
/**
 * runProblem for showing in the list: remembered while the recipe's record, its recipe.json fields and each saved file's
 * identity and change time (inode, size, ctime, which no program can set back) stay the same, so listing recipes doesn't read
 * and hash every file each time. Run and a start never use this: they check afresh.
 */
export function runProblemCached(ctx: Ctx, m: RecipeMeta): string | null {
  const t = readTrust(ctx, m.id);
  const sig = crypto.createHash('sha256').update(JSON.stringify([digestOf(m), m.testCommand, t ? [t.digest, t.command, t.files] : null, savedFilesSig(m)])).digest('hex');
  const hit = shown.get(m.id);
  if (hit && hit.sig === sig) return hit.why;
  const why = runProblem(ctx, m);
  if (shown.size > 500) shown.clear();
  shown.set(m.id, { sig, why });
  return why;
}
