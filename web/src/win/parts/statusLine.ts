import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { api } from '../../lib/api';
import type { SessionView } from '../../lib/types';
import { fmtTime } from './askClaude';
import { fmtMin } from './todo';

/**
 * One honest status line for every session (the feature "One honest status line for every session"): the same words on
 * its worksheet tab's tooltip, on Home (Needs you and Running now), behind the title bar's "needs you" button and in
 * Status & helpers. Real times, never a guess:
 *   "Waiting for your answer 2 h 10 min: Which layout?"   (how long since it started waiting)
 *   "Running: npm test · 6 min"                           (how long the tool call running now has run, from the server)
 *   "Finished 2:10 PM"                                    (when its last turn ended)
 * then, when the session has a step checklist (or Claude's own to-do list), its step and the work left as the To-do & plan
 * window works it out: "Step 3 of 7 · about 25 min left (by Claude's estimates)".
 */

/** A session's current task in brief (mirrors server/src/services/todo.ts StepBrief). */
export interface StepBrief { n: number | null; total: number; done: number; text: string; etaMinutes: number | null; etaHow: string }

/** A length of time in plain words: "40 s", "6 min", "2 h 10 min". */
export function fmtSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : fmtMin(Math.floor(s / 60));
}

/** The step part: "Step 3 of 7 · about 25 min left (by Claude's estimates)", "All 7 steps done", or '' with no list. */
export function stepText(b: StepBrief | null | undefined): string {
  if (!b || b.total <= 0) return '';
  if (b.n === null) return `All ${b.total} ${b.total === 1 ? 'step' : 'steps'} done`;
  const head = `Step ${b.n} of ${b.total}`;
  if (b.etaMinutes === null) return `${head} · no estimate yet`;
  if (Math.round(b.etaMinutes) < 1) return `${head} · under 1 min left`;
  return `${head} · about ${fmtMin(b.etaMinutes)} left${b.etaHow ? ` (${b.etaHow})` : ''}`;
}

/** When a session that needs the owner started waiting (its question's own time, else when its state changed). */
export const waitingSince = (v: SessionView): number => v.needs?.at ?? v.since;

/**
 * needs.kind of a box session waiting for the owner (server/src/lib/state.ts BOX_WAITING, from its box's `claude agents`
 * list, and server/src/services/sessions.ts SCREEN_PROMPT, read off its screen). A box has no hooks, so these say a
 * permission in the hooks' words ("Allow: …", or "Claude is asking for your permission" when it can't say for what).
 */
const BOX_NEEDS = new Set(['waiting', 'screen_prompt']);
const ASK_TOOL = 'AskUserQuestion';
const NAMES_ASK = /\bAskUserQuestion\b/;
const GENERIC_PERMISSION = 'Claude is asking for your permission';
const SANDBOX = /^A sandboxed command needs network access\b/;

/**
 * Whether a session needing the owner waits for his OK (a permission) or for his answer (a question). Claude's own question
 * (AskUserQuestion) also fires a PermissionRequest, so a request for that tool, a message naming it, or a question in
 * the call running now is a question, not a permission. A request that names any other tool is a permission; so is a
 * box session's "Allow: …" (its screen or its list is newer than a box log read seconds late, which may still show an
 * earlier question running).
 */
function waitsForOk(v: SessionView): boolean {
  const n = v.needs;
  const msg = n?.message ?? '';
  if (n?.tool) return n.tool !== ASK_TOOL;
  if (NAMES_ASK.test(msg)) return false;
  if (n && BOX_NEEDS.has(n.kind) && (/^Allow: /.test(msg) || msg === GENERIC_PERMISSION || SANDBOX.test(msg))) return true;
  if (v.running?.question) return false;
  return n?.kind === 'permission_request';
}

/** What a question waits with: the question itself, else its message (not a PermissionRequest's "Allow: …"). */
function questionText(v: SessionView): string {
  if (v.running?.question) return v.running.question;
  const n = v.needs;
  const msg = (n?.message ?? '').trim();
  if (n?.tool === ASK_TOOL || NAMES_ASK.test(msg) || n?.kind === 'permission_request') return 'Claude is asking you a question';
  if (n && BOX_NEEDS.has(n.kind) && /^Claude asks: ./.test(msg)) return msg.replace(/^Claude asks: /, '');
  return msg || 'Claude is waiting for you';
}

