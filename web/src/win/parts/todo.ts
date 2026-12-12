import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { PROFILE } from '../../profile';

/**
 * The To-do & plan window: what GET /api/sessions/:id/todo sends (mirrors
 * server/src/services/todo.ts, lib/checklist.ts and lib/estimate.ts) and the plain words the window shows for each step:
 * when it runs, how it is done, who does it and how long it takes. Times are Claude's working time from CodeWorks'
 * activity clock (not nights, not time spent waiting for the owner), and every estimate says how it was worked out.
 */

/* ---------------- shapes ---------------- */

/** Claude's own detail lines under a step ('' when the line is missing). */
export interface StepClaude { when: string; how: string; who: string; eta: string }
/** Work left. minutes null: no estimate yet; basis says how the number was worked out. */
export interface Eta { minutes: number | null; basis: string }
/** done; the current step: running (Claude is working), waiting (on the owner's answer) or paused (Claude is idle); later. */
export type StepState = 'done' | 'running' | 'waiting' | 'paused' | 'later';
/**
 * A helper (subagent) CodeWorks saw start while the step was the current one (SubagentStart / SubagentStop hooks).
 * noStopSignal: its own stopped signal never came; it was closed out at the end of the turn that no longer listed it.
 */
export interface TodoHelper { id: string; type: string; description: string; model: string; startedAt: number; stoppedAt: number | null; noStopSignal?: true }
export interface TodoStep {
  n: number; text: string; state: StepState; claude: StepClaude; estimateMin: number | null; waitsOnOwner: boolean;
  startedAt: number | null; finishedAt: number | null; workMin: number | null;
  /** ticked in the same save as step n (the first of that run) */
  tickedWith: number | null; over: boolean;
  startsInMin: number | null; startsInBasis: string; helpers: TodoHelper[];
  /** Claude's estimate at its track record (an open step with an estimate, once the record has enough steps), else null. */
  trackMin: number | null;
}
export interface TodoMeter { done: number; total: number; percent: number; eta: Eta; source: string }
export interface TodoPlanItem { n: number; text: string; section?: string; claude: StepClaude; estimateMin: number | null; waitsOnOwner: boolean }
export type TodoSource = 'step checklist' | "Claude's to-do list";
/** A timed step in Claude's track record (server/src/lib/trackRecord.ts): its estimate beside the work it really took. */
export interface TrackEntry { id: string; at: number; text: string; estimateMin: number; workMin: number; steps: number; sessionId: string; project: string }
/** A reminder CodeWorks gave Claude about its checklist: mid-turn, or sending it back at the end of a turn. */
export interface Reminder { at: number; sessionId: string; project: string; kind: 'mid-turn' | 'end-of-turn'; reasons: string[] }
/** Claude's track record with its estimates (all sessions) and this session's reminders. */
export interface TrackView {
  count: number; ratio: number | null; within: number;
  /** enough timed steps for the second figure beside Claude's estimates */
  enough: boolean;
  /** the current task's work left at that track record */
  etaMin: number | null;
  /** newest first; the first `count` are the ones counted */
  steps: TrackEntry[];
  reminders: Reminder[];
}
export interface TodoPlan extends TodoMeter { file: string; sections: Array<{ name: string; done: number; total: number }>; open: TodoPlanItem[] }
export interface TodoView {
  now: number; source: TodoSource | null; file: string | null; changedAt: number | null;
  /** Claude's working minutes since the list last changed */
  quietMin: number | null;
  task: TodoMeter | null; steps: TodoStep[]; plan: TodoPlan | null;
  track: TrackView;
}

/* ---------------- reading the answer ---------------- */

const rec = (x: unknown): Record<string, unknown> | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const objects = (x: unknown): Array<Record<string, unknown>> => (Array.isArray(x) ? x.map(rec).filter((o): o is Record<string, unknown> => o !== null) : []);
const STATES: readonly StepState[] = ['done', 'running', 'waiting', 'paused', 'later'];

