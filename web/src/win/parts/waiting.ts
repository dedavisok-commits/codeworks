import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { SessionView } from '../../lib/types';
import { WAITING_CHANGED, fmtTime } from './askClaude';
import { fmtSpan, pageHidden } from './statusLine';
import { launchFolderOf, projectOfCwd } from './folderBrowser';

/**
 * Home's Needs you, widened (the feature "One list of everything waiting on you"): besides the sessions stopped on a
 * question, what only the owner can move forward, from every project, as the server lists it (server/src/services/waiting.ts):
 * Ask AI answers he hasn't seen yet, checklist steps and PLAN.md items whose Who line names him, and errors that came
 * back, and the open tasks of every project's Waiting On You window (what Claude asked him to do). Each row says what it
 * is, where and how long it has waited; one click opens the window that shows it. The list only shows things: it never
 * ticks, accepts or marks anything. The owner can clear a row (or all of them): it stays off the list until it happens again
 * (a new answer, an error that comes back, a session that stops again), and Bring back shows what he cleared.
 */

export type WaitingKind =
  | 'answer'
  | 'step'
  | 'plan'
  | 'error'
  | 'task'
  | 'console'
  | 'fuel'
  | 'risk'
  | 'desk';
export interface WaitingItem {
  key: string; kind: WaitingKind; text: string; project: string;
  sessionId?: string; qid?: string; file?: string; projectPath?: string; n?: number; errorId?: number;
  /** A task's id in its project's Waiting On You list (w1, w2, …), as the server names it (services/waiting.ts). */
  taskId?: string;
  /** A Handoff Desk request's id (h1, h2, …). */
  deskId?: string;
  since: number; basis: 'answered' | 'came-back' | 'file' | 'added' | 'paused' | 'held'; firstSeenAt?: number;
}

/** What each kind is called on its row. */
export const KIND_LABEL: Record<WaitingKind, string> = {
  answer: 'Ask AI answer',
  step: 'Your checklist step',
  plan: 'Your plan item',
  error: 'Error came back',
  task: 'Task',
  console: 'Console job',
  fuel: 'Over budget',
  risk: 'Risky command held',
  desk: 'Handoff request',
};

/** The reply's items, each checked, so a bad or empty reply shows nothing rather than breaking Home. */
export function cleanItems(r: unknown): WaitingItem[] {
  const items = r && typeof r === 'object' ? (r as { items?: unknown }).items : undefined;
  if (!Array.isArray(items)) return [];
  return items.filter((x): x is WaitingItem => !!x && typeof x === 'object' && typeof x.key === 'string' && typeof x.text === 'string'
    && typeof x.since === 'number' && Object.hasOwn(KIND_LABEL, x.kind as string));
}

/** "waiting 2 h 10 min" (a file's item: "waiting at least 2 h 10 min", since only the file's time is known). */
export function waitedText(i: WaitingItem, now = Date.now()): string {
  return `waiting ${i.basis === 'file' ? 'at least ' : ''}${fmtSpan(now - i.since)}`;
}

/** How the waiting time was worked out, in plain words (the row's tooltip). */
export function sinceHow(i: WaitingItem, now = Date.now()): string {
  if (i.kind === 'console') return `The session asked for your approval at ${fmtTime(i.since, now)}.`;
  if (i.kind === 'risk') return `Risk-tiered approvals held it at ${fmtTime(i.since, now)}; it waits for your typed approval, and is refused if nobody answers in time.`;
  if (i.kind === 'desk') return `A session put it on the Handoff Desk at ${fmtTime(i.since, now)}; it waits for your Send.`;
  if (i.kind === 'fuel') return `The Hard fuel stop paused it at ${fmtTime(i.since, now)}; it stays until you raise the ceiling or the 5-hour window resets.`;
  if (i.kind === 'task' || i.basis === 'added') return `Claude added it to the Waiting On You window at ${fmtTime(i.since, now)}.`;
  if (i.basis === 'answered') return `Claude answered at ${fmtTime(i.since, now)}, and you haven't opened its Ask AI window since.`;
  if (i.basis === 'came-back') return `You marked it fixed; it happened again at ${fmtTime(i.since, now)}.`;
  const file = i.file ? i.file.split('/').pop() : 'its file';
  return `CodeWorks first saw it in ${file} at ${fmtTime(i.firstSeenAt ?? i.since, now)}. ${file} had last changed at ${fmtTime(i.since, now)}, so it has waited at least since then.`;
}

/** Where: the session's name and project for a session's item, the project for the rest. */
export function whereText(i: WaitingItem, label: string | null): string {
  if (label) return i.project ? `${label} · ${i.project}` : label;
  return i.project || 'CodeWorks';
}

