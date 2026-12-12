import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { FolderProbe } from '../../lib/folderSafety.js';
import { safeGitFor } from '../../lib/safeGit.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { listProjectDirs, scanRootsOf } from '../../services/projects.js';
import { featureStores } from '../loader.js';
import { allRecords, ownCopyAt } from '../own-copies/record.js';

/**
 * Delete project: what CodeWorks keeps about one project, listed first (the preview), removed only on a second
 * request that carries the preview's token and the project's name typed by the person. Deleting is the riskiest thing
 * CodeWorks does, so:
 *  - A project is only a folder in CodeWorks' own project list (the project roots), reached by its real path, not a link,
 *    not a locked or skipped folder (lib/folderSafety.ts): anything else is
 *    refused whole, nothing listed, nothing touched.
 *  - Nothing is removed while a session of this server runs in the project (End them first).
 *  - What goes by default is CodeWorks' own records of it: each feature's store through its eraseProject (the features' one
 *    list, loader.ts featureStores), its activity events and its error inbox entries. One function per store: one that fails
 *    is listed as failed, the rest still run.
 *  - The project folder is never removed (parked: docs/DELETE-FOLDER-PARKED.md on branch p2-delete-folder). The preview
 *    shows its size and its git state (changes not committed, commits on no remote, or that the git state couldn't be read)
 *    and its path, so the person can remove it themselves knowing what it holds.
 *  - What it never removes, said in the list: Claude Code's own transcripts (its files, on its own schedule), the clipboard
 *    history (not tied to a project), restore points (the ordinary ones age out; the starter, stays pinned until
 *    its folder has been gone a while), backups and copies on other computers, and settings that name the folder.
 * Names, counts and sizes only: no file's contents are read or shown.
 */

/** The most files and folders looked at to size a project folder (past it, the size shown is a part). */
export const FOLDER_ENTRIES_MAX = 200_000;
/** How long a preview's token is good for. */
const TOKEN_MS = 10 * 60_000;

export interface FolderFacts {
  path: string;
  files: number;
  bytes: number;
  /** The size is only part of it: too many entries to count, a part that can't be read, or another drive inside. */
  partial: boolean;
  /** Null: not a git repository. `unread`: it is one, but its state couldn't be read (the counts are then 0 and mean nothing). */
  git: { repo: boolean; unread: boolean; uncommitted: number; unpushed: number; remotes: number } | null;
}

/** What the card says about the folder (the same words in Help). */
export const FOLDER_NOT_REMOVED = "CodeWorks doesn't remove project folders yet: remove it yourself.";

export interface PlanRecord { id: string; label: string; count?: number; note?: string }

export interface ErasePlan {
  project: { name: string; path: string };
  /** Reasons nothing can be removed now (a session still running). */
  blocked: string[];
  records: PlanRecord[];
  folder: FolderFacts;
  notRemoved: string[];
  token: string;
}

export interface EraseResult {
  removed: PlanRecord[];
  failed: Array<{ id: string; label: string; why: string }>;
  /** Always kept: CodeWorks doesn't remove project folders yet. */
  folder: { path: string; removed: false; note: string };
  notRemoved: string[];
}

export const NOT_REMOVED: readonly string[] = [
  "Claude Code's own records of the conversations (its transcripts): they are Claude Code's files, and it removes them on its own schedule.",
  'The clipboard history: its items are not tied to a project.',
  'Restore points (except their database copies, listed above when kept): the ordinary ones age out on their own (Data and retention); the starter stays pinned until the folder has been gone a while.',
  'Backups, and copies on other computers or services (a git remote, a download).',
  'Settings that name the folder (a hidden folder, a session name).',
];

/**
 * The project's own copies (features/own-copies) are git worktrees of it in CodeWorks' copies folder, outside the project: Delete
 * project forgets CodeWorks' record of them, but their folders stay, so the list names each one and how to remove it.
 */
