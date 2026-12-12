import { useCallback, useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { pageHidden } from './statusLine';
import type { WaitingItem } from './waiting';

/**
 * The console helper: a project's session asks, through the bridge tool console_request, to set
 * something up on a developer console website (Google Cloud, Google Play Console, Anthropic Console, OpenClaw, …).
 * The owner approves the job once; the session then does all of it in CodeWorks' browser. These types mirror the server's
 * answers (B1 to B4); the card in the Conversation window (ConsoleCard.tsx), Home's Needs
 * you row, the worksheet tab's flash, the Dev Console window (DevConsole.tsx) and Settings › Console helper all read them.
 */

export type ConsoleStatus = 'waiting' | 'approved' | 'done' | 'declined' | 'stopped';
export interface ConsoleLogLine { at: number; kind: 'action' | 'change' | 'note'; text: string }
/** Take the wheel (Dev Console): who has the browser. 'taking' and 'returning' last a few seconds; an error is the last thing that went wrong with it. */
export type WheelPhase = 'taking' | 'held' | 'returning';
export interface JobWheel { state?: WheelPhase; error?: string }
const PHASES: readonly WheelPhase[] = ['taking', 'held', 'returning'];
export interface ConsoleJob {
  id: string; sessionId: string; project: string; site: string; url: string; title: string; steps: string[]; status: ConsoleStatus;
  createdAt: number; approvedAt?: number; endedAt?: number; summary?: string; stepNow?: number; log: ConsoleLogLine[]; wheel?: JobWheel;
  /** How it was approved: the Approve button, his message about the card, or his own message that asked for the work (an order). */
  approvedBy?: 'button' | 'message' | 'order';
  /** His words that approved it ('message' and 'order'), cut short. */
  approvedWords?: string;
  /** 'owner': he pressed Stop. */
  stoppedBy?: 'owner';
}
export interface ConsoleSite { name: string; url: string }
/** The saved Google login as the server tells it: the email, whether a password is saved, and whether Chrome is signed in. The password itself never comes back. */
export interface ConsoleGoogle { email: string; hasPassword: boolean; signedIn: boolean }
export interface ConsoleSettings { google: ConsoleGoogle; sites: ConsoleSite[] }

const STATUSES: readonly ConsoleStatus[] = ['waiting', 'approved', 'done', 'declined', 'stopped'];
const KINDS: readonly ConsoleLogLine['kind'][] = ['action', 'change', 'note'];
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** A job's wheel as the server tells it: a known phase and/or an error text; nothing else. */
function cleanWheel(w: unknown): JobWheel | undefined {
  if (!w || typeof w !== 'object') return undefined;
  const { state, error } = w as { state?: unknown; error?: unknown };
  const out: JobWheel = {};
  if (PHASES.includes(state as WheelPhase)) out.state = state as WheelPhase;
  if (typeof error === 'string' && error) out.error = error.slice(0, 500);
  return out.state || out.error ? out : undefined;
}

/** The jobs of `GET /api/console/jobs` (`{ project, jobs }`, or `{ jobs }` without a project), each checked, so a bad or old-server reply shows nothing rather than breaking a window. */
export function cleanJobs(r: unknown): ConsoleJob[] {
  const list = r && typeof r === 'object' ? (r as { jobs?: unknown }).jobs : undefined;
  if (!Array.isArray(list)) return [];
  const out: ConsoleJob[] = [];
  for (const x of list as unknown[]) {
    if (!x || typeof x !== 'object') continue;
    const j = x as Partial<ConsoleJob>;
    if (typeof j.id !== 'string' || typeof j.sessionId !== 'string' || typeof j.title !== 'string' || !STATUSES.includes(j.status as ConsoleStatus) || !isNum(j.createdAt)) continue;
    out.push({
      id: j.id, sessionId: j.sessionId, project: typeof j.project === 'string' ? j.project : '', site: typeof j.site === 'string' ? j.site : '', url: typeof j.url === 'string' ? j.url : '',
      title: j.title, steps: Array.isArray(j.steps) ? j.steps.filter((s): s is string => typeof s === 'string') : [], status: j.status as ConsoleStatus, createdAt: j.createdAt,
      ...(isNum(j.approvedAt) ? { approvedAt: j.approvedAt } : {}), ...(isNum(j.endedAt) ? { endedAt: j.endedAt } : {}),
      ...(typeof j.summary === 'string' ? { summary: j.summary } : {}), ...(isNum(j.stepNow) ? { stepNow: j.stepNow } : {}),
      ...(cleanWheel(j.wheel) ? { wheel: cleanWheel(j.wheel) } : {}),
      ...(j.approvedBy === 'button' || j.approvedBy === 'message' || j.approvedBy === 'order' ? { approvedBy: j.approvedBy } : {}),
      ...(typeof j.approvedWords === 'string' && j.approvedWords ? { approvedWords: j.approvedWords.slice(0, 300) } : {}),
      ...(j.stoppedBy === 'owner' ? { stoppedBy: 'owner' as const } : {}),
      log: Array.isArray(j.log) ? j.log.filter((l): l is ConsoleLogLine => !!l && typeof l === 'object' && isNum(l.at) && typeof l.text === 'string' && KINDS.includes(l.kind)) : [],
    });
  }
  return out;
}

/** The card's line for a job his own message approved (none for one approved with the button). */
export function approvedByLine(j: Pick<ConsoleJob, 'approvedBy' | 'approvedWords'>): string | null {
  if (j.approvedBy !== 'order' && j.approvedBy !== 'message') return null;
  return j.approvedWords ? `Approved by your message: “${j.approvedWords}”` : 'Approved by your message';
}

/** Newest first, by when the job was asked for. */
export const newestFirst = (jobs: readonly ConsoleJob[]): ConsoleJob[] => [...jobs].sort((a, b) => b.createdAt - a.createdAt);

/**
 * The job a session's card shows: its waiting or approved one (one of them at a time), else none. A job that has ended
 * leaves the card at once; what it did stays in the Dev Console window.
 */
export function cardJob(jobs: readonly ConsoleJob[], sessionId: string): ConsoleJob | null {
  return newestFirst(jobs.filter((j) => j.sessionId === sessionId)).find((j) => j.status === 'waiting' || j.status === 'approved') ?? null;
}

/** What a job did to the site: the lines Claude recorded with console_change, in order. */
export const changesOf = (j: ConsoleJob): ConsoleLogLine[] => j.log.filter((l) => l.kind === 'change');

/** Every step it took (the browser actions and its notes), in order. */
export const stepsOf = (j: ConsoleJob): ConsoleLogLine[] => j.log.filter((l) => l.kind !== 'change');

/** "Working · Step 3 of 4" (or "Working · Starting" before Claude has said which step it is on). */
export function progressLine(j: ConsoleJob): string {
  const m = j.steps.length;
  if (!j.stepNow || j.stepNow < 1) return 'Working · Starting';
  return `Working · Step ${m ? Math.min(j.stepNow, m) : j.stepNow}${m ? ` of ${m}` : ''}`;
}

/** What each status is called, in plain words. */
export const STATUS_WORD: Record<ConsoleStatus, string> = {
  waiting: 'Waiting for your approval', approved: 'Working', done: 'Done', declined: 'Declined', stopped: 'Stopped partway',
};

/** The folder name of a project path, for a row's "where". */
export const projectName = (path: string) => path.split('/').filter(Boolean).pop() || path;

/** A waiting job as a row of Home's Needs you (kind 'console'): it opens the session's Conversation window, where the card is. */
export function consoleItem(j: ConsoleJob): WaitingItem {
  return {
    key: `console:${j.id}`, kind: 'console', text: `${j.site || 'Console'}: ${j.title}`, project: projectName(j.project), projectPath: j.project || undefined,
    sessionId: j.sessionId, since: j.createdAt, basis: 'added',
  };
}

/* ---------------- the lists, asked from the server ---------------- */

export const consoleJobsUrl = (project?: string) => `/api/console/jobs${project ? `?project=${encodeURIComponent(project)}` : ''}`;
/** Approve or Decline a waiting job, or Stop a working one, for a job of `project`; the server answers `{ ok, job }`. */
export const consoleAct = (id: string, action: 'approve' | 'decline' | 'stop', project: string) =>
  api<{ ok: boolean; job: ConsoleJob }>(`/api/console/jobs/${encodeURIComponent(id)}/${action}`, { body: { project } });

/** Take the wheel / hand it back / tell the server he is using the screen (at most every 30 s), for a job of `project`. */
export const wheelAct = (id: string, action: 'wheel' | 'wheel/return' | 'wheel/active', project: string) =>
  api<{ ok: boolean }>(`/api/console/jobs/${encodeURIComponent(id)}/${action}`, { body: { project } });

/** How often Home and the worksheet tabs ask for the waiting jobs again, and an open Dev Console window (or a working card) for its project's. */
export const CONSOLE_WAITING_POLL_MS = 30_000;
export const CONSOLE_POLL_MS = 5_000;

/** The jobs waiting for the owner's approval, from every project: shared, so a tab, Home and a card read one list. */
export const useConsoleStore = create<{ waiting: ConsoleJob[]; set(waiting: ConsoleJob[]): void }>((set) => ({ waiting: [], set: (waiting) => set({ waiting }) }));

/**
 * The waiting job each session's card shows now, and since when (ConsoleCard keeps it). Send in the Conversation window
 * names the jobs whose card has been on screen at least CARD_SEEN_MS, so a go-ahead typed in the chat approves only a job
 * the owner could see, never one that replaced it a moment before (server: services/ownerWord.ts, consoleJobs.ts byWord).
 */
export const CARD_SEEN_MS = 3_000;
export const useCardShown = create<{
  shown: Record<string, { id: string; since: number; n: number }>;
  /** A card of `sessionId` shows job `id` (one more window showing it). */
  show(sessionId: string, id: string, now?: number): void;
  /** One window no longer shows that card. */
  hide(sessionId: string, id: string): void;
}>((set) => ({
  shown: {},
  show: (sessionId, id, now = Date.now()) => set((s) => {
    const cur = s.shown[sessionId];
    return { shown: { ...s.shown, [sessionId]: cur?.id === id ? { ...cur, n: cur.n + 1 } : { id, since: now, n: 1 } } };
  }),
  hide: (sessionId, id) => set((s) => {
    const cur = s.shown[sessionId];
    if (!cur || cur.id !== id) return s;
    if (cur.n > 1) return { shown: { ...s.shown, [sessionId]: { ...cur, n: cur.n - 1 } } };
    const rest = { ...s.shown };
    delete rest[sessionId];
    return { shown: rest };
  }),
}));
/** The jobs of this session whose card has shown long enough to be answered in the chat (none, or the one). */
export function cardsSeen(sessionId: string, now = Date.now()): string[] {
  const c = useCardShown.getState().shown[sessionId];
  return c && now - c.since >= CARD_SEEN_MS ? [c.id] : [];
}

let inFlight: Promise<void> | null = null;
let askedAt = 0;
/** Ask for the waiting jobs once, however many windows ask together (and not again within a second). */
function loadWaiting(force: boolean): Promise<void> {
  // An event during a read means the read may be out of date: ask once more when it is done.
  if (inFlight) return force ? inFlight.then(() => loadWaiting(true)) : inFlight;
  if (!force && Date.now() - askedAt < 1000) return Promise.resolve();
  askedAt = Date.now();
  inFlight = api<unknown>(consoleJobsUrl()).then((r) => { useConsoleStore.getState().set(cleanJobs(r).filter((j) => j.status === 'waiting')); }, () => { /* keep what was shown */ })
    .finally(() => { inFlight = null; });
  return inFlight;
}

/**
 * Keeps the shared list of waiting jobs fresh: asked when it first shows, on every `console_job` message, every 30 s, and
 * when CodeWorks shows again after being out of sight. Home and the Sessions page call this; everything else only reads
 * `useConsoleStore`. Returns the waiting jobs.
 */
export function useConsoleWaiting(): ConsoleJob[] {
  const waiting = useConsoleStore((s) => s.waiting);
  const lastEvent = useApp((a) => a.consoleVersion);
  const stale = useRef(false);
  useEffect(() => { if (pageHidden()) stale.current = true; else void loadWaiting(true); }, [lastEvent]);
  useEffect(() => {
    const tick = () => { if (pageHidden()) { stale.current = true; return; } void loadWaiting(false); };
    const shown = () => { if (!pageHidden() && stale.current) { stale.current = false; void loadWaiting(true); } };
    document.addEventListener('visibilitychange', shown);
    const iv = setInterval(tick, CONSOLE_WAITING_POLL_MS);
    return () => { document.removeEventListener('visibilitychange', shown); clearInterval(iv); };
  }, []);
  return waiting;
}

/**
 * One project's jobs (its history), newest first: asked when the window opens, on every `console_job` message, and every
 * `pollMs` while the page shows (0: no polling). An answer that comes after a newer ask, or for another project, is dropped.
 */
export function useProjectJobs(project: string | null, pollMs: number | ((jobs: ConsoleJob[]) => number)) {
  const [state, setState] = useState<{ project: string | null; jobs: ConsoleJob[] | null; error: string }>({ project, jobs: null, error: '' });
  const lastEvent = useApp((a) => a.consoleVersion);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!project) return;
    const n = ++seq.current;
    try {
      const jobs = newestFirst(cleanJobs(await api<unknown>(consoleJobsUrl(project))));
      if (n === seq.current) setState({ project, jobs, error: '' });
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ project, jobs: cur.project === project ? cur.jobs : null, error: (e as Error).message }));
    }
  }, [project]);
  useEffect(() => { void reload(); }, [reload, lastEvent]);
  const mine = state.project === project;
  const jobs = mine ? state.jobs : null;
  const ms = typeof pollMs === 'function' ? pollMs(jobs ?? []) : pollMs;
  useEffect(() => {
    if (!ms) return;
    const h = setInterval(() => { if (!pageHidden()) void reload(); }, ms);
    return () => clearInterval(h);
  }, [ms, reload]);
  return { jobs, error: mine ? state.error : '', reload };
}
