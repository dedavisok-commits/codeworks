import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { SAFE_GIT } from '../../services/projects.js';
import { readTreeFile, TREE_LIMITS } from '../../lib/safeTree.js';
import { fileWhy, memoryWhy, PLAN_FILES, pathVerdict, PRIVATE_NAME, SKIP_DIRS, textWhy } from './fileRules.js';
import { memoryDirFor, readMemories, type MemoryEntry } from '../../services/newProject.js';

/**
 * Save as recipe, step 1: what a project has that a recipe could carry, as a checklist the person reads and
 * unticks. Nothing is copied here; this only looks. The groups:
 *
 *  - claudeMd  the project's CLAUDE.md
 *  - plan      the Plan window's board and requirements (.codeworks/plan/)
 *  - skills    .claude/skills, .claude/commands, .claude/agents
 *  - layout    the worksheet's window layout (kept by CodeWorks, not in the project)
 *  - memory    Claude Code's memory entries for the project (left out unless ticked: they hold the owner's habits and names)
 *  - files     every other plain text file, which is the folder layout
 *
 * Private things are listed as left out, with the reason, and can't be ticked: names that hold keys (.env, *.pem ...),
 * files whose text looks like it holds a key or password, dependency and build folders, CodeWorks' own notes and uploads.
 */

export type RecipeGroup = 'claudeMd' | 'plan' | 'skills' | 'layout' | 'memory' | 'files';
export const GROUP_ORDER: readonly RecipeGroup[] = ['claudeMd', 'plan', 'skills', 'layout', 'memory', 'files'];

export interface CollectItem {
  /** The path in the project (memory: `memory:<file>`, layout: `layout`). */
  id: string;
  group: RecipeGroup;
  label: string;
  bytes: number;
  /** Ticked to begin with. */
  ticked: boolean;
  /** Can't be ticked; `why` says why in plain words. */
  locked: boolean;
  why?: string;
}
export interface Checklist {
  project: string;
  items: CollectItem[];
  /** The listing stopped at a limit: this says which. */
  truncated?: string;
}

/** The layout row CodeWorks keeps for a project folder (routes/v2.ts layoutKey, main screen). A test keeps the two equal. */
export const layoutRow = (folder: string) => `layout:${folder}`;
export const MAX_LAYOUT_BYTES = 64 * 1024;

/** Folders the checklist never goes into (besides every dot folder but the project's own .claude and .codeworks). */
const NOT_ENTERED = new Set([...SKIP_DIRS, '.git']);
const SKILL_DIRS = ['.claude/skills/', '.claude/commands/', '.claude/agents/'];
const MAX_LISTED = 400;
const MAX_LEFT_OUT = 100;
const MAX_VISITED = 3000;
const MAX_CHECKED_BYTES = 8 * 1024 * 1024;

const groupOf = (rel: string): RecipeGroup =>
  rel === 'CLAUDE.md' ? 'claudeMd' : PLAN_FILES.includes(rel) ? 'plan' : SKILL_DIRS.some((d) => rel.startsWith(d)) ? 'skills' : 'files';

const run = promisify(execFile);