export function notRemovedFor(project: string): string[] {
  const copies = allRecords().filter((c) => c.project === project).map((c) => c.path).sort();
  if (!copies.length) return [...NOT_REMOVED];
  const shown = copies.slice(0, 10).join(', ') + (copies.length > 10 ? `, and ${copies.length - 10} more` : '');
  return [...NOT_REMOVED, `The project's own copies (git worktrees of it, kept outside the project): ${shown}. CodeWorks forgets them; remove each with git worktree remove in the project, or merge or remove them in the Changes window's Own copy tab first. If the project gets a new own copy later, the ones still there are listed again in the Own copy tab (one is taken back only when it holds nothing at all and its branch is already in the project's commit).`];
}

const err = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const inside = (p: string, root: string) => p === root || p.startsWith(root + path.sep);
const realOr = (p: string) => { try { return fs.realpathSync(p); } catch { return ''; } };

/** The project at this path, checked (see the header); throws 400/404 with a plain reason. */
export function projectAt(ctx: Ctx, given: unknown): { name: string; path: string } {
  if (typeof given !== 'string' || !path.isAbsolute(given) || given.length > 4096) throw err(400, 'project must be a project folder');
  let st: fs.Stats;
  try { st = fs.lstatSync(given); } catch { throw err(404, 'That folder does not exist'); }
  if (st.isSymbolicLink()) throw err(400, 'That is a link, not a project folder: nothing is removed through a link.');
  if (!st.isDirectory()) throw err(400, 'That is not a folder');
  const real = realOr(given);
  if (!real) throw err(404, 'That folder is not a project CodeWorks can delete');
  const probe = new FolderProbe();
  const locked = probe.lockedWhy(real);
  if (locked || probe.skippedWhy(real)) throw err(400, 'That folder is locked: CodeWorks never removes anything there.');
  const listed = listProjectDirs(scanRootsOf(ctx.settings.get())).find((p) => realOr(p.path) === real);
  if (!listed) throw err(404, "That folder is not one of CodeWorks' projects");
  try { if (ctx.sessions.resolveProjectDir(real) !== real) throw new Error('moved'); } catch { throw err(400, 'That folder is not inside a project root'); }
  return { name: listed.name, path: real };
}

/** A session outside CodeWorks' panes (a plain terminal) counts as running while it was heard from this recently. */
export const RUNNING_RECENT_MS = 15 * 60_000;
/** The clock and the entry limit: tests change them. */
export const eraseDeps = {
  now: () => Date.now(),
  maxEntries: FOLDER_ENTRIES_MAX,
};

/**
 * Sessions of this server running in the project now: one in a CodeWorks pane until it is done or failed, and one CodeWorks
 * only hears from (no pane) while it was heard from in the last RUNNING_RECENT_MS (the rule Home's Continue uses).
 */
export function runningIn(ctx: Ctx, project: string): string[] {
  const now = eraseDeps.now();
  return ctx.sessions.list().filter((v) => !v.host && v.status !== 'done' && v.status !== 'failed'
    && (v.tmux ? true : now - (v.lastEventAt ?? 0) < RUNNING_RECENT_MS)
    // In the project, or in one of its own copies (features/own-copies: worktrees outside the project, in CodeWorks' copies folder).
    && [launchFolder(v), v.cwd].some((d) => !!d && (inside(realOr(d) || d, project) || ownCopyAt(realOr(d) || d)?.project === project)))
    .map((v) => v.name || v.tmux || v.id);
}

