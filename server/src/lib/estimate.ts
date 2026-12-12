/**
 * Step timings and honest estimates for the To-do & plan window. Pure functions.
 *
 * Times come from what CodeWorks saw: when a step first appeared in the list and when it was ticked. Durations are
 * work time only (lib/activity.ts), passed in as `workMs`, so nights and waits for the owner never count. Every estimate
 * carries a `basis`: the plain words for how it was worked out, or why there is none yet.
 */

export interface Eta { minutes: number | null; basis: string }   // null = no estimate yet
export interface StepRecord { firstSeen: number; doneAt: number | null; before: boolean } // before: ticked when first seen
export interface ListRecord { firstSeen: number; steps: Record<string, StepRecord> }
export interface StepTiming { startedAt: number | null; finishedAt: number | null; workMin: number | null; tickedWith: number | null }
export interface EtaStep { n: number; done: boolean; current: boolean; estimateMin: number | null; workMin: number | null; waitsOnOwner: boolean; timed: boolean }
export interface PlanRecord { open: Record<string, number>; done: Array<{ key: string; at: number; since: number }> }
export type WorkMs = (from: number, to: number) => number;

const MAX_PLAN_DONE = 30;
const STEP_PACE_OF = 5;
const PLAN_PACE_OF = 8;

/** A record's own entry for `key` (never something inherited, such as a step named "constructor"). */
function own<T>(o: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(o, key) ? o[key] : undefined;
}
const pl = (n: number, one: string, many: string) => (n === 1 ? one : many);
const mins = (ms: number) => Math.round(ms / 60_000);

/** A key per step: its text, or `text#k` for its k-th occurrence, so repeated steps keep their own records. */
export function stepKeys(texts: string[]): string[] {
  const count = new Map<string, number>();
  const used = new Set<string>();
  return texts.map((t) => {
    let k = (count.get(t) ?? 0) + 1;
    let key = k === 1 ? t : `${t}#${k}`;
    while (used.has(key)) key = `${t}#${++k}`;
    count.set(t, k);
    used.add(key);
    return key;
  });
}

/**
 * Fold the list as it is now (at `at`, the file's change time) into its record: a step seen for the first time, a
 * tick (`doneAt`) or an untick. A list that shares no step with the record is a new list. So is one with nothing ticked
 * while the record had ticked steps (all of them now unticked or gone): the file was replaced for a new task that
 * happens to share a step with the old one ("Read the code"), whose old record must not start the new task's clock.
 */
export function observeSteps(rec: ListRecord | null, steps: Array<{ key: string; done: boolean }>, at: number): { rec: ListRecord; changed: boolean } {
  const fresh = (s: { done: boolean }): StepRecord => ({ firstSeen: at, doneAt: null, before: s.done });
  const known = rec ? Object.keys(rec.steps).length : 0;
  const replaced = (r: ListRecord) => !steps.some((s) => s.done) && Object.values(r.steps).some((x) => x.before || x.doneAt !== null);
  if (!rec || (!steps.some((s) => own(rec.steps, s.key)) && (steps.length > 0 || known > 0)) || replaced(rec)) {
    return { rec: { firstSeen: at, steps: Object.fromEntries(steps.map((s) => [s.key, fresh(s)])) }, changed: true };
  }
  let changed = false;
  let kept = 0;
  const out = steps.map((s): [string, StepRecord] => {
    const r = own(rec.steps, s.key);
    if (!r) { changed = true; return [s.key, fresh(s)]; }
    kept++;
    const wasDone = r.before || r.doneAt !== null;
    if (s.done === wasDone) return [s.key, r];
    changed = true;
    return [s.key, { firstSeen: r.firstSeen, doneAt: s.done ? at : null, before: false }];
  });
  if (kept < known) changed = true; // steps that left the list are dropped
  return changed ? { rec: { firstSeen: rec.firstSeen, steps: Object.fromEntries(out) }, changed } : { rec, changed };
}

/**
 * When each step started and finished, and its work time. Set for done steps and the first open step (the current
 * one); later steps get nulls. A step starts when the step before it was ticked (the list's first step: when the list
 * appeared), or when it was added if that was later. Steps ticked at the same moment as an earlier one start and finish
 * at that tick, so the earlier one carries their work and they get `tickedWith` (its number). A step that was already
 * ticked when CodeWorks first saw it isn't timed. Ticks out of order use the last tick before the step's own.
 * `current`: the open step being worked on (default the first open one; Claude's own to-do list may run a later one).
 */
