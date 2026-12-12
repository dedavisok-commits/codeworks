import type { FolderEntry, FolderListing, ProjectInfo, RecentFolder } from '../../lib/types';

/**
 * New session in any folder: the logic behind the New session dialog's Folder box and the folder
 * browser (FolderBrowser.tsx). Which folders are locked and which can be picked is decided by the server alone; this
 * only works out how a folder relates to the projects, the paths around it and what the boxes offer.
 */

/** The value of the Folder box's "Browse…" option. Folder paths always start with "/", so it can't be one. */
export const BROWSE = 'browse:';

/** What New session says under the Folder box for a folder that isn't in a project. */
export const NOT_A_PROJECT = 'Not a project: Claude works here, but Files, Changes, Notepad, Style guide, Rules & memory, Future ideas, Plan, Waiting On You, Dev Console, Artifacts, Mods and the Design board stay closed for this folder.';

/**
 * The project that holds `cwd` (the deepest one: an Android app inside another project folder wins), or null. A
 * session whose folder isn't in a project is a folder session: its project windows stay closed, and nothing ever falls
 * back to another project or to the folder itself as a project.
 */
export function projectOfCwd<P extends Pick<ProjectInfo, 'path'>>(projects: readonly P[], cwd: string | null | undefined): P | null {
  if (!cwd) return null;
  let best: P | null = null;
  for (const p of projects) {
    if ((cwd === p.path || cwd.startsWith(p.path + '/')) && (!best || p.path.length > best.path.length)) best = p;
  }
  return best;
}

/**
 * The folder a session was started in: for one CodeWorks started in a project, the folder holding its
 * .codeworks/task-<id>.md; else its cwd. The cwd follows Claude's cd (every hook event moves it), so a session that cd'd
 * into a nested project (an Android app folder) still belongs to the project it was started in. The server works it out
 * the same way (services/bridgeCaller.ts launchFolder), and Waiting On You and Error cleanup use it on both sides.
 */
export function launchFolderOf(s: { taskFile?: string; cwd: string }): string {
  const m = s.taskFile ? /^(\/.*)\/\.codeworks\/task-[0-9A-Za-z_-]{1,64}\.md$/.exec(s.taskFile) : null;
  return m ? m[1] : s.cwd;
}

export type FolderKind =
  | { kind: 'project'; project: Pick<ProjectInfo, 'name' | 'path'> }
  | { kind: 'inside'; project: Pick<ProjectInfo, 'name' | 'path'> }
  | { kind: 'folder' };

/** A project folder itself, a folder inside one (an ordinary project session), or neither (a folder session). */
export function folderKind(projects: readonly Pick<ProjectInfo, 'name' | 'path'>[], path: string): FolderKind {
  const p = projectOfCwd(projects, path);
  if (!p) return { kind: 'folder' };
  return { kind: p.path === path ? 'project' : 'inside', project: p };
}

/** The New session dialog's line under the Folder box. */
export function kindLine(k: FolderKind): string {
  return k.kind === 'project' ? `Project ${k.project.name}` : k.kind === 'inside' ? `Inside project ${k.project.name}` : NOT_A_PROJECT;
}

/**
 * The folder browser's short kind label. `fallback` is what the server's listing says about the folder, used when the
 * project list here doesn't know its project (the list hasn't arrived yet, or is older than the server's).
 */
export function kindLabel(k: FolderKind, fallback?: string): string {
  if (k.kind === 'project') return `Project ${k.project.name}`;
  if (k.kind === 'inside') return `Inside project ${k.project.name}`;
  return fallback || 'Not a project';
}

/** The folder above `p`; null at "/". */
export function parentOf(p: string): string | null {
  const t = p.length > 1 ? p.replace(/\/+$/, '') : p;
  if (t === '/' || !t.startsWith('/')) return null;
  const i = t.lastIndexOf('/');
  return i <= 0 ? '/' : t.slice(0, i);
}

/** "/", then every folder down to `p` itself: the branches the tree opens to show where the browser is. */
export function ancestorsOf(p: string): string[] {
  const out = ['/'];
  const parts = p.split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) out.push('/' + parts.slice(0, i + 1).join('/'));
  return out;
}

const encoder = new TextEncoder();

/**
 * A path typed into the browser's address box, made ready to send: "~" means the home folder, double and trailing
 * slashes go. Only plain mistakes are caught here; the server checks everything else (and resolves "..").
 */
export function typedPath(text: string, home: string): { path: string } | { error: string } {
  let t = text.trim();
  if (!t) return { error: 'Type a folder path.' };
  if ((t === '~' || t.startsWith('~/')) && home) t = home + t.slice(1);
  if (!t.startsWith('/')) return { error: 'Type the full path, starting with / (or ~ for your home folder).' };
  if (/[\u0000-\u001f\u007f]/.test(t)) return { error: 'That path has a control character in it.' };
  t = t.replace(/\/{2,}/g, '/');
  if (t.length > 1) t = t.replace(/\/+$/, '');
  if (encoder.encode(t).length > 4096) return { error: 'That path is too long.' };
  return { path: t };
}

