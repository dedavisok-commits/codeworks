import { create } from 'zustand';
import { api } from '../../lib/api';
import type { SessionStatus } from '../../lib/types';

/**
 * Two sessions in one folder (the feature "Warn when two sessions work in one folder"; the server's side is
 * server/src/services/folderMates.ts). New session and Resume say which other sessions are running where a session is
 * about to start, and a running worksheet shows "Also here" with the files each changed in the last hour. Nothing is
 * ever refused because of it: two sessions in one folder can be what the owner wants.
 */

/** One file a session changed in the last hour: its full path, the path shown (inside the folder), and when. */
export interface MateFile { path: string; shown: string; at: number }
/** Another session running in the same folder (mirrors the server's FolderMate). */
export interface FolderMate {
  id: string; tmux?: string; name?: string; project: string; cwd: string; host?: string;
  status: SessionStatus; activity: string; lastEventAt: number; outside: boolean;
  files: MateFile[]; fileCount: number;
}
/** The worksheet's note: the others, this session's own files, and the files both sides changed (full paths). */
export interface SessionMates { mates: FolderMate[]; mine: MateFile[]; mineCount: number; both: string[] }

const STATUS_WORD: Record<SessionStatus, string> = { working: 'working', needs_input: 'needs you', idle: 'idle', done: 'finished', failed: 'stopped' };

/** How a session is named here: its tmux name (as on the worksheet tabs' sessions, e.g. cw-shop-3), with its own name. */
export function mateName(m: Pick<FolderMate, 'id' | 'tmux' | 'name' | 'outside'>): string {
  const own = m.name && !/^cw-/.test(m.name) ? m.name : '';
  if (m.tmux) return own ? `${own} (${m.tmux})` : m.tmux;
  return `${own || `session ${m.id.slice(0, 8)}`} (outside CodeWorks)`;
}

/** "2 min ago", as Home says it. */
export function agoText(ts: number, now = Date.now()): string {
  const m = Math.floor(Math.max(0, now - ts) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} hr ago` : `${Math.floor(h / 24)} days ago`;
}

/** One line per other session, e.g. "cw-shop-3 is running here (working; last change 2 min ago: server/src/x.ts)". */
export function mateLine(m: FolderMate, now = Date.now()): string {
  const last = m.files[0];
  const what = last ? `last change ${agoText(last.at, now)}: ${last.shown}` : 'no file changes in the last hour';
  return `${mateName(m)} is running here (${STATUS_WORD[m.status] ?? m.status}; ${what})`;
}

/** The mates out of a server answer (an older server, or a failed call, has none). */
export function matesOf(r: unknown): FolderMate[] {
  const list = (r as { mates?: unknown } | null)?.mates;
  return Array.isArray(list) ? (list as FolderMate[]) : [];
}

/** The other sessions running in `folder` (on box `box`, or this server), leaving out `except`. [] when it can't tell. */
export async function matesInFolder(folder: string, box?: string, except?: string): Promise<FolderMate[]> {
  if (!folder) return [];
  const q = new URLSearchParams({ folder });
  if (box) q.set('box', box);
  if (except) q.set('except', except);
  return matesOf(await api<unknown>(`/api/sessions-in-folder?${q}`).catch(() => null));
}

/**
 * Resume's question: "these sessions are running in that folder; resume anyway?". The dialog itself is
 * FolderMates.tsx › MatesConfirmHost, which the main window keeps mounted; with none mounted (the phone layout, an extra
 * screen) the browser's own confirm box asks instead.
 */
export const useMatesConfirm = create<{ ask: { mates: FolderMate[]; resolve: (ok: boolean) => void } | null; hosts: number }>(() => ({ ask: null, hosts: 0 }));

export function confirmMates(mates: FolderMate[]): Promise<boolean> {
  if (!mates.length) return Promise.resolve(true);
  if (useMatesConfirm.getState().hosts > 0) {
    // A question still open (a second Resume clicked meanwhile) is answered no: only one is asked at a time.
    useMatesConfirm.getState().ask?.resolve(false);
    return new Promise((resolve) => useMatesConfirm.setState({ ask: { mates, resolve } }));
  }
  const text = `${mates.map((m) => mateLine(m)).join('\n')}\n\nTwo sessions in one folder can overwrite each other's changes. Resume anyway?`;
  try { return Promise.resolve(window.confirm(text)); } catch { return Promise.resolve(true); }
}

/** Answer the open question (the dialog's buttons). */
export function answerMates(ok: boolean) {
  const a = useMatesConfirm.getState().ask;
  useMatesConfirm.setState({ ask: null });
  a?.resolve(ok);
}

/**
 * Before a Resume starts the conversation again in `cwd`: ask when other sessions are running there. True: go ahead
 * (nobody else is there, the check failed, or the owner said resume anyway).
 */
export async function resumeCheck(cwd: string, host: string | undefined, id: string, ask: (m: FolderMate[]) => Promise<boolean> = confirmMates): Promise<boolean> {
  const mates = await matesInFolder(cwd, host, id);
  return mates.length ? ask(mates) : true;
}
