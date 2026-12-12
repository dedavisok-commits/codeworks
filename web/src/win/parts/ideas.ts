import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';

/**
 * Future ideas: the project's list of ideas, which the server keeps in
 * <project>/.codeworks/ideas.md (server/src/lib/ideasFile.ts). These types mirror its answers.
 */

export type IdeaGroup = 'mine' | 'suggested';
export interface Idea {
  /** Names the idea's content: with its group and place it aims a change at exactly this idea. */
  key: string;
  title: string;
  /** The note line as written ("Added 2026-10-13 by the owner · about 2 hours"), '' when there is none. */
  note: string;
  by: string | null;
  added: string | null;
  kept: string | null;
  size: string | null;
  details: string;
}
/** GET /api/ideas, and what every change answers: the list as the file is now. */
export interface IdeasState {
  path: string;
  exists: boolean;
  /** The file's hash (null: no file yet): the window's check for changes made on disk. */
  hash: string | null;
  mine: Idea[];
  suggested: Idea[];
  /** Sections of the file the window doesn't show (kept as they are). */
  other: string[];
  /** Text in the lists that belongs to no idea (a bullet list typed by hand): how many lines, where, and the first. */
  loose: { lines: number; group: IdeaGroup; first: string } | null;
  /**
   * A code block or comment opened by hand and never closed (read as text): the first one's line (1 is the first), the
   * idea it is in, what it opens, its text, and how many there are. A change that would close it is refused (400), the
   * refusal saying where it is.
   */
  stray: { line: number; idea: string | null; kind: 'code' | 'comment'; text: string; count: number } | null;
  /** A change's answer: the earlier version it replaced, which ideaUndo puts back (kept in .codeworks/ideas-history). */
  undo?: string;
  /** An edit's answer: what a new title did to the requirements' links to the idea (renamed them too, or left them and why). */
  note?: string;
}
/** Where a change is aimed: the idea's group, its place in it and its key, as the window shows them. */
export interface IdeaAt { group: IdeaGroup; index: number; key: string }
export interface IdeaFields { title: string; details: string; size: string }

const enc = encodeURIComponent;
export const ideasUrl = (project: string, hashOnly = false) => `/api/ideas?project=${enc(project)}${hashOnly ? '&hashOnly=1' : ''}`;
const post = (op: string, body: Record<string, unknown>) => api<IdeasState>(`/api/ideas/${op}`, { body });
export const ideaAdd = (project: string, f: IdeaFields) => post('add', { project, ...f });
export const ideaEdit = (project: string, at: IdeaAt, f: IdeaFields) => post('edit', { project, at, ...f });
export const ideaRemove = (project: string, at: IdeaAt) => post('remove', { project, at });
export const ideaMove = (project: string, at: IdeaAt, dir: 'up' | 'down') => post('move', { project, at, dir });
export const ideaKeep = (project: string, at: IdeaAt) => post('keep', { project, at });
export const ideaDrop = (project: string, at: IdeaAt) => post('drop', { project, at });
/** Put back the version a change replaced (`version`), while the list is still as that change left it (`hash`). */
export const ideaUndo = (project: string, version: string, hash: string) => post('undo', { project, version, hash });

/** How often an open window checks the file for changes made on disk (as the Notepad does). */
export const POLL_MS = 5000;

/** What Send to Claude puts in the message box: the idea's title, then its details. */
export function sendText(idea: Pick<Idea, 'title' | 'details'>): string {
  const d = idea.details.trim();
  return `Let's work on this idea from Future ideas: ${idea.title}${d ? `\n\n${d}` : ''}`;
}

/**
 * Where an idea is after the list changed under an edit: the same idea unchanged (only moved), nearest to where it
 * was; else the one idea with its title, added by the same one on the same day. null when there is none, or more than
 * one (it was removed, renamed or copied on disk), so an edit never lands on another idea with the same title.
 */