const claudeOf = (x: unknown): StepClaude => { const o = rec(x) ?? {}; return { when: str(o.when), how: str(o.how), who: str(o.who), eta: str(o.eta) }; };
function meterOf(x: unknown): TodoMeter | null {
  const o = rec(x);
  if (!o) return null;
  const e = rec(o.eta) ?? {};
  return { done: num(o.done) ?? 0, total: num(o.total) ?? 0, percent: num(o.percent) ?? 0, eta: { minutes: num(e.minutes), basis: str(e.basis) }, source: str(o.source) };
}

/** True when the step waits on the owner: the field's name now, or the old one an older server still sends (profile legacyOwnerFields). */
function waitsFlag(o: Record<string, unknown>): boolean {
  const old = PROFILE.legacyOwnerFields;
  return o.waitsOnOwner === true || (!!old && o[old.waits] === true);
}

/** The server's answer with every missing field filled in (null, [] or ''), so the window never trips over an old or partial one. */
export function normalizeTodo(x: unknown, now = Date.now()): TodoView {
  const o = rec(x) ?? {};
  const source = o.source === 'step checklist' || o.source === "Claude's to-do list" ? o.source : null;
  const steps = objects(o.steps).map((s, i): TodoStep => ({
    n: num(s.n) ?? i + 1, text: str(s.text), state: STATES.includes(s.state as StepState) ? (s.state as StepState) : 'later',
    claude: claudeOf(s.claude), estimateMin: num(s.estimateMin), waitsOnOwner: waitsFlag(s),
    startedAt: num(s.startedAt), finishedAt: num(s.finishedAt), workMin: num(s.workMin), tickedWith: num(s.tickedWith), over: s.over === true,
    startsInMin: num(s.startsInMin), startsInBasis: str(s.startsInBasis),
    helpers: objects(s.helpers).map((h) => ({ id: str(h.id), type: str(h.type), description: str(h.description), model: str(h.model), startedAt: num(h.startedAt) ?? 0, stoppedAt: num(h.stoppedAt), ...(h.noStopSignal === true ? { noStopSignal: true as const } : {}) })),
    trackMin: num(s.trackMin),
  }));
  const p = rec(o.plan);
  const pm = meterOf(p);
  const plan: TodoPlan | null = p && pm ? {
    ...pm, file: str(p.file),
    sections: objects(p.sections).map((x) => ({ name: str(x.name), done: num(x.done) ?? 0, total: num(x.total) ?? 0 })),
    open: objects(p.open).map((x, i) => ({ n: num(x.n) ?? i + 1, text: str(x.text), section: str(x.section) || undefined, claude: claudeOf(x.claude), estimateMin: num(x.estimateMin), waitsOnOwner: waitsFlag(x) })),
  } : null;
  return { now: num(o.now) ?? now, source, file: str(o.file) || null, changedAt: num(o.changedAt), quietMin: num(o.quietMin), task: meterOf(o.task), steps, plan, track: trackOf(o.track) };
}

function trackOf(x: unknown): TrackView {
  const t = rec(x) ?? {};
  const ratio = num(t.ratio);
  return {
    count: num(t.count) ?? 0, ratio, within: num(t.within) ?? 0, enough: t.enough === true && ratio !== null, etaMin: num(t.etaMin),
    steps: objects(t.steps).flatMap((e): TrackEntry[] => {
      const est = num(e.estimateMin), work = num(e.workMin), at = num(e.at);
      return est === null || work === null || at === null ? [] : [{ id: str(e.id), at, text: str(e.text), estimateMin: est, workMin: work, steps: num(e.steps) ?? 1, sessionId: str(e.sessionId), project: str(e.project) }];
    }),
    reminders: objects(t.reminders).flatMap((r): Reminder[] => {
      const at = num(r.at);
      if (at === null || (r.kind !== 'mid-turn' && r.kind !== 'end-of-turn')) return [];
      return [{ at, sessionId: str(r.sessionId), project: str(r.project), kind: r.kind, reasons: Array.isArray(r.reasons) ? r.reasons.map(str).filter(Boolean) : [] }];
    }),
  };
}