/** The files git would not ignore (tracked, or new and not ignored), or null when the folder is not a git repository. */
async function gitVisible(project: string): Promise<Set<string> | null> {
  try {
    // SAFE_GIT: the project's own git config (core.fsmonitor, a pager, hooks) must not run a program inside CodeWorks.
    const { stdout } = await run('git', [...SAFE_GIT, 'ls-files', '-z', '-co', '--exclude-standard'], {
      cwd: project, timeout: 10_000, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer',
      env: { ...process.env, GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    });
    return new Set(stdout.toString('utf8').split('\0').filter(Boolean));
  } catch { return null; }
}

/** Walk a project: its relative file paths (never through a link), and a reason a limit stopped it. Which may go is fileRules' call. */
function walk(project: string): { files: string[]; truncated?: string } {
  const files: string[] = [];
  let visited = 0;
  let truncated: string | undefined;
  // A folder on another device (a mount: a network share, another disk, /proc) is not part of the project: never entered.
  let rootDev: number;
  try { rootDev = fs.lstatSync(project).dev; } catch { return { files }; }
  const go = (rel: string) => {
    if (truncated) return;
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(path.join(project, rel), { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      if (++visited > MAX_VISITED) { truncated = `Stopped after looking at ${MAX_VISITED} files and folders.`; return; }
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (NOT_ENTERED.has(e.name.toLowerCase())) continue;
        // Dot folders hold tools' settings: only the project's own top-level .claude (skills, commands, agents) and
        // .codeworks (the Plan files) are looked in.
        if (e.name.startsWith('.') && !(rel === '' && (e.name === '.claude' || e.name === '.codeworks'))) continue;
        if (rel === '.codeworks' && e.name !== 'plan') continue;
        if (rel === '.claude' && !['skills', 'commands', 'agents'].includes(e.name)) continue;
        try { if (fs.lstatSync(path.join(project, r)).dev !== rootDev) continue; } catch { continue; }
        go(r);
      } else if (e.isFile()) {
        if (rel === '.codeworks' || rel === '.claude') continue;
        if (rel.startsWith('.codeworks/plan') && !PLAN_FILES.includes(r)) continue;
        files.push(r);
      }
    }
  };
  go('');
  return { files, truncated };
}

const kb = (n: number) => (n < 1024 ? `${n} B` : `${Math.ceil(n / 1024)} KB`);

/** The checklist for a project folder (already resolved by the caller). */
export async function collect(ctx: Ctx, project: string, opts: { memoryDir?: string } = {}): Promise<Checklist> {
  const items: CollectItem[] = [];
  const { files: walked, truncated } = walk(project);
  // A file git ignores is not part of the project's own files (logs, local settings, keys): left out. The skills and Plan files a
  // recipe may bring are the exception, since CodeWorks and Claude Code keep their own folders ignored on purpose.
  const visible = await gitVisible(project);
  const keep = (r: string) => !visible || visible.has(r) || groupOf(r) === 'plan' || groupOf(r) === 'skills';
  // A repository git couldn't answer for (it failed or timed out): which files it ignores is unknown, so only the pieces the
  // ignore rule exempts are offered, and the listing says so.
  const unknownIgnores = !visible && fs.existsSync(path.join(project, '.git'));
  const keepKnown = (r: string) => !unknownIgnores || ['claudeMd', 'plan', 'skills'].includes(groupOf(r));
  let checked = 0;
  let total = 0;
  let listed = 0;
  let leftOut = 0;
  let cut: string | undefined = truncated;
  if (unknownIgnores) cut = `${cut ? `${cut} ` : ''}Git could not say which files it ignores (it failed or took too long), so only CLAUDE.md, the skills, commands, agents and Plan files are offered; the rest are left out.`;
  const lock = (rel: string, why: string, bytes = 0) => { if (leftOut++ < MAX_LEFT_OUT) items.push({ id: rel, group: groupOf(rel), label: rel, bytes, ticked: false, locked: true, why }); };
  for (const rel of walked) {
    // The allowlist first (fileRules.pathVerdict): a file of a kind no recipe carries is left out; a stray picture isn't worth a line.
    const v = pathVerdict(rel);
    if ('why' in v) { if (!v.quiet) lock(rel, v.why); continue; }
    if (!keep(rel) || !keepKnown(rel)) { lock(rel, unknownIgnores ? 'git could not say whether it ignores this file' : 'git ignores it, so it isn\'t one of the project\'s own files'); continue; }
    if (listed >= MAX_LISTED) { cut = cut ?? `Only the first ${MAX_LISTED} files are listed.`; break; }
    const e = readTreeFile(project, rel);
    if (!e) continue;
    if ('skipped' in e) {
      if (e.skipped !== 'binary' || groupOf(rel) !== 'files') lock(rel, e.skipped === 'binary' ? 'it isn\'t a text file' : e.skipped === 'too-large' ? `it is ${kb(e.bytes)}, more than the ${kb(TREE_LIMITS.fileBytes)} one file may be` : e.skipped === 'link' ? 'it is a link' : 'it can\'t be read', e.bytes);
      continue;
    }
    checked += e.bytes;
    if (checked > MAX_CHECKED_BYTES) { cut = cut ?? 'Too much text to check; the rest isn\'t listed.'; break; }
    const why = fileWhy(rel, e.text); // the one check every step runs
    total += e.bytes;
    listed++;
    items.push({ id: rel, group: groupOf(rel), label: rel, bytes: e.bytes, ticked: !why && total <= TREE_LIMITS.totalBytes, locked: !!why, ...(why ? { why } : total > TREE_LIMITS.totalBytes ? { why: 'together the files would be more than a recipe may hold' } : {}) });
  }

  const layout = ctx.kv.get<unknown>(layoutRow(project), null);
  if (layout && JSON.stringify(layout).length <= MAX_LAYOUT_BYTES) items.push({ id: 'layout', group: 'layout', label: 'Window layout (how the worksheet\'s windows are arranged)', bytes: JSON.stringify(layout).length, ticked: true, locked: false });

  const mem = readMemories(opts.memoryDir ?? memoryDirFor(project)).entries;
  for (const m of mem.slice(0, 100)) {
    const why = memoryWhy(m);
    items.push({ id: `memory:${m.file}`, group: 'memory', label: m.title || m.name, bytes: Buffer.byteLength(m.body, 'utf8'), ticked: false, locked: !!why, ...(why ? { why } : {}) });
  }

  items.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { project, items, ...(cut ? { truncated: cut } : {}) };
}

/** The text of one item for the person to read before saving: the file, a memory entry, or the layout as JSON. */
export function itemText(ctx: Ctx, project: string, id: string, opts: { memoryDir?: string } = {}): { text: string } | { withheld: string } | null {
  if (id === 'layout') {
    const layout = ctx.kv.get<unknown>(layoutRow(project), null);
    return layout ? { text: JSON.stringify(layout, null, 2) } : null;
  }
  if (id.startsWith('memory:')) {
    const m = readMemories(opts.memoryDir ?? memoryDirFor(project)).entries.find((e) => `memory:${e.file}` === id);
    if (!m) return null;
    const text = `${m.name}\n${m.description}\n\n${m.body}`;
    return textWhy(text, 'memory.md') ? { withheld: 'It looks like it holds a key or a password, so it isn\'t shown or saved.' } : { text };
  }
  const e = readTreeFile(project, id);
  if (!e) return null;
  if ('skipped' in e) return { withheld: `It can't be shown: ${e.skipped === 'binary' ? 'it isn\'t a text file' : e.skipped === 'too-large' ? 'it is too large' : e.skipped === 'link' ? 'it is a link' : 'it can\'t be read'}.` };
  if (PRIVATE_NAME.test(path.basename(id))) return { withheld: 'Its name says it holds a key, a password or a database, so it isn\'t shown or saved.' };
  return textWhy(e.text, id) ? { withheld: 'It looks like it holds a key or a password, so it isn\'t shown or saved.' } : { text: e.text };
}

export interface Chosen {
  files: Record<string, string>;
  memories: MemoryEntry[];
  layout: unknown | null;
}

/**
 * Read what the person ticked, fresh from the project, and check it again: an id that isn't in the checklist, or that is
 * locked, refuses the whole save (400) naming it. Returns the files, memory entries and layout to keep.
 */
export async function gather(ctx: Ctx, project: string, ids: string[], opts: { memoryDir?: string } = {}): Promise<Chosen> {
  const list = await collect(ctx, project, opts);
  const byId = new Map(list.items.map((i) => [i.id, i]));
  const files: Record<string, string> = Object.create(null);
  const memories: MemoryEntry[] = [];
  let layout: unknown | null = null;
  const bad = (statusCode: number, m: string) => Object.assign(new Error(m), { statusCode });
  const mem = readMemories(opts.memoryDir ?? memoryDirFor(project)).entries;
  for (const id of new Set(ids)) {
    const item = byId.get(id);
    if (!item) throw bad(400, `${id} isn't in the checklist (it changed, or never was). Open Save as recipe again.`);
    if (item.locked) throw bad(400, `${id} can't be saved: ${item.why ?? 'it is left out'}.`);
    if (item.group === 'layout') { layout = ctx.kv.get<unknown>(layoutRow(project), null); continue; }
    if (item.group === 'memory') {
      const m = mem.find((e) => `memory:${e.file}` === id);
      const why = m ? memoryWhy(m) : null;
      if (why) throw bad(400, `${id} can't be saved: ${why}.`);
      if (m) memories.push({ name: m.name, description: m.description, type: m.type, body: m.body });
      continue;
    }
    const e = readTreeFile(project, id);
    if (!e || 'skipped' in e) throw bad(409, `${id} changed while you were choosing. Open Save as recipe again.`);
    const why = fileWhy(id, e.text);
    if (why) throw bad(400, `${id} can't be saved: ${why}.`);
    files[id] = e.text;
  }
  return { files, memories, layout };
}