export function stepTimes(steps: Array<{ key: string; done: boolean }>, rec: ListRecord, workMs: WorkMs, now: number, current = steps.findIndex((s) => !s.done)): StepTiming[] {
  const none: StepTiming = { startedAt: null, finishedAt: null, workMin: null, tickedWith: null };
  const recs = steps.map((s) => own(rec.steps, s.key));
  const timedAt = (j: number) => { const r = recs[j]; return steps[j].done && r && !r.before ? r.doneAt : null; };
  // When each done step was seen done: its tick, or (already ticked when it appeared) when it appeared.
  const seenDone = steps.map((s, j) => { const r = recs[j]; return s.done && r ? (r.before ? r.firstSeen : r.doneAt) : null; });
  return steps.map((s, i): StepTiming => {
    const r = recs[i];
    if (!r) return { ...none };
    if (s.done) {
      const end = timedAt(i);
      if (end === null) return { ...none };
      let base = rec.firstSeen;
      seenDone.forEach((c, j) => { if (j !== i && c !== null && (c < end || (c === end && j < i))) base = Math.max(base, c); });
      const start = Math.min(end, Math.max(base, r.firstSeen));
      const first = steps.findIndex((_, j) => j < i && timedAt(j) === end);
      return { startedAt: start, finishedAt: end, workMin: mins(workMs(start, end)), tickedWith: first >= 0 ? first + 1 : null };
    }
    if (i !== current) return { ...none };
    let base = rec.firstSeen;
    for (const c of seenDone) if (c !== null) base = Math.max(base, c);
    const start = Math.max(base, r.firstSeen);
    return { startedAt: start, finishedAt: null, workMin: mins(workMs(start, Math.max(start, now))), tickedWith: null };
  });
}

/**
 * The recent pace: work time per step over the last (up to) 5 timed steps. Steps ticked together with a timed one
 * (done, not timed, with a work time of 0) count with it, since its work time covers them all.
 */
export function stepPace(steps: EtaStep[]): { min: number; count: number } | null {
  const groups: Array<{ work: number; count: number }> = [];
  for (const s of steps) {
    if (!s.done || s.workMin === null) continue;
    if (s.timed) groups.push({ work: s.workMin, count: 1 });
    else if (groups.length) groups[groups.length - 1].count++;
  }
  let work = 0;
  let count = 0;
  for (let g = groups.length - 1; g >= 0; g--) {
    if (count > 0 && count + groups[g].count > STEP_PACE_OF) break;
    work += groups[g].work;
    count += groups[g].count;
  }
  return count ? { min: Math.max(1, Math.round(work / count)), count } : null;
}

/** What is left of one open step: Claude's estimate, else the pace; the current step's work so far comes off it. */
function remaining(s: EtaStep, pace: { min: number } | null): { min: number; byEstimate: boolean } | null {
  const work = s.current ? s.workMin ?? 0 : 0;
  if (s.estimateMin !== null) return { min: Math.max(0, s.estimateMin - work), byEstimate: true };
  if (pace) return { min: Math.max(0, pace.min - work), byEstimate: false };
  return null;
}