/** What a permission waits for: its message without "Allow: ". */
function permissionText(v: SessionView): string {
  const msg = (v.needs?.message ?? '').replace(/^Allow: /, '').trim();
  return msg && msg !== GENERIC_PERMISSION ? msg : 'a permission prompt';
}

/** What the session is doing or waiting for, with its real time (no step part). */
export function stateText(v: SessionView, now = Date.now()): string {
  switch (v.status) {
    case 'needs_input': {
      const waited = fmtSpan(now - waitingSince(v));
      if (waitsForOk(v)) return `Waiting for your OK ${waited}: ${permissionText(v)}`;
      return `Waiting for your answer ${waited}: ${questionText(v)}`;
    }
    case 'working': {
      if (v.running) return `${v.running.summary} · ${fmtSpan(now - v.running.at)}`;
      const n = v.subagents?.length ?? 0;
      return `Working ${fmtSpan(now - v.since)}${n ? ` · ${n} ${n === 1 ? 'helper' : 'helpers'} running` : ''}`;
    }
    case 'idle': return v.turnEndedAt ? `Finished ${fmtTime(v.turnEndedAt, now)}` : `Idle since ${fmtTime(v.since, now)}`;
    case 'failed': return `Error at ${fmtTime(v.since, now)}: ${v.lastError?.message ?? v.activity}`;
    default: return `Ended ${fmtTime(v.since, now)}`;
  }
}

/** The whole line: what it is doing with its time, then its step (an ended session has no step part). */
export function statusLine(v: SessionView, step?: StepBrief | null, now = Date.now()): string {
  const st = v.status === 'done' ? '' : stepText(step);
  return [stateText(v, now), st].filter(Boolean).join(' · ');
}

/** The title bar's "needs you" button: how long the one that has waited longest has waited ("waiting 2 h 10 min"). */
export function oldestWait(waiting: SessionView[], now = Date.now()): string {
  if (!waiting.length) return '';
  const first = Math.min(...waiting.map(waitingSince));
  return `${waiting.length === 1 ? 'waiting' : 'oldest waiting'} ${fmtSpan(now - first)}`;
}

/** Re-render every `ms` (default 15 s), so the times in a status line move on while nothing else changes. */
export function useClock(ms = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const h = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(h); }, [ms]);
  return now;
}

/* ---------------- each session's step, asked from the server ---------------- */

/** How often the step briefs are asked again while something shows a status line. */
export const STEPS_POLL_MS = 10_000;

/**
 * CodeWorks is out of sight in this browser window: minimised, or behind another browser tab. The one test of it for the
 * whole page: the polls that only feed what is on screen (the step briefs here, Home's waiting list and catch-up lines)
 * skip their turns then and ask once as soon as it shows, and the catch-up card counts no look at a tab meanwhile.
 */
export const pageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

interface StepsState { steps: Record<string, StepBrief>; set(steps: Record<string, StepBrief>): void }
export const useSteps = create<StepsState>((set) => ({ steps: {}, set: (steps) => set({ steps }) }));

let users = 0;
let timer: ReturnType<typeof setInterval> | null = null;
/** Ask once now (exported for tests). */
export async function loadSteps(): Promise<void> {
  try {
    const r = await api<{ steps?: Record<string, StepBrief> }>('/api/todo/steps');
    useSteps.getState().set(r && typeof r.steps === 'object' && r.steps ? r.steps : {});
  } catch { /* keep what we had */ }
}

/** A turn of the poll: skipped while CodeWorks is out of sight. */
const tick = () => { if (!pageHidden()) void loadSteps(); };
/** CodeWorks shows again: ask at once, so the lines are current from the first look. */
const onVisibility = () => { if (!pageHidden()) void loadSteps(); };

/**
 * Every session's step brief, asked every 10 s while at least one part of the page that shows a status line is open and
 * CodeWorks is in sight (not minimised or behind another browser tab: then it asks again the moment it shows).
 */
export function useStepBriefs(): Record<string, StepBrief> {
  useEffect(() => {
    users++;
    if (users === 1) {
      if (!pageHidden()) void loadSteps();
      timer = setInterval(tick, STEPS_POLL_MS);
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      users--;
      if (users === 0 && timer) { clearInterval(timer); timer = null; document.removeEventListener('visibilitychange', onVisibility); }
    };
  }, []);
  return useSteps((s) => s.steps);
}