/** Count a folder's files and bytes without following links; stops at a mount (another drive) or FOLDER_ENTRIES_MAX. */
export async function walkFolder(real: string, max = FOLDER_ENTRIES_MAX): Promise<{ files: number; bytes: number; mount: boolean; tooBig: boolean; unreadable: boolean }> {
  const dev = fs.lstatSync(real).dev;
  let files = 0, bytes = 0, seen = 0, mount = false, tooBig = false, unreadable = false;
  // Gone meanwhile is fine; anything else (no permission, an I/O error) means part of it can't be checked.
  const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
  const stack = [real];
  let since = Date.now();
  while (stack.length) {
    const dir = stack.pop()!;
    let names: fs.Dirent[];
    try { names = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (e) { if (gone(e)) continue; unreadable = true; return { files, bytes, mount, tooBig, unreadable }; }
    for (const d of names) {
      if (++seen > max) { tooBig = true; return { files, bytes, mount, tooBig, unreadable }; }
      const p = path.join(dir, d.name);
      let st: fs.Stats;
      try { st = await fs.promises.lstat(p); } catch (e) { if (gone(e)) continue; unreadable = true; return { files, bytes, mount, tooBig, unreadable }; }
      if (st.dev !== dev) { mount = true; return { files, bytes, mount, tooBig, unreadable }; }
      if (st.isDirectory()) stack.push(p);
      else { files++; bytes += st.size; }
    }
    if (Date.now() - since > 20) { await new Promise((r) => setImmediate(r)); since = Date.now(); }
  }
  return { files, bytes, mount, tooBig, unreadable };
}

async function gitFacts(real: string): Promise<FolderFacts['git']> {
  try { if (!fs.lstatSync(path.join(real, '.git'))) return null; } catch { return null; }
  const git = await safeGitFor(real);
  const unread = { repo: true, unread: true, uncommitted: 0, unpushed: 0, remotes: 0 };
  if (!git) return unread;
  const status = await git(['status', '--porcelain', '--untracked-files=normal']);
  const remotes = await git(['remote']);
  // Every ref (each local branch and tag, HEAD and other worktrees' HEADs, detached ones too, the stash), not only the
  // branch checked out: a branch never pushed, or commits made on a detached HEAD, may be the only copy of them. --all works
  // with a HEAD that has no commit yet (a new repository, or `git checkout --orphan`), so those still count the others.
  const ahead = await git(['rev-list', '--count', '--all', '--not', '--remotes']);
  // Any of the three failing: the state couldn't be read.
  if (status.code !== 0 || remotes.code !== 0 || ahead.code !== 0) return unread;
  return {
    repo: true, unread: false,
    uncommitted: status.stdout.split('\n').filter(Boolean).length,
    remotes: remotes.stdout.split('\n').filter(Boolean).length,
    unpushed: Number(ahead.stdout.trim()) || 0,
  };
}

/** The folder's size and git state, for the person to see before removing it themselves. Names and sizes only. */
export async function folderFacts(real: string): Promise<FolderFacts> {
  const w = await walkFolder(real, eraseDeps.maxEntries);
  return { path: real, files: w.files, bytes: w.bytes, partial: w.mount || w.unreadable || w.tooBig, git: await gitFacts(real) };
}

/** Activity events and errors are keyed by the folder's name: another listed project with the same name shares them. */
export const SAME_NAME = 'Kept: another project has the same folder name, and these records are kept by name, so they cannot be told apart.';
const sameName = (ctx: Ctx, name: string, real: string) => listProjectDirs(scanRootsOf(ctx.settings.get())).some((p) => p.name === name && (realOr(p.path) || p.path) !== real);

/** The core records of the project: its activity events and error inbox entries (both keyed by the project's folder name). */
const coreCount = (ctx: Ctx, table: 'events' | 'errors', name: string) => (ctx.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project = ?`).get(name) as { n: number }).n;

/** What would go: CodeWorks' own records, one line per store. */
export function planRecords(ctx: Ctx, name: string, real = ''): PlanRecord[] {
  const twin = sameName(ctx, name, real);
  const out: PlanRecord[] = twin
    ? [{ id: 'core:events', label: 'Activity events', note: SAME_NAME }, { id: 'core:errors', label: 'Error inbox entries', note: SAME_NAME }]
    : [
      { id: 'core:events', label: 'Activity events', count: coreCount(ctx, 'events', name) },
      { id: 'core:errors', label: 'Error inbox entries', count: coreCount(ctx, 'errors', name) },
    ];
  for (const { feature, store } of featureStores()) if (store.perProject) out.push({ id: `feature:${feature}:${store.name}`, label: `${store.name} (${feature})`, ...(store.eraseNote ? { note: store.eraseNote } : {}) });
  return out;
}

const tokens = new Map<string, { project: string; at: number }>();

export async function erasePreview(ctx: Ctx, given: unknown, now = Date.now()): Promise<ErasePlan> {
  const project = projectAt(ctx, given);
  const running = runningIn(ctx, project.path);
  const token = crypto.randomBytes(16).toString('hex');
  for (const [k, v] of tokens) if (now - v.at > TOKEN_MS) tokens.delete(k);
  const folder = await folderFacts(project.path);
  tokens.set(token, { project: project.path, at: now });
  return {
    project,
    blocked: running.length ? [`A session is running in this project (${running.slice(0, 5).join(', ')}${running.length > 5 ? ', …' : ''}). End it first.`] : [],
    records: planRecords(ctx, project.name, project.path),
    folder,
    notRemoved: notRemovedFor(project.path),
    token,
  };
}

export interface EraseInput { project: unknown; token: unknown; confirm: unknown; folder?: unknown }

/** The second request: everything checked again, then each store removed in turn. The folder is never touched. */
export async function eraseProject(ctx: Ctx, body: EraseInput, now = Date.now()): Promise<EraseResult> {
  const project = projectAt(ctx, body.project);
  const t = typeof body.token === 'string' ? tokens.get(body.token) : undefined;
  if (!t || t.project !== project.path || now - t.at > TOKEN_MS) throw err(409, 'Look at the list of what goes again first (the preview is more than 10 minutes old, or for another project).');
  if (body.confirm !== project.name) throw err(400, `Type the project's name, ${project.name}, to delete it.`);
  if (body.folder !== undefined && body.folder !== false) throw err(400, FOLDER_NOT_REMOVED);
  const running = runningIn(ctx, project.path);
  if (running.length) throw err(409, `A session is running in this project (${running.slice(0, 5).join(', ')}). End it first.`);
  tokens.delete(body.token as string);
  const notRemoved = notRemovedFor(project.path); // before the own copies' record is forgotten

  const removed: PlanRecord[] = [];
  const failed: EraseResult['failed'] = [];
  const step = async (id: string, label: string, fn: () => number | void | Promise<number | void>) => {
    try { const n = await fn(); removed.push({ id, label, ...(typeof n === 'number' ? { count: n } : {}) }); } catch (e) { failed.push({ id, label, why: (e as Error).message || 'it failed' }); }
  };
  // Stores marked eraseLast go after the rest (Delete project takes copy sites away with the database logins it holds).
  const stores = featureStores();
  const last = (x: (typeof stores)[number]) => (x.store.perProject && x.store.eraseLast ? 1 : 0);
  for (const { feature, store } of [...stores].sort((a, b) => last(a) - last(b))) {
    if (!store.perProject) continue;
    await step(`feature:${feature}:${store.name}`, `${store.name} (${feature})`, () => store.eraseProject(ctx, project.path));
  }
  if (sameName(ctx, project.name, project.path)) {
    failed.push({ id: 'core:events', label: 'Activity events', why: SAME_NAME }, { id: 'core:errors', label: 'Error inbox entries', why: SAME_NAME });
  } else {
    await step('core:events', 'Activity events', () => ctx.db.prepare('DELETE FROM events WHERE project = ?').run(project.name).changes);
    await step('core:errors', 'Error inbox entries', () => ctx.db.prepare('DELETE FROM errors WHERE project = ?').run(project.name).changes);
  }
  if (removed.some((r) => r.id === 'core:errors')) ctx.bus.broadcast({ t: 'errors' });

  const counts = removed.filter((r) => typeof r.count === 'number').map((r) => `${r.count} ${r.label.toLowerCase()}`).join(', ');
  ctx.sessions.ingest({
    ts: now, session_id: '', project: '', agent: 'main', kind: 'cw_project_erased',
    summary: `Delete project: ${project.name}: CodeWorks' records removed${counts ? ` (${counts})` : ''}${failed.length ? `, ${failed.length} failed` : ''}; folder kept`,
    payload: { project: project.name, removed: removed.length, failed: failed.length },
  });
  return { removed, failed, folder: { path: project.path, removed: false, note: FOLDER_NOT_REMOVED }, notRemoved };
}