interface Words {
  all(total: number): string;
  waits(w: number): string;
  noEta(u: number, k: number): string;
  byEstimate(k: number): string;
  byPace(k: number, p: number, c: number): string;
  mixed(a: number, k: number, b: number, p: number, c: number): string;
}
const STEP_WORDS: Words = {
  all: (total) => `all ${total} steps ticked`,
  waits: (w) => (w === 1 ? `the ${w} open step waits on you` : `the ${w} open steps wait on you`),
  noEta: (u, k) => (u === k
    ? (k === 1 ? 'the step left has no ETA line, and no step has been timed yet' : `the ${k} steps left have no ETA line, and no step has been timed yet`)
    : `${u} of the ${k} steps left ${pl(u, 'has', 'have')} no ETA line, and no step has been timed yet`),
  byEstimate: (k) => (k === 1 ? "by Claude's estimate for the step left" : `by Claude's estimates for the ${k} steps left`),
  byPace: (k, p, c) => `${k} ${pl(k, 'step', 'steps')} left × about ${fmtMinutes(p)} each, the pace of the last ${c} ${pl(c, 'step', 'steps')}`,
  mixed: (a, k, b, p, c) => `Claude's estimates for ${a} of the ${k} steps left; the other ${b} at the pace of the last ${c} ${pl(c, 'step', 'steps')} (about ${fmtMinutes(p)} each)`,
};
const PLAN_PACE = (c: number) => `the pace of the last ${c} ${pl(c, 'item', 'items')} finished (work time of all sessions on this project)`;
const PLAN_WORDS: Words = {
  all: (total) => `all ${total} items ticked`,
  waits: (w) => (w === 1 ? `the ${w} open item waits on you` : `the ${w} open items wait on you`),
  noEta: (u, k) => (u === k
    ? (k === 1 ? 'the open item has no ETA line, and no item has been timed yet' : `the ${k} open items have no ETA line, and no item has been timed yet`)
    : `${u} of the ${k} open items ${pl(u, 'has', 'have')} no ETA line, and no item has been timed yet`),
  byEstimate: (k) => (k === 1 ? "by Claude's estimate for the open item" : `by Claude's estimates for the ${k} open items`),
  byPace: (k, p, c) => `${k} open ${pl(k, 'item', 'items')} × about ${fmtMinutes(p)} each, ${PLAN_PACE(c)}`,
  mixed: (a, k, b, p, c) => `Claude's estimates for ${a} of the ${k} open items; the other ${b} at ${PLAN_PACE(c)} (about ${fmtMinutes(p)} each)`,
};

/**
 * Work left: the open steps that don't wait on the owner, each by Claude's estimate or else the recent pace. No estimate
 * (null) while any of them has neither. Steps that wait on the owner aren't counted, and the basis says so.
 */
function etaOf(steps: EtaStep[], pace: { min: number; count: number } | null, words: Words): Eta {
  const total = steps.length;
  if (!total) return { minutes: null, basis: '' };
  const open = steps.filter((s) => !s.done);
  if (!open.length) return { minutes: 0, basis: words.all(total) };
  const ours = open.filter((s) => !s.waitsOnOwner);
  const k = ours.length;
  const w = open.length - k;
  if (!k) return { minutes: null, basis: words.waits(w) };
  let sum = 0, a = 0, b = 0, u = 0;
  for (const s of ours) {
    const r = remaining(s, pace);
    if (!r) u++;
    else { sum += r.min; if (r.byEstimate) a++; else b++; }
  }
  let suffix = '';
  const cur = ours.find((s) => s.current);
  if (cur && cur.estimateMin !== null && cur.workMin !== null && overEstimate(cur.workMin, cur.estimateMin)) {
    suffix += `; step ${cur.n} is past its estimate (${fmtMinutes(cur.workMin)} of work, estimated ${fmtMinutes(cur.estimateMin)}), so this may run longer`;
  }
  if (w) suffix += `; ${w} more ${pl(w, 'waits', 'wait')} on you (not counted)`;
  if (u) return { minutes: null, basis: words.noEta(u, k) + suffix };
  const c = pace?.count ?? 0;
  const p = pace?.min ?? 0;
  const basis = !b ? words.byEstimate(k) : !a ? words.byPace(k, p, c) : words.mixed(a, k, b, p, c);
  // Steps are left, so never 0 (that reads as done), even when the current step has used up its estimate.
  return { minutes: Math.max(1, Math.round(sum)), basis: basis + suffix };
}

/** The current task's work left (stepPace for steps without an ETA line). */
export function taskEta(steps: EtaStep[]): Eta {
  return etaOf(steps, stepPace(steps), STEP_WORDS);
}

/**
 * How taskEta's number was worked out, in a few words for the status line ('Step 3 of 7 · about 25 min left (by Claude's
 * estimates)'): "by Claude's estimates", "at the recent pace", both, or '' when taskEta has no number (or nothing is left).
 */
export function taskEtaHow(steps: EtaStep[]): string {
  const pace = stepPace(steps);
  let a = 0, b = 0;
  for (const s of steps) {
    if (s.done || s.waitsOnOwner) continue;
    const r = remaining(s, pace);
    if (!r) return '';
    if (r.byEstimate) a++; else b++;
  }
  return !a && !b ? '' : !b ? "by Claude's estimates" : !a ? 'at the recent pace' : "by Claude's estimates and the recent pace";
}

/**
 * Work until step `n` can start: what is left of the open steps before it, and of the step running now wherever it is
 * listed (Claude's own to-do list may run a later one first). Unknown when one of them waits on the owner or can't be estimated.
 */