/** A session one click can open: running in CodeWorks on this box, not a test session. */
const openable = (v: SessionView | undefined): v is SessionView => !!v && !!v.tmux && v.status !== 'done' && !v.host && !v.test;

/**
 * What one click opens. answer: its session's Ask AI window; step: its session's To-do & plan window; plan: the
 * To-do & plan window of a session running in that project (the most recently active), else nothing, with why; error:
 * the Error inbox, in a session of its project when one runs, else in the worksheet in front, else (no worksheet open,
 * `sheetsOpen` false) nothing, with why; task: the project's Waiting On You window, in the session that added it while it
 * runs, else in the most recently active session of the project, else nothing, with why; console: its session's Conversation window,
 * where the job's Approve / Decline card shows, else nothing, with why. A task's session must have
 * been started in that very project (where Claude has cd'd to since doesn't matter, as for the window and the server):
 * one started in a project nested in it (an Android app folder) shows the nested project's list, so it never counts
 * (`projects`: the projects known, to tell which holds a session's folder).
 */
export type WaitingTarget =
  | { open: 'askclaude' | 'todo' | 'upnext' | 'waitingonyou' | 'conversation'; session: SessionView }
  | { open: 'handoffdesk'; session?: SessionView }
  | { open: 'errors'; session?: SessionView }
  | { open: null; why: string };
export function targetOf(i: WaitingItem, sessions: SessionView[], sheetsOpen = true, projects: readonly { path: string }[] = []): WaitingTarget {
  const byId = sessions.find((s) => s.id === i.sessionId);
  if (i.kind === 'answer' || i.kind === 'step') {
    return openable(byId) ? { open: i.kind === 'answer' ? 'askclaude' : 'todo', session: byId } : { open: null, why: 'Its session is no longer running in CodeWorks.' };
  }
  // A session the Hard fuel stop paused: its Up next window, where the fuel hold and the Raise buttons are.
  if (i.kind === 'fuel') return openable(byId) ? { open: 'upnext', session: byId } : { open: null, why: 'Its session is no longer running in CodeWorks. Raise the ceiling from the Fuel pill in the top bar.' };
  // A command held for a typed approval: its session's Conversation window, where the card with the typed box shows.
  if (i.kind === 'risk') return openable(byId) ? { open: 'conversation', session: byId } : { open: null, why: 'Its session is no longer running in CodeWorks.' };
  // A console job waiting for approval: its session's Conversation window, where the Approve / Decline card shows.
  if (i.kind === 'console') return openable(byId) ? { open: 'conversation', session: byId } : { open: null, why: 'Its session is no longer running in CodeWorks.' };
  // A Handoff Desk request: the Desk in the worksheet in front (the row names no session: the Desk lists every request).
  if (i.kind === 'desk') return sheetsOpen ? { open: 'handoffdesk' } : { open: null, why: 'No session is open in CodeWorks: open one from Home, and its Handoff Desk window shows this.' };
  const inProject = (s: SessionView) => openable(s) && (i.projectPath ? s.cwd === i.projectPath || s.cwd.startsWith(`${i.projectPath}/`) : s.project === i.project);
  const there = sessions.filter(inProject).sort((a, b) => b.lastEventAt - a.lastEventAt)[0];
  if (i.kind === 'plan') return there ? { open: 'todo', session: there } : { open: null, why: `No session is running in ${i.project}: start one there to see this in its To-do & plan window.` };
  if (i.kind === 'task') {
    const pp = i.projectPath;
    const known = pp && !projects.some((p) => p.path === pp) ? [...projects, { path: pp }] : projects;
    // The project a session was started in (the server's Waiting On You never follows Claude's cd, and neither does the
    // window), so the session that added the task opens it even after it cd'd into a nested project.
    const ownProject = (s: SessionView) => openable(s) && (pp ? projectOfCwd(known, launchFolderOf(s))?.path === pp : s.project === i.project);
    const here = sessions.filter(ownProject).sort((a, b) => b.lastEventAt - a.lastEventAt)[0];
    const own = byId && ownProject(byId) ? byId : here;
    return own ? { open: 'waitingonyou', session: own } : { open: null, why: `No session is running in ${i.project}: start one there to see this in its Waiting On You window.` };
  }
  if (there) return { open: 'errors', session: there };
  return sheetsOpen ? { open: 'errors' } : { open: null, why: 'No session is open in CodeWorks: open one from Home, and its Error inbox window shows this.' };
}

/** A session stopped on a question is cleared under `session:<id>` (the server's services/waiting.ts); the others under their item key. */
export const SESSION_PREFIX = 'session:';