/**
 * The Folder box's options: the projects (as the server lists them), the recent folders that aren't project folders
 * (a recent ~/projects/test next to the project option would make two options read "...projects/test"), and any other
 * folder in use or picked with Browse… (e.g. a folder the dialog was opened for).
 */
export function folderOptions(projects: readonly Pick<ProjectInfo, 'path'>[], recent: readonly RecentFolder[], others: ReadonlyArray<string | null | undefined>): { recent: RecentFolder[]; others: string[] } {
  const listed = new Set(projects.map((p) => p.path));
  const rec: RecentFolder[] = [];
  for (const r of [...recent].sort((a, b) => b.at - a.at)) {
    if (!r.path || listed.has(r.path)) continue;
    listed.add(r.path);
    rec.push(r);
  }
  const extra: string[] = [];
  for (const o of others) {
    if (!o || listed.has(o)) continue;
    listed.add(o);
    extra.push(o);
  }
  return { recent: rec, others: extra };
}

/** Where New session starts when it wasn't opened for a folder: the newest recent folder that can still be used, else the first project. */
export function defaultFolder(recent: readonly RecentFolder[], projects: readonly Pick<ProjectInfo, 'path'>[]): string {
  const newest = [...recent].sort((a, b) => b.at - a.at).find((r) => r.path && r.pickable !== false);
  return newest?.path ?? projects[0]?.path ?? '';
}

/** The recent folders out of the server's answer ({ recent: [...] }, or the list itself), unusable rows dropped. */
export function recentOf(r: unknown): RecentFolder[] {
  const list = Array.isArray(r) ? r : (r as { recent?: unknown } | null)?.recent;
  if (!Array.isArray(list)) return [];
  return list.filter((x): x is RecentFolder => !!x && typeof (x as RecentFolder).path === 'string' && (x as RecentFolder).path.startsWith('/'))
    .map((x) => ({ ...x, at: typeof x.at === 'number' ? x.at : 0, pickable: x.pickable !== false }));
}

/** Why a subfolder can't be opened (it is locked, or CodeWorks has no access to it), or null when it can. */
export function rowBlock(e: Pick<FolderEntry, 'locked' | 'noAccess'>): string | null {
  if (e.locked) return e.locked;
  if (e.noAccess) return `CodeWorks can't open this folder: it belongs to ${e.noAccess}.`;
  return null;
}

/** Why "Use this folder" is off for a subfolder (the server's sentence when it gives one), or null when it can be picked. */
export function pickBlock(e: Pick<FolderEntry, 'locked' | 'noAccess' | 'pickable' | 'pickWhy'>): string | null {
  const blocked = rowBlock(e);
  if (blocked) return e.pickWhy || blocked;
  return e.pickable ? null : e.pickWhy || "A session can't be started in this folder.";
}

/**
 * The note over a folder whose subfolders aren't all shown, or null when they all are. The server stops reading a
 * folder after 50,000 items, files included (MAX_READ in server/src/routes/folders.ts): then `total` counts only the
 * folders found before that, so "Showing N of N" would wrongly say nothing is missing.
 */
export function notAllShown(l: Pick<FolderListing, 'entries' | 'total' | 'truncated' | 'capped' | 'partial'>): string | null {
  const n = l.entries.length;
  if (l.capped) {
    return `This folder holds more than 50,000 items, so CodeWorks stopped reading it part way: some folders aren't shown${l.total > n ? ` (showing ${n} of at least ${l.total})` : ''}. To reach one, type its path above.`;
  }
  if (l.partial) return "This folder was slow to read, so only part of it is shown. To reach one that isn't shown, type its path above.";
  if (l.truncated) return `Showing ${n} of ${l.total} folders. To reach one that isn't shown, type its path above.`;
  return null;
}

/** The listing's address. No path: the server starts at the home folder. */
export function listUrl(path: string | null | undefined, hidden: boolean): string {
  return `/api/folders?${path ? `path=${encodeURIComponent(path)}&` : ''}hidden=${hidden ? 1 : 0}`;
}

/** "Show hidden folders" is remembered in this browser (a per-viewer convenience). */
export const HIDDEN_KEY = 'cw-folders-hidden';
export function readHidden(): boolean {
  try { return localStorage.getItem(HIDDEN_KEY) === '1'; } catch { return false; }
}
export function writeHidden(on: boolean) {
  try { if (on) localStorage.setItem(HIDDEN_KEY, '1'); else localStorage.removeItem(HIDDEN_KEY); } catch { /* storage blocked */ }
}