/** How often the window asks again. */
export const TODO_POLL_MS = 5000;

/** The To-do view of a session, asked again every 5 s (null until the first answer). */
export function useTodo(sessionId: string): TodoView | null {
  const [v, setV] = useState<TodoView | null>(null);
  useEffect(() => {
    setV(null);
    let live = true;
    const load = () => api<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/todo`).then((r) => { if (live) setV(normalizeTodo(r)); }).catch(() => undefined);
    void load();
    const h = setInterval(load, TODO_POLL_MS);
    return () => { live = false; clearInterval(h); };
  }, [sessionId]);
  return v;
}

/* ---------------- words ---------------- */

/** A time of day on this computer's clock, hours and minutes. */
export const clock = (ts: number): string => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Minutes in plain words: "under 1 min", "25 min", "1 h", "1 h 5 min". */
export function fmtMin(m: number): string {
  const r = Math.round(m);
  if (!(r >= 1)) return 'under 1 min';
  if (r < 60) return `${r} min`;
  const h = Math.floor(r / 60), mm = r % 60;
  return mm ? `${h} h ${mm} min` : `${h} h`;
}
/** "about 25 min", or "under 1 min" (never "about under 1 min"). */
const aboutMin = (m: number): string => (Math.round(m) >= 1 ? `about ${fmtMin(m)}` : 'under 1 min');

const isCurrent = (st: StepState) => st === 'running' || st === 'waiting' || st === 'paused';
/** The number of the step being worked on (running, on hold or paused), or null. */
export const currentStep = (steps: TodoStep[]): number | null => steps.find((s) => isCurrent(s.state))?.n ?? null;

/** An ETA line Claude wrote that has no length of time in it ("soon", "a few minutes"). */
const unreadEta = (s: { estimateMin: number | null; claude: StepClaude }) => (s.estimateMin === null && s.claude.eta ? s.claude.eta : '');

/** The short note at the right of a step row. */
export function chipText(s: TodoStep, current: number | null = null): string {
  const w = s.workMin === null ? null : Math.round(s.workMin);
  const est = s.estimateMin;
  switch (s.state) {
    case 'done': return s.finishedAt !== null ? `done ${clock(s.finishedAt)}` : 'done';
    case 'running':
      if (w === null) return est !== null ? `running (estimated ${fmtMin(est)})` : 'running';
      if (est === null) return `running ${fmtMin(w)}`;
      return w >= 1 && w < 60 && est < 60 ? `running ${w} min (estimated ${Math.round(est)})` : `running ${fmtMin(w)} (estimated ${fmtMin(est)})`;
    case 'waiting': return w === null ? 'on hold, needs you' : `on hold, needs you · ${fmtMin(w)} so far`;
    case 'paused': return w ? `paused · ${fmtMin(w)} so far` : 'up next';
    default: return [
      current !== null && s.n === current + 1 ? 'next' : '',
      s.waitsOnOwner ? 'waits on you' : '',
      s.startsInMin !== null ? `in ${aboutMin(s.startsInMin)}` : '',
      est !== null ? `takes ${fmtMin(est)}` : '',
    ].filter(Boolean).join(' · ');
  }
}

/** When: where the step falls, or when it ran. */
export function whenText(s: TodoStep, current: number | null = null): string {
  switch (s.state) {
    case 'done': return s.finishedAt !== null
      ? `Done at ${clock(s.finishedAt)}${s.tickedWith !== null ? ` (ticked together with step ${s.tickedWith})` : ''}`
      : 'Done (it was already ticked when CodeWorks first saw the list)';
    case 'running': return s.startedAt !== null ? `Running now, since ${clock(s.startedAt)}` : 'Running now';
    case 'waiting': return 'On hold: Claude is waiting for your answer (see the Conversation window)';
    case 'paused': return "Up next, when Claude works again (it isn't working right now)";
    default: return current !== null && s.n === current + 1 ? `Next, after step ${current}` : s.n === 1 ? 'First' : `After step ${s.n - 1}`;
  }
}

/** How: Claude's How line. */
export function howText(s: TodoStep, source: TodoSource | null = 'step checklist'): string {
  if (s.claude.how) return s.claude.how;
  return source === "Claude's to-do list" ? "Claude's own to-do list has no details; the step checklist file has them." : "Claude didn't say how (no How line for this step).";
}

/**
 * One helper as CodeWorks saw it: 'An Opus helper (general-purpose): "build the route", running 12 min'. One closed out
 * without its stopped signal says so: '…, ended by 14:20 at the latest (no stop signal seen)'.
 */
export function helperText(h: TodoHelper, now: number): string {
  const who = h.model ? `${/^[aeiou]/i.test(h.model) ? 'An' : 'A'} ${h.model} helper` : 'A helper';
  const time = h.stoppedAt !== null && h.noStopSignal ? `, ended by ${clock(h.stoppedAt)} at the latest (no stop signal seen)`
    : h.startedAt > 0 ? (h.stoppedAt !== null ? `, took ${fmtMin((h.stoppedAt - h.startedAt) / 60_000)}` : `, running ${fmtMin((now - h.startedAt) / 60_000)}`) : '';
  return `${who}${h.type ? ` (${h.type})` : ''}${h.description ? `: "${h.description}"` : ''}${time}`;
}

/** Who: the helpers CodeWorks saw during the step (from the hooks), then what Claude's own Who line planned. */
export function whoLines(s: TodoStep, now: number): string[] {
  const n = s.helpers.length;
  const lines = n ? [n === 1 ? 'Claude, with a helper:' : `Claude, with ${n} helpers:`, ...s.helpers.map((h) => helperText(h, now))]
    : s.state === 'done' ? [s.finishedAt === null ? "Not recorded (CodeWorks didn't see this step run)"
      // Ticked in the same save as step k: CodeWorks saw them run as one, so any helper shows under step k.
      : s.tickedWith !== null ? `See step ${s.tickedWith}: they were ticked together, so CodeWorks saw them run as one`
        : 'Claude itself (no helper ran during this step)']
      : s.state === 'later' ? ['Not started yet'] : ['Claude itself so far (no helper started during this step)'];
  if (s.claude.who) lines.push(`Claude's plan: ${s.claude.who}`);
  return lines;
}

/** ETA: how long it took, or is taking, or when it should start and how long it should take. */
export function etaText(s: TodoStep): string {
  const est = s.estimateMin;
  const odd = unreadEta(s);
  if (s.state === 'done') {
    if (s.finishedAt === null || s.workMin === null) return 'Not timed: it was ticked before CodeWorks saw it start';
    // No time of its own: the first step ticked in that save carries the work of all of them.
    if (s.tickedWith !== null) return `${est !== null ? `Estimated ${fmtMin(est)}; its` : 'Its'} work is counted in step ${s.tickedWith}'s time, since they were ticked together`;
    const vs = est !== null ? ` (estimated ${fmtMin(est)})` : odd ? ` (its ETA line, "${odd}", has no time in it)` : ' (no estimate was written)';
    return `Took ${fmtMin(s.workMin)} of work${vs}${s.startedAt !== null ? `, ${clock(s.startedAt)} to ${clock(s.finishedAt)}` : ''}`;
  }
  if (s.state === 'later') {
    const basis = s.startsInBasis ? ` (${s.startsInBasis})` : '';
    const start = s.startsInMin !== null ? `Starts in ${aboutMin(s.startsInMin)} of work${basis}` : `Start time unknown${basis}`;
    return start + (est !== null ? `, then takes about ${fmtMin(est)} (Claude's estimate${s.trackMin !== null ? `; at its track record: about ${fmtMin(s.trackMin)}` : ''})` : odd ? `; its ETA line, "${odd}", has no time in it` : '; no estimate for the step itself yet');
  }
  return (est !== null ? `Estimated ${fmtMin(est)} (Claude's estimate)` : odd ? `No time in Claude's ETA line ("${odd}")` : 'No estimate written')
    + (s.trackMin !== null ? ` · at Claude's track record: about ${fmtMin(s.trackMin)}` : '')
    + (s.workMin !== null ? ` · ${fmtMin(s.workMin)} of work so far${s.startedAt !== null ? ` since ${clock(s.startedAt)}` : ''}` : '')
    + (s.over ? ' · running past its estimate' : '');
}

/**
 * A meter's ETA line. open = steps or items still open: an estimate that rounds to 0 while some are open (the step left
 * is past its estimate, or what is left waits on the owner) is not "Done".
 */
export function etaLine(eta: Eta | null | undefined, open = 0): string {
  if (!eta || eta.minutes === null) return 'No estimate yet';
  if (Math.round(eta.minutes) < 1) return open > 0 ? 'Under 1 min of work left' : 'Done';
  return `About ${fmtMin(eta.minutes)} of work left`;
}

/** Capital first letter (the server's basis texts start lower case to read inside a sentence). */
export const capital = (t: string): string => (t ? t[0].toUpperCase() + t.slice(1) : '');

/* ---------------- Claude's track record ---------------- */

/** "1.6": a ratio as the window says it. */
const times = (r: number): string => r.toFixed(1);

/**
 * The line under the Current task meter: how Claude's last timed steps went against their estimates, and how often
 * CodeWorks had to remind it about its checklist in this session.
 */
export function trackLine(t: TrackView): string {
  const n = t.count;
  const head = !n || t.ratio === null
    ? 'No track record yet: it starts when Claude ticks a step that has an ETA line'
    : n === 1
      ? `Claude's last timed step took ${times(t.ratio)} times its estimate; it ${t.within ? 'finished within it' : 'ran over it'}`
      : `Claude's last ${n} timed steps took ${times(t.ratio)} times their estimates; ${t.within} of ${n} finished within their estimate`;
  const r = t.reminders.length;
  return r ? `${head} · CodeWorks reminded Claude about its checklist ${r === 1 ? 'once' : `${r} times`} in this session` : head;
}

/** The second figure beside Claude's own ETA, or '' when there is none ("At Claude's track record: about 16 min (its estimates × 1.6)"). */
export function trackEtaText(t: TrackView): string {
  return t.enough && t.etaMin !== null && t.ratio !== null ? `At Claude's track record: about ${fmtMin(t.etaMin)} (its estimates × ${times(t.ratio)})` : '';
}

/** How that second figure was worked out. */
export function trackEtaBasis(t: TrackView): string {
  return t.ratio === null ? '' : `Claude's estimates for the steps left × ${times(t.ratio)}, since its last ${t.count} timed steps took ${times(t.ratio)} times their estimates. Claude's own figure above stays as it is.`;
}

/** A day and time on this computer's clock ("Oct 15, 02:05 PM"). */
export const dayClock = (ts: number): string => new Date(ts).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** One timed step in the full list: its estimate, the work it took, and when and where. */
export function trackEntryText(e: TrackEntry): string {
  const ratio = e.estimateMin > 0 ? ` (${times(e.workMin / e.estimateMin)} times)` : '';
  const together = e.steps > 1 ? `, with ${e.steps - 1} more ${e.steps === 2 ? 'step' : 'steps'} ticked together` : '';
  return `Estimated ${fmtMin(e.estimateMin)}, took ${fmtMin(e.workMin)}${ratio}${together} · ${dayClock(e.at)}${e.project ? ` · ${e.project}` : ''}`;
}

/** One reminder in the full list: when, which kind and why. */
export function reminderText(r: Reminder): string {
  const kind = r.kind === 'mid-turn' ? 'During a turn' : 'At the end of a turn (sent back to update it)';
  return `${dayClock(r.at)} · ${kind}${r.reasons.length ? `: ${r.reasons.join('; ')}` : ''}`;
}