/** What the server lists: what still waits, what the owner cleared that still would, and the stops of sessions he cleared. */
export interface WaitingState { items: WaitingItem[]; hidden: WaitingItem[]; sessionsCleared: Record<string, number> }
export const NO_WAITING: WaitingState = { items: [], hidden: [], sessionsCleared: {} };

/** The reply as a state, each part checked, so a bad or old-server reply shows nothing hidden rather than breaking Home. */
export function cleanState(r: unknown): WaitingState {
  const o = r && typeof r === 'object' ? (r as { hidden?: unknown; sessionsCleared?: unknown }) : {};
  const sessionsCleared: Record<string, number> = {};
  if (o.sessionsCleared && typeof o.sessionsCleared === 'object') {
    for (const [k, v] of Object.entries(o.sessionsCleared)) if (typeof v === 'number' && Number.isFinite(v)) sessionsCleared[k] = v;
  }
  return { items: cleanItems(r), hidden: cleanItems({ items: o.hidden }), sessionsCleared };
}

/** A session stopped on a question is cleared until it stops again (its `since` moves on). */
export function sessionCleared(v: Pick<SessionView, 'id' | 'since'>, cleared: Record<string, number>): boolean {
  return Object.hasOwn(cleared, v.id) && v.since <= cleared[v.id];
}

/** What a click on Clear sends for these rows: each by its key, up to the moment the row shows from. */
export function clearEntries(items: readonly WaitingItem[], sessions: ReadonlyArray<Pick<SessionView, 'id' | 'since'>> = []): Array<{ key: string; upTo: number }> {
  return [...items.map((i) => ({ key: i.key, upTo: i.since })), ...sessions.map((v) => ({ key: SESSION_PREFIX + v.id, upTo: v.since }))];
}

/** Clear these rows (they stay off Home until they happen again), then have every list on this page ask again. */
export async function clearWaiting(entries: Array<{ key: string; upTo: number }>): Promise<void> {
  if (!entries.length) return;
  await api('/api/waiting/clear', { method: 'POST', body: { entries } });
  window.dispatchEvent(new Event(WAITING_CHANGED));
}

/** Bring back everything cleared. */
export async function restoreWaiting(): Promise<void> {
  await api('/api/waiting/restore', { method: 'POST', body: {} });
  window.dispatchEvent(new Event(WAITING_CHANGED));
}

/** How often Home asks for the list again while it shows. */
export const WAITING_POLL_MS = 30_000;

/**
 * The list, asked when Home opens, every 30 s, on Refresh, when an error comes back or is marked, when any Ask Claude
 * list changes (an answer, an Accepted) or any Waiting On You list does (a task added, done, reopened), when the projects change (a PLAN.md saved) and when the Ask AI window
 * marks answers seen in this browser. Each answer that arrives after a newer request was sent is dropped. While
 * CodeWorks is out of sight (minimised, or behind another browser tab) it asks nothing; if anything called for a new
 * ask meanwhile, it asks once the moment CodeWorks shows again.
 */
export function useWaiting(): WaitingItem[] {
  return useWaitingState().items;
}

/** useWaiting with what the owner cleared too (Home's Clear all and Bring back). */
export function useWaitingState(): WaitingState {
  const [state, setState] = useState<WaitingState>(NO_WAITING);
  const errorsVersion = useApp((a) => a.errorsVersion);
  const projects = useApp((a) => a.projects);
  const askEvent = useApp((a) => { for (let k = a.events.length - 1; k >= 0; k--) if (a.events[k].kind.startsWith('ask_claude_') || a.events[k].kind.startsWith('waiting_on_you_') || a.events[k].kind.startsWith('handoff_desk_')) return a.events[k].id; return 0; });
  const seq = useRef(0);
  const stale = useRef(false);
  const load = useCallback(async () => {
    if (pageHidden()) { stale.current = true; return; }
    stale.current = false;
    const n = ++seq.current;
    try { const r = await api<unknown>('/api/waiting'); if (n === seq.current) setState(cleanState(r)); } catch { /* keep what was shown */ }
  }, []);
  useEffect(() => { void load(); }, [load, errorsVersion, projects, askEvent]);
  useEffect(() => {
    const h = () => void load();
    const shown = () => { if (!pageHidden() && stale.current) void load(); };
    window.addEventListener('cw-refresh', h);
    window.addEventListener(WAITING_CHANGED, h);
    document.addEventListener('visibilitychange', shown);
    const iv = setInterval(h, WAITING_POLL_MS);
    return () => {
      window.removeEventListener('cw-refresh', h); window.removeEventListener(WAITING_CHANGED, h);
      document.removeEventListener('visibilitychange', shown); clearInterval(iv);
    };
  }, [load]);
  return state;
}
