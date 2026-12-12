import fs from 'node:fs';
import path from 'node:path';
import { boardProblem, requirementsProblem } from '../../lib/planFile.js';
import { dayOf } from '../../lib/ideasFile.js';
import { readTreeFile, writeTree } from '../../lib/safeTree.js';
import { fileWhy, headerFields, memoryWhy } from './fileRules.js';
import { dropScratch, makeScratch, readSavedTree, type RecipeCheck, type RecipeMeta, type RecipeTest } from './store.js';

/**
 * A recipe's test (step 4). Built-in checks run in a scratch folder inside CodeWorks' data folder, never in a
 * project, and never run any of the recipe's code:
 *
 *  1. every saved file is there and is the file that was saved (its hash);
 *  2. the files write into a new folder (the same safe writer New project uses), and read back the same;
 *  3. CLAUDE.md is plain text with a heading;
 *  4. the Plan files load in the Plan window's reader;
 *  5. every skill and agent has a readable header (name and description).
 *
 * The recipe's own test command (an optional line its maker typed) is separate: commandRunner.ts, only on a person's press.
 */

export const STALE_DAYS = 90;
const DAY = 86_400_000;

export function runChecks(meta: RecipeMeta, now = Date.now(), expect?: Record<string, string>): RecipeTest {
  const checks: RecipeCheck[] = [];
  // A detail is cut so the saved result always passes store.ts testProblem (2000 characters), however many files are at fault.
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail: detail.length > 1900 ? `${detail.slice(0, 1900)}…` : detail });
  const some = (names: string[]) => (names.length > 8 ? `${names.slice(0, 8).join(', ')} and ${names.length - 8} more` : names.join(', '));
  const { files, problems } = readSavedTree(meta, expect);
  add('Every saved file is there, unchanged', problems.length === 0, problems.length ? problems.slice(0, 5).join('; ') : `${meta.files.length} file${meta.files.length === 1 ? '' : 's'}`);

  const scratch = makeScratch();
  try {
    const into = path.join(scratch, 'new-project');
    fs.mkdirSync(into);
    let wrote = true;
    let detail = 'they land where they should';
    try {
      writeTree(into, files);
      for (const p of Object.keys(files)) {
        const back = readTreeFile(into, p);
        if (!back || 'skipped' in back || back.text !== files[p]) { wrote = false; detail = `${p} didn't read back the same`; break; }
      }
    } catch (e) { wrote = false; detail = (e as Error).message; }
    add('The files write into a new folder', wrote, detail);
  } finally { dropScratch(scratch); }

  const md = files['CLAUDE.md'];
  if (md !== undefined) {
    const ok = md.trim().length > 0 && /^#{1,6}\s+\S/m.test(md);
    add('CLAUDE.md reads', ok, ok ? 'plain text with a heading' : md.trim() ? 'it has no heading' : 'it is empty');
  }
  for (const [rel, check] of [['.codeworks/plan/board.md', boardProblem], ['.codeworks/plan/requirements.md', requirementsProblem]] as const) {
    if (files[rel] === undefined) continue;
    const why = check(files[rel]);
    add(`${rel} loads in the Plan window`, !why, why ?? 'it loads');
  }
  const heads = Object.keys(files).filter((p) => /^\.claude\/skills\/[^/]+\/SKILL\.md$/.test(p) || /^\.claude\/agents\/[^/]+\.md$/.test(p));
  if (heads.length) {
    const broken = heads.filter((p) => { const fm = headerFields(files[p]); return !fm || !fm.name || !fm.description; });
    add('Every skill and agent has a readable header', broken.length === 0, broken.length ? `${some(broken)} ${broken.length === 1 ? 'has' : 'have'} no name and description in a header CodeWorks can read` : `${heads.length} checked`);
  }
  // The one check every step runs (fileRules.ts): the allowlist, headers, shell lines, @ paths, dumps and passwords, for every
  // file and memory entry, so a recipe changed behind CodeWorks' back, or one saved under older rules, shows red.
  const refused = Object.keys(files).filter((p) => fileWhy(p, files[p]) !== null);
  const badMemory = meta.memories.filter((m) => memoryWhy(m) !== null).map((m) => `memory "${m.name}"`);
  const all = [...refused, ...badMemory];
  add('Every file is one a recipe may carry', all.length === 0, all.length ? `${some(all)}: ${fileWhy(refused[0] ?? '', files[refused[0] ?? ''] ?? '') ?? memoryWhy(meta.memories.find((m) => memoryWhy(m))!) ?? 'refused'}${all.length > 1 ? ' (and the others for their own reasons)' : ''}` : `${Object.keys(files).length + meta.memories.length} checked`);
  return { at: now, ok: checks.every((c) => c.ok), checks };
}

export interface RecipeState {
  /** 'good': tested and current. 'amber': old, made by another CodeWorks, or never tested. 'red': its test failed. */
  state: 'good' | 'amber' | 'red';
  reasons: string[];
}

export function recipeState(meta: RecipeMeta, now: number, codeworksVersion: string, savedHere = true, mismatch: string | null = null): RecipeState {
  const reasons: string[] = [];
  if (mismatch) return { state: 'red', reasons: [mismatch] };
  if (meta.test && !meta.test.ok) {
    const failed = meta.test.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
    return { state: 'red', reasons: [`Its test failed on ${dayOf(new Date(meta.test.at))}: ${failed.join('; ') || 'a check failed'}`] };
  }
  if (meta.test?.command && !meta.test.command.ok) return { state: 'red', reasons: [`Its own test command failed (exit ${meta.test.command.exit ?? 'none'}) on ${dayOf(new Date(meta.test.command.at))}`] };
  if (!meta.test) reasons.push('It has not been tested');
  if (!savedHere) reasons.push('It was not saved on this server (it came as a copied folder), so its test command is not run');
  const age = Math.floor((now - meta.createdAt) / DAY);
  if (age > STALE_DAYS) reasons.push(`It was made ${age} days ago (over ${STALE_DAYS})`);
  if (meta.madeWith.codeworks !== codeworksVersion) reasons.push(`It was made with CodeWorks ${meta.madeWith.codeworks}; this is ${codeworksVersion}`);
  return { state: reasons.length ? 'amber' : 'good', reasons };
}