export function findAgain(list: Idea[], before: Idea, near: number): number | null {
  const at = (ok: (i: Idea) => boolean) => list.flatMap((i, k) => (ok(i) ? [k] : []));
  const same = at((i) => i.key === before.key);
  if (same.length) return same.reduce((a, b) => (Math.abs(b - near) < Math.abs(a - near) ? b : a));
  const like = at((i) => i.title === before.title && i.by === before.by && i.added === before.added && i.kept === before.kept);
  return like.length === 1 ? like[0] : null;
}

/**
 * The project's list: read when the window opens, and again within POLL_MS whenever the file changes on disk (Claude
 * edited it, or another window did), checked by its hash while the page is showing; until a first read succeeds, each
 * check reads again. `onDisk` is told when a change made elsewhere came in. `change` runs one change and shows the list
 * it answers; no check runs meanwhile, and an answer that comes back after a newer read or change, or after the project
 * changed, is dropped.
 */
export function useIdeas(project: string, { onDisk }: { onDisk?: () => void } = {}) {
  const [state, setState] = useState<{ project: string; data: IdeasState | null; error: string }>({ project, data: null, error: '' });
  /** Bumped by every read and every change, so a late answer can be told apart. */
  const seq = useRef(0);
  const pending = useRef(0);
  /** Reads under way: a read again after a failed one waits for them (a slow answer is never dropped for a newer one). */
  const reading = useRef(0);
  const shown = useRef<{ project: string; hash: string | null } | null>(null);
  /** The project this view shows now: a change's answer for another one is never shown under it. */
  const now = useRef(project);
  now.current = project;
  const told = useRef(onDisk);
  told.current = onDisk;
  const show = useCallback((data: IdeasState) => { shown.current = { project, hash: data.hash }; setState({ project, data, error: '' }); }, [project]);

  /** Read the list now; resolves to it (null when it couldn't be read). */
  const reload = useCallback(async (): Promise<IdeasState | null> => {
    const n = ++seq.current;
    reading.current++;
    try {
      const data = await api<IdeasState>(ideasUrl(project));
      if (n === seq.current) show(data);
      return data;
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ project, data: cur.project === project ? cur.data : null, error: (e as Error).message }));
      return null;
    } finally { reading.current--; }
  }, [project, show]);

  const change = useCallback(async (call: () => Promise<IdeasState>): Promise<IdeasState> => {
    pending.current++;
    seq.current++;
    try {
      const data = await call();
      if (now.current !== project) return data; // the view moved on to another project meanwhile
      seq.current++;
      show(data);
      return data;
    } finally { pending.current--; }
  }, [project, show]);

  useEffect(() => { shown.current = null; void reload(); }, [reload]);
  useEffect(() => {
    const h = setInterval(() => {
      const was = shown.current;
      if (document.visibilityState !== 'visible' || pending.current) return;
      // Nothing of this project showing yet (the first read failed: CodeWorks restarting, a blip): read it again.
      if (!was || was.project !== project) { if (!reading.current) void reload(); return; }
      const n = seq.current;
      void api<{ hash: string | null }>(ideasUrl(project, true)).then(async (r) => {
        if (n !== seq.current || pending.current || r.hash === was.hash) return;
        const data = await reload();
        // Only a list that came in from disk and is now showing (not one a change of this window replaced).
        if (data && data.hash !== was.hash && shown.current?.hash === data.hash) told.current?.();
      }).catch((e) => {
        // The list grew past the limit on disk (Claude edits it by hand): read it, so the window says why, not an old list.
        if (n === seq.current && e instanceof ApiError && e.status === 413) void reload();
      });
    }, POLL_MS);
    return () => clearInterval(h);
  }, [project, reload]);

  // Another project (the worksheet's session moved): never show the previous project's list under it.
  const mine = state.project === project;
  return { data: mine ? state.data : null, error: mine ? state.error : '', reload, change };
}