export function startsIn(steps: EtaStep[], n: number): { minutes: number | null; basis: string } {
  const at = steps.findIndex((s) => s.n === n);
  if (at < 0 || steps[at].done) return { minutes: null, basis: '' };
  const pace = stepPace(steps);
  let sum = 0, a = 0, b = 0;
  for (const s of steps.filter((x, i) => i < at || (x.current && i > at))) {
    if (s.done) continue;
    if (s.waitsOnOwner) return { minutes: null, basis: `step ${s.n} waits on you` };
    const r = remaining(s, pace);
    if (!r) return { minutes: null, basis: `step ${s.n} has no ETA line` };
    sum += r.min;
    if (r.byEstimate) a++; else b++;
  }
  if (!a && !b) return { minutes: 0, basis: '' };
  return { minutes: Math.round(sum), basis: !b ? "by Claude's estimates" : !a ? 'at the recent pace' : "by Claude's estimates and the recent pace" };
}

/**
 * Fold PLAN.md's items as they are now into its record: when each open item was first seen open, and a completion
 * for each item seen open and then ticked. Items that appear already ticked are ignored: they say nothing about how
 * long work takes. (Counting them, with nights in between, froze the old Whole plan ETA at about 12 h.)
 */
export function observePlan(rec: PlanRecord | null, items: Array<{ key: string; done: boolean }>, at: number): { rec: PlanRecord; changed: boolean } {
  if (!rec) return { rec: { open: Object.fromEntries(items.filter((i) => !i.done).map((i) => [i.key, at])), done: [] }, changed: true };
  let changed = false;
  let kept = 0;
  const open: Array<[string, number]> = [];
  const done = [...rec.done];
  for (const i of items) {
    const since = own(rec.open, i.key);
    if (since !== undefined) kept++;
    if (!i.done) {
      if (since === undefined) changed = true;
      open.push([i.key, since ?? at]);
    } else if (since !== undefined) {
      done.push({ key: i.key, at, since });
      changed = true;
    }
  }
  if (kept < Object.keys(rec.open).length) changed = true; // open items that left the plan
  return changed ? { rec: { open: Object.fromEntries(open), done: done.slice(-MAX_PLAN_DONE) }, changed } : { rec, changed };
}

/**
 * The plan's recent pace: work time (all sessions on the project) per item over the last (up to) 8 completions, from
 * the completion before them (else from when the first of them was seen open). Null when that is under half a minute.
 */
export function planPace(rec: PlanRecord, workMs: WorkMs): { min: number; count: number } | null {
  const all = [...rec.done].sort((x, y) => x.at - y.at);
  const recent = all.slice(-PLAN_PACE_OF);
  if (!recent.length) return null;
  const before = all[all.length - recent.length - 1];
  const start = before?.at ?? Math.min(...recent.map((d) => d.since));
  const per = workMs(start, recent[recent.length - 1].at) / 60_000 / recent.length;
  return per < 0.5 ? null : { min: Math.max(1, Math.round(per)), count: recent.length };
}

/** The whole plan's work left: each open item by Claude's ETA line, else the plan's pace. */
export function planEta(items: Array<{ done: boolean; estimateMin: number | null; waitsOnOwner: boolean }>, pace: { min: number; count: number } | null): Eta {
  return etaOf(items.map((i, x) => ({ n: x + 1, done: i.done, current: false, estimateMin: i.estimateMin, workMin: null, waitsOnOwner: i.waitsOnOwner, timed: false })), pace, PLAN_WORDS);
}

/** A step is past its estimate once its work time is more than 5 min (or half the estimate, if more) over it. */
export const overEstimate = (work: number, est: number) => work > est + Math.max(5, est / 2);

/** "25 min" | "1 h" | "1 h 5 min" */
export function fmtMinutes(m: number): string {
  const t = Math.max(0, Math.round(m));
  if (t < 60) return `${t} min`;
  const h = Math.floor(t / 60);
  return t % 60 ? `${h} h ${t % 60} min` : `${h} h`;
}

/** The model family in a model id or alias ("claude-opus-5-5" → "Opus"), '' when none is named. */
export function modelName(id?: string): string {
  const m = /opus|sonnet|haiku|fable/i.exec(id ?? '');
  return m ? m[0][0].toUpperCase() + m[0].slice(1).toLowerCase() : '';
}
