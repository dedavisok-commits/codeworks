import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import type { KV } from '../lib/db.js';
import type { CwEvent } from '../lib/events.js';
import type { SessionView } from '../lib/state.js';
import { parseChecklist, type ChecklistDoc, type ChecklistStep, type StepClaude } from '../lib/checklist.js';
import { ActivityClock, projectKey, sessionKey, type ActivityJSON } from '../lib/activity.js';
import {
  modelName, observePlan, observeSteps, overEstimate, planEta, planPace, startsIn, stepKeys, stepTimes, taskEta, taskEtaHow,
  type Eta, type EtaStep, type ListRecord, type PlanRecord, type StepTiming,
} from '../lib/estimate.js';
import {
  MIN_TRACK, MAX_REMINDERS, SHOW_ENTRIES, SHOW_REMINDERS, atTrack, readEntries, readReminders, trackEta, trackOf, withEntry,
  type Reminder, type ReminderKind, type TrackEntry, type TrackView,
} from '../lib/trackRecord.js';
import { isTestFolder } from '../lib/testRuns.js';
import { folderSessionDir } from './sessions.js';
import { boxOfView } from './remote/sessionBox.js';
import { askedHelper, carriesOn, isHelperCall, isTurnEnd, launchedHelper, stillRunning, takeAsked, type AskedHelper } from '../lib/helperRules.js';

export type { StepClaude } from '../lib/checklist.js';
export type { Eta } from '../lib/estimate.js';
export type { Reminder, ReminderKind, TrackEntry, TrackView } from '../lib/trackRecord.js';

/**
 * The To-do & plan window: each step of the session's checklist with Claude's own When/How/
 * Who/ETA lines beside what CodeWorks saw itself (when the step started and finished, how much working time it took, which
 * helpers ran during it), and both meters with an estimate that says how it was worked out. Working time comes from the
 * hook events (lib/activity.ts): time waiting for the owner, and nights and days nobody worked, never count.
 */

export type StepState = 'done' | 'running' | 'waiting' | 'paused' | 'later';
/**
 * A helper (subagent) as the SubagentStart/SubagentStop hook events showed it, not as Claude described it. noStopSignal:
 * its own stopped signal never came, so it was closed out at the end of a turn that no longer listed it as running
 * (stoppedAt is that turn's end; lib/helperRules.ts has the rule).
 */
export interface TodoHelper { id: string; type: string; description: string; model: string; startedAt: number; stoppedAt: number | null; noStopSignal?: true }
export interface TodoStep {
  n: number; text: string; state: StepState; claude: StepClaude; estimateMin: number | null; waitsOnOwner: boolean;
  startedAt: number | null; finishedAt: number | null; workMin: number | null; tickedWith: number | null; over: boolean;
  startsInMin: number | null; startsInBasis: string; helpers: TodoHelper[];
  /** Claude's estimate at its track record (an open step with an estimate, once the record has enough steps), else null. */
  trackMin: number | null;
}
export interface TodoMeter { done: number; total: number; percent: number; eta: Eta; source: string }
export interface TodoPlanItem { n: number; text: string; section?: string; claude: StepClaude; estimateMin: number | null; waitsOnOwner: boolean }
export interface TodoView {
  now: number;
  source: 'step checklist' | "Claude's to-do list" | null;
  file: string | null;
  /** When the list last changed: the checklist file's mtime, or when Claude's own list last changed. */
  changedAt: number | null;
  /** Minutes of the session's working time since the list last changed. */
  quietMin: number | null;
  task: TodoMeter | null;
  steps: TodoStep[];
  plan: (TodoMeter & { file: string; sections: Array<{ name: string; done: number; total: number }>; open: TodoPlanItem[] }) | null;
  /** Claude's track record with its estimates (all sessions), and the reminders CodeWorks gave this session. */
  track: TrackView;
}
/** The /progress route's meters (services/progress.ts). */
export interface Meter {
  done: number; total: number; percent: number; etaMinutes: number | null; etaBasis: string; source: string;
  /** the checklist's steps (step checklist source only) */
  steps?: Array<{ text: string; done: boolean }>;
}
export interface Progress { task: Meter | null; plan: Meter | null }
/**
 * A session's current task in brief, for its status line (GET /api/todo/steps): the step being worked on (null once every
 * step is ticked) out of how many, that step's text, and the work left as the To-do & plan window's meter works it out,
 * with how ('' when there is no number).
 */
export interface StepBrief { n: number | null; total: number; done: number; text: string; etaMinutes: number | null; etaHow: string }

type Projects = () => Array<{ name: string; path: string; plan?: { file: string } }>;
type Step = Pick<ChecklistStep, 'text' | 'done' | 'claude' | 'estimateMin' | 'waitsOnOwner'>;
type Source = NonNullable<TodoView['source']>;
/** The current task's list as it is now, with its record of when each step was first seen and ticked. */
interface List {
  source: Source;
  file: string | null;
  /** Its record's kv key: todo:list:<file>, or todo:tasks:<session id> for Claude's own list. */
  key: string;
  /** When it last changed (the file's mtime, or when Claude's own list last changed). */
  at: number;
  steps: Step[];
  /** stepKeys of the steps */
  keys: string[];
  /** The step being worked on: the first open one (Claude's list: its in_progress task, else its first open one); -1 when all are done. */
  current: number;
  done: number; total: number; percent: number;
  rec: ListRecord;
}
/** A helper and the list and step that were running when it started. */
interface Helper extends TodoHelper { list: string | null; step: string | null; toolUseId?: string }
/** A main-thread Agent/Task call whose SubagentStart hasn't come yet (model already in its short name). */
type Asked = AskedHelper;

const MAX_LIST_BYTES = 256 * 1024;
/** PLAN.md is read whole, as the project scanner does; one past this gets no meter. */
const MAX_PLAN_BYTES = 4 * 1024 * 1024;
const MAX_STEPS = 60;
const MAX_HELPERS_PER_STEP = 10;
const MAX_PLAN_ITEMS = 30;
const MAX_HELPERS = 40;
/** Per-file and per-session state kept in memory (the server runs for weeks). */
const MAX_KEPT = 300;
const SAVE_EVERY_MS = 30_000;
const NO_LINES: StepClaude = { when: '', how: '', who: '', eta: '' };
const NO_TIME: StepTiming = { startedAt: null, finishedAt: null, workMin: null, tickedWith: null };

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : '');
const obj = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
const listId = (l: List) => `${l.key}@${l.rec.firstSeen}`;
const shown = (h: Helper): TodoHelper => ({ id: h.id, type: h.type, description: h.description, model: h.model, startedAt: h.startedAt, stoppedAt: h.stoppedAt, ...(h.noStopSignal ? { noStopSignal: true } : {}) });

/** Map.set that moves the key to the end and forgets the oldest keys past `max`. */
function remember<K, V>(m: Map<K, V>, k: K, v: V, max = MAX_KEPT) {
  m.delete(k);
  m.set(k, v);
  while (m.size > max) m.delete(m.keys().next().value as K);
}

const isListRecord = (x: unknown): x is ListRecord => !!x && typeof x === 'object' && typeof (x as ListRecord).firstSeen === 'number' && !!(x as ListRecord).steps && typeof (x as ListRecord).steps === 'object';
const isPlanRecord = (x: unknown): x is PlanRecord => !!x && typeof x === 'object' && !!(x as PlanRecord).open && typeof (x as PlanRecord).open === 'object' && Array.isArray((x as PlanRecord).done);

function stateOf(v: SessionView, done: boolean, current: boolean): StepState {
  if (done) return 'done';
  if (!current) return 'later';
  return v.status === 'working' ? 'running' : v.status === 'needs_input' ? 'waiting' : 'paused';
}

function loadClock(kv: KV): ActivityClock {
  try { return new ActivityClock(kv.get<ActivityJSON | null>('todo:clock', null)); } catch { return new ActivityClock(); }
}

/** A session's project folder and its PLAN.md, found as the /progress route always found them (a folder session has neither). */
export function planPlace(v: SessionView, projects: Array<{ path: string; plan?: { file: string } }>): { planFile: string | null; projectRoot?: string } {
  // A session on another box: `projects` are this server's, and its folder's path names a folder on the box, not one of them.
  if (boxOfView(v)) return { planFile: null };
  const cwd = v.cwd ?? '';
  const proj = folderSessionDir(v) ? undefined : projects.find((p) => cwd === p.path || cwd.startsWith(p.path + path.sep));
  return { planFile: proj?.plan ? path.join(proj.path, proj.plan.file) : null, projectRoot: proj?.path };
}

export class TodoTracker {
  readonly clock: ActivityClock;
  private dirty = false;
  private parsed = new Map<string, { mtime: number; size: number; doc: ChecklistDoc }>();
  private lists = new Map<string, ListRecord | null>();
  private plans = new Map<string, PlanRecord | null>();
  private helpers = new Map<string, Helper[]>();
  private asked = new Map<string, Asked[]>();
  /** The track record's timed steps (kv todo:track) and the checklist reminders (kv todo:reminders), read on first use. */
  private entries: TrackEntry[] | null = null;
  private reminded: Reminder[] | null = null;

  constructor(
    private kv: KV,
    private sessions: { get(id: string): SessionView | undefined } | null = null,
    private projects: Projects = () => [],
  ) {
    this.clock = loadClock(kv);
  }

  /** Every CodeWorks event: the working-time clock, the checklist as it is now, helpers starting and stopping, PLAN.md edits. */
  onEvent(e: CwEvent): void {
    try {
      if (this.clock.note(e)) this.dirty = true;
      if (!e.session_id) return;
      const p = obj(e.payload);
      const v = this.sessions?.get(e.session_id);
      // Observed on every event, so a tick is timed by when it was made (the file's mtime), not by when someone looked.
      const list = v ? this.list(v, planPlace(v, this.projects()).projectRoot, e.ts) : null;
      const agentCall = isHelperCall(e);
      if (agentCall && e.kind === 'pre_tool_use') this.helperAsked(e.session_id, p);
      else if (agentCall && (e.kind === 'post_tool_use' || e.kind === 'tool_failure')) this.helperLaunched(e.session_id, p);
      else if (e.kind === 'subagent_start') this.helperStarted(e, p, list);
      else if (e.kind === 'subagent_stop') this.helperStopped(e, p);
      else if (e.kind === 'stop' || e.kind === 'stop_failure') { this.asked.delete(e.session_id); if (isTurnEnd(e)) this.turnEnded(e, p); }
      else if (e.kind === 'session_end' || e.kind === 'cw_session_failed') this.sessionEnded(e);
      if (e.agent !== 'main' && (e.kind === 'pre_tool_use' || e.kind === 'post_tool_use')) this.helperAlive(e, p);
      if (e.kind === 'post_tool_use' && !boxOfView(v)) { // a box session's file_path is a file on the box
        const f = str(obj(p.tool_input).file_path, 4096);
        const plan = f && path.isAbsolute(f) ? path.resolve(f) : '';
        if (plan && this.planFiles().includes(plan)) this.plan(plan);
      }
    } catch { /* never into hook ingest */ }
  }

  /** Keep the working-time clock (kv todo:clock). */
  save(): void {
    this.clock.prune();
    this.kv.set('todo:clock', this.clock.toJSON());
    this.dirty = false;
  }

  /** save() when the clock changed since the last save (todoTracker runs this every 30 s). */
  flush(): void {
    if (this.dirty) this.save();
  }

  /** The To-do & plan window: every step with Claude's lines and CodeWorks' timings, and both meters. */
  view(v: SessionView, o: { planFile: string | null; projectRoot?: string; now?: number }): TodoView {
    const now = o.now ?? Date.now();
    const rec = trackOf(this.trackEntries());
    const ratio = rec.ratio !== null && rec.count >= MIN_TRACK ? rec.ratio : null;
    const track: TrackView = {
      ...rec, enough: ratio !== null, etaMin: null,
      steps: this.trackEntries().slice(-SHOW_ENTRIES).reverse(),
      reminders: this.reminders().filter((r) => r.sessionId === v.id).slice(-SHOW_REMINDERS).reverse(),
    };
    const out: TodoView = { now, source: null, file: null, changedAt: null, quietMin: null, task: null, steps: [], plan: null, track };
    const l = this.list(v, o.projectRoot, now);
    if (l) {
      const { t, eta } = this.timed(v, l, now);
      if (ratio !== null) track.etaMin = trackEta(eta, ratio);
      const id = listId(l);
      const helpers = this.helpersOf(v.id).filter((h) => h.list === id);
      out.source = l.source;
      out.file = l.file;
      out.changedAt = l.at;
      out.quietMin = Math.round(this.clock.workMs(sessionKey(v.id), l.at, now, now) / 60_000);
      out.task = { done: l.done, total: l.total, percent: l.percent, eta: taskEta(eta), source: l.source };
      out.steps = l.steps.slice(0, MAX_STEPS).map((s, i): TodoStep => {
        const state = stateOf(v, s.done, i === l.current);
        const time = state === 'later' ? NO_TIME : t[i] ?? NO_TIME;
        const starts = state === 'later' ? startsIn(eta, i + 1) : null;
        return {
          n: i + 1, text: s.text, state, claude: s.claude, estimateMin: s.estimateMin, waitsOnOwner: s.waitsOnOwner,
          startedAt: time.startedAt, finishedAt: time.finishedAt, workMin: time.workMin, tickedWith: time.tickedWith,
          over: s.estimateMin !== null && time.workMin !== null && overEstimate(time.workMin, s.estimateMin),
          startsInMin: starts ? starts.minutes : null, startsInBasis: starts ? starts.basis : '',
          helpers: helpers.filter((h) => h.step === l.keys[i]).slice(-MAX_HELPERS_PER_STEP).map(shown),
          trackMin: ratio !== null && state !== 'done' && s.estimateMin !== null && !s.waitsOnOwner ? atTrack(s.estimateMin, ratio) : null,
        };
      });
    }
    const pl = o.planFile && !boxOfView(v) ? this.planned(v, o.planFile, now) : null;
    if (pl && o.planFile) {
      const open = pl.doc.steps.map((s, i) => ({ s, n: i + 1 })).filter((x) => !x.s.done).slice(0, MAX_PLAN_ITEMS);
      out.plan = {
        done: pl.doc.done, total: pl.doc.total, percent: pl.doc.percent, eta: pl.eta, source: path.basename(o.planFile), file: o.planFile,
        sections: pl.doc.sections,
        open: open.map(({ s, n }) => ({ n, text: s.text, ...(s.section ? { section: s.section } : {}), claude: s.claude, estimateMin: s.estimateMin, waitsOnOwner: s.waitsOnOwner })),
      };
    }
    return out;
  }

  /** The two meters the /progress route answers with (services/progress.ts). */
  meters(v: SessionView, planFile: string | null, now = Date.now(), projectRoot?: string): Progress {
    let task: Meter | null = null;
    const l = this.list(v, projectRoot, now);
    if (l) {
      const eta = taskEta(this.timed(v, l, now).eta);
      task = {
        done: l.done, total: l.total, percent: l.percent, etaMinutes: eta.minutes, etaBasis: eta.basis, source: l.source,
        ...(l.file ? { steps: l.steps.slice(0, MAX_STEPS).map((s) => ({ text: s.text.slice(0, 300), done: s.done })) } : {}),
      };
    }
    const pl = planFile && !boxOfView(v) ? this.planned(v, planFile, now) : null;
    const plan: Meter | null = pl && planFile
      ? { done: pl.doc.done, total: pl.doc.total, percent: pl.doc.percent, etaMinutes: pl.eta.minutes, etaBasis: pl.eta.basis, source: path.basename(planFile) }
      : null;
    return { task, plan };
  }

  /** The current task in brief (StepBrief), or null when the session has no checklist or to-do list now. */
  brief(v: SessionView, projectRoot: string | undefined, now = Date.now()): StepBrief | null {
    const l = this.list(v, projectRoot, now);
    if (!l) return null;
    const { eta } = this.timed(v, l, now);
    const e = taskEta(eta);
    return {
      n: l.current >= 0 ? l.current + 1 : null, total: l.total, done: l.done, text: l.current >= 0 ? l.steps[l.current].text.slice(0, 160) : '',
      etaMinutes: e.minutes, etaHow: e.minutes === null ? '' : taskEtaHow(eta),
    };
  }

  /**
   * The catch-up card (services/catchUp.ts): the steps of the current list that are ticked now and were seen ticked
   * between `from` (not included) and `to`, by the same timings the To-do & plan window shows. Empty with no list.
   */
  ticked(v: SessionView, projectRoot: string | undefined, from: number, to: number, now = Date.now()): Array<{ n: number; text: string; at: number }> {
    const l = this.list(v, projectRoot, now);
    if (!l) return [];
    const { t } = this.timed(v, l, now);
    const out: Array<{ n: number; text: string; at: number }> = [];
    l.steps.slice(0, MAX_STEPS).forEach((s, i) => {
      const at = t[i]?.finishedAt ?? null;
      if (s.done && at !== null && at > from && at <= to) out.push({ n: i + 1, text: s.text.slice(0, 300), at });
    });
    return out;
  }

  /** The catch-up card: the session's helpers as the To-do & plan window knows them (the last 40), oldest first. */
  helperList(sid: string): TodoHelper[] {
    return this.helpersOf(sid).map(shown);
  }

  /**
   * What the bridge mod's reminders say beside the count (POST /api/mod/checklist): how many open steps have no ETA line
   * (steps that wait on the owner are left out: their time isn't Claude's to estimate), and the step being worked on with its
   * working time so far. Null unless the session's own checklist file counts (exists, written since the session started).
   * Never throws: the route answers with the count alone then.
   */
  facts(v: SessionView, now = Date.now()): { missing: number; running: { n: number; text: string; workMin: number; estimateMin: number | null; who: string } | null } | null {
    try {
      const file = v.taskFile;
      if (!file || boxOfView(v)) return null; // a box session's checklist is a file on the box
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > MAX_LIST_BYTES || st.mtimeMs < (v.startedAt ?? 0) - 5_000) return null;
      const doc = this.parse(file, st.mtimeMs, st.size);
      if (!doc) return null;
      if (doc.total === 0) return { missing: 0, running: null };
      const l = this.observed(v, now, { source: 'step checklist', file, key: `todo:list:${file}`, at: st.mtimeMs, steps: doc.steps, current: doc.steps.findIndex((s) => !s.done) });
      const missing = l.steps.filter((s) => !s.done && s.estimateMin === null && !s.waitsOnOwner).length;
      if (l.current < 0) return { missing, running: null };
      const { t } = this.timed(v, l, now);
      const s = l.steps[l.current];
      return { missing, running: { n: l.current + 1, text: s.text.slice(0, 120), workMin: t[l.current]?.workMin ?? 0, estimateMin: s.estimateMin, who: s.claude.who } };
    } catch { return null; }
  }

  /* ---------------- the current task's list ---------------- */

  /**
   * The current task: the step checklist file or Claude's own to-do list, whichever changed last (as the meters always
   * chose). Files: the session's own checklist and <project>/.codeworks/task.md (never for a folder session), the newer one,
   * skipping one over 256 KB or left by an earlier session in this folder. Observed now (kv todo:list:<file> /
   * todo:tasks:<session id>), so every look also records any tick made since the last one.
   */
  private list(v: SessionView, projectRoot: string | undefined, now: number): List | null {
    let file: string | null = null;
    let fileAt = 0;
    let size = 0;
    // A folder session has only its own checklist file: nothing is ever read from <its folder>/.codeworks.
    const folder = (v as { launch?: { kind?: string } }).launch?.kind === 'folder';
    const base = projectRoot ?? v.cwd;
    // A session on another box has no checklist file here (its files are on the box; its mod sends the list in step 9):
    // only Claude's own to-do list, which comes in its events, is shown.
    const files = boxOfView(v) ? [] : [v.taskFile, !folder && base && path.isAbsolute(base) ? path.join(base, '.codeworks', 'task.md') : undefined].filter((f): f is string => !!f);
    for (const f of files) {
      try {
        const st = fs.statSync(f);
        if (!st.isFile() || st.size > MAX_LIST_BYTES) continue;
        if (st.mtimeMs < (v.startedAt ?? 0) - 5_000) continue; // left by an earlier session in this folder
        if (st.mtimeMs > fileAt) { file = f; fileAt = st.mtimeMs; size = st.size; }
      } catch { /* missing */ }
    }
    const tasks = Array.isArray(v.tasks) ? v.tasks : [];
    if (tasks.length > 0 && (v.tasksAt ?? 0) >= fileAt) {
      const steps: Step[] = tasks.map((t) => ({ text: String(t.subject ?? '').slice(0, 300), done: t.status === 'completed', claude: NO_LINES, estimateMin: null, waitsOnOwner: false }));
      const working = tasks.findIndex((t) => t.status === 'in_progress');
      return this.observed(v, now, { source: "Claude's to-do list", file: null, key: `todo:tasks:${v.id}`, at: v.tasksAt ?? now, steps, current: working >= 0 ? working : steps.findIndex((s) => !s.done) });
    }
    if (!file) return null;
    const doc = this.parse(file, fileAt, size);
    if (!doc || doc.total === 0) return null;
    return this.observed(v, now, { source: 'step checklist', file, key: `todo:list:${file}`, at: fileAt, steps: doc.steps, current: doc.steps.findIndex((s) => !s.done) });
  }

  /**
   * Fold the list as it is now into its record (a new list, a new step, a tick or an untick), saving it when it changed;
   * a change also goes into the track record (trackTicks).
   */
  private observed(v: SessionView, now: number, l: Omit<List, 'keys' | 'rec' | 'done' | 'total' | 'percent'>): List {
    const keys = stepKeys(l.steps.map((s) => s.text));
    const { rec, changed } = observeSteps(this.record(this.lists, l.key, isListRecord), l.steps.map((s, i) => ({ key: keys[i], done: s.done })), l.at);
    remember(this.lists, l.key, rec);
    if (changed) this.kv.set(l.key, rec);
    const done = l.steps.filter((s) => s.done).length;
    const total = l.steps.length;
    const out = { ...l, keys, rec, done, total, percent: total ? Math.round((done / total) * 100) : 0 };
    if (changed) this.trackTicks(v, out, now);
    return out;
  }

  /* ---------------- the track record ---------------- */

  private trackEntries(): TrackEntry[] {
    if (!this.entries) { try { this.entries = readEntries(this.kv.get<unknown>('todo:track', null)); } catch { this.entries = []; } }
    return this.entries;
  }

  private reminders(): Reminder[] {
    if (!this.reminded) { try { this.reminded = readReminders(this.kv.get<unknown>('todo:reminders', null)); } catch { this.reminded = []; } }
    return this.reminded;
  }

  /**
   * Keep each timed step of the list with its estimate in the track record (kv todo:track), as it is ticked: the work time
   * CodeWorks measured beside Claude's ETA line. Steps ticked together count as one, with their estimates added up; a run
   * where any step has no estimate, or a step that waits on the owner (his time, not Claude's), is left out. A step unticked
   * again leaves the record. Only the tracker that hears the events (todoTracker) keeps it, and never for CodeWorks' own
   * test sessions.
   */
  private trackTicks(v: SessionView, l: List, now: number) {
    if (!this.sessions || isTestFolder(v.cwd, v.host)) return;
    const { t } = this.timed(v, l, now);
    const id = (i: number) => `${listId(l)}|${l.keys[i]}`;
    let entries = this.trackEntries();
    const before = entries;
    l.steps.forEach((s, i) => {
      const time = t[i];
      if (!s.done) { if (entries.some((e) => e.id === id(i))) entries = entries.filter((e) => e.id !== id(i)); return; }
      if (!time || time.finishedAt === null || time.workMin === null || time.tickedWith !== null) return;
      const run = l.steps.map((x, j) => ({ x, j })).filter(({ j }) => j === i || t[j]?.tickedWith === i + 1);
      if (run.some(({ x }) => x.estimateMin === null || x.estimateMin <= 0 || x.waitsOnOwner)) return;
      const e: TrackEntry = {
        id: id(i), at: time.finishedAt, text: s.text.slice(0, 300), estimateMin: run.reduce((sum, { x }) => sum + (x.estimateMin ?? 0), 0),
        workMin: time.workMin, steps: run.length, sessionId: v.id, project: v.project ?? '',
      };
      const had = entries.find((x) => x.id === e.id);
      if (!had || had.at !== e.at || had.workMin !== e.workMin || had.estimateMin !== e.estimateMin || had.steps !== e.steps || had.text !== e.text) entries = withEntry(entries, e);
    });
    if (entries === before) return;
    this.entries = entries;
    this.kv.set('todo:track', entries);
  }

  /** The bridge mod reminded Claude about its checklist (POST /api/mod/reminder): kept in kv todo:reminders. */
  noteReminder(sessionId: string, kind: ReminderKind, reasons: string[], at = Date.now()): void {
    const r: Reminder = { at, sessionId, project: this.sessions?.get(sessionId)?.project ?? '', kind, reasons: reasons.map((x) => x.slice(0, 300)).filter(Boolean).slice(0, 4) };
    this.reminded = [...this.reminders(), r].slice(-MAX_REMINDERS);
    this.kv.set('todo:reminders', this.reminded);
  }

  /** Each step's timing (stepTimes) and what the estimates need of it; only done steps and the current one have timings. */
  private timed(v: SessionView, l: List, now: number): { t: StepTiming[]; eta: EtaStep[] } {
    const work = (from: number, to: number) => this.clock.workMs(sessionKey(v.id), from, to, now);
    const t = stepTimes(l.steps.map((s, i) => ({ key: l.keys[i], done: s.done })), l.rec, work, now, l.current);
    const eta = l.steps.map((s, i): EtaStep => {
      const time = t[i] ?? NO_TIME;
      return {
        n: i + 1, done: s.done, current: i === l.current, estimateMin: s.estimateMin,
        workMin: s.done || i === l.current ? time.workMin : null, waitsOnOwner: s.waitsOnOwner,
        // A step ticked together with the one before it has no time of its own: it isn't part of the pace.
        timed: s.done && time.finishedAt !== null && time.tickedWith === null && time.workMin !== null,
      };
    });
    return { t, eta };
  }

  private parse(file: string, mtime: number, size: number): ChecklistDoc | null {
    const c = this.parsed.get(file);
    if (c && c.mtime === mtime && c.size === size) return c.doc;
    let doc: ChecklistDoc;
    try { doc = parseChecklist(fs.readFileSync(file, 'utf8')); } catch { return null; }
    remember(this.parsed, file, { mtime, size, doc });
    return doc;
  }

  /** A list's or plan's record: from memory, else as saved in kv (anything else saved there starts it afresh). */
  private record<T>(m: Map<string, T | null>, key: string, valid: (x: unknown) => x is T): T | null {
    if (!m.has(key)) { const saved = this.kv.get<unknown>(key, null); remember(m, key, valid(saved) ? saved : null); }
    return m.get(key) ?? null;
  }

  /* ---------------- the whole plan (PLAN.md) ---------------- */

  private planFiles(): string[] {
    return this.projects().flatMap((p) => (p.plan ? [path.join(p.path, p.plan.file)] : []));
  }

  /** PLAN.md as it is now, folded into its record of completions (kv todo:plan:<file>). */
  private plan(file: string): { doc: ChecklistDoc; rec: PlanRecord } | null {
    let st: fs.Stats;
    try { st = fs.statSync(file); } catch { return null; }
    if (!st.isFile() || st.size > MAX_PLAN_BYTES) return null;
    const doc = this.parse(file, st.mtimeMs, st.size);
    if (!doc || doc.total === 0) return null;
    const key = `todo:plan:${file}`;
    const keys = stepKeys(doc.steps.map((s) => s.text));
    const { rec, changed } = observePlan(this.record(this.plans, key, isPlanRecord), doc.steps.map((s, i) => ({ key: keys[i], done: s.done })), st.mtimeMs);
    remember(this.plans, key, rec);
    if (changed) this.kv.set(key, rec);
    return { doc, rec };
  }

  /** The plan with its estimate: the pace of recent completions in the working time of all the project's sessions. */
  private planned(v: SessionView, file: string, now: number): { doc: ChecklistDoc; rec: PlanRecord; eta: Eta } | null {
    const p = this.plan(file);
    if (!p) return null;
    const pace = planPace(p.rec, (from, to) => this.clock.workMs(projectKey(v.project ?? ''), from, to, now));
    return { ...p, eta: planEta(p.doc.steps, pace) };
  }

  /* ---------------- helpers (subagents), live from the hook events ---------------- */

  private helpersOf(sid: string): Helper[] {
    let hs = this.helpers.get(sid);
    if (!hs) {
      const saved = this.kv.get<Helper[] | null>(`todo:helpers:${sid}`, null);
      hs = Array.isArray(saved) ? saved : [];
      remember(this.helpers, sid, hs);
    }
    return hs;
  }

  private saveHelpers(sid: string, hs: Helper[]) {
    const keep = hs.slice(-MAX_HELPERS);
    remember(this.helpers, sid, keep);
    this.kv.set(`todo:helpers:${sid}`, keep);
  }

  /** The main thread calls Agent/Task: what Claude asked for, until its SubagentStart comes. */
  private helperAsked(sid: string, p: Record<string, unknown>) {
    const a = askedHelper(p);
    const q = this.asked.get(sid) ?? [];
    q.push({ ...a, model: modelName(a.model) });
    remember(this.asked, sid, q.slice(-20));
  }

  /** SubagentStart: the helper, from the first call of its type still waiting (else the first, else bare), on the step running now. */
  private helperStarted(e: CwEvent, p: Record<string, unknown>, list: List | null) {
    const id = str(p.agent_id, 100);
    if (!id) return;
    const type = str(p.agent_type, 80);
    const from = takeAsked(this.asked.get(e.session_id) ?? [], type);
    const hs = this.helpersOf(e.session_id);
    const i = hs.findIndex((h) => h.id === id);
    const prev = i >= 0 ? hs.splice(i, 1)[0] : undefined; // the same helper continued: it runs again from now
    const on = list && list.current >= 0 ? { list: listId(list), step: list.keys[list.current] } : { list: null, step: null };
    hs.push({
      id, type: type || from?.type || prev?.type || 'agent', description: from?.description || prev?.description || '', model: from?.model || prev?.model || '',
      startedAt: e.ts, stoppedAt: null, ...on, ...(from?.toolUseId ? { toolUseId: from.toolUseId } : prev?.toolUseId ? { toolUseId: prev.toolUseId } : {}),
    });
    this.saveHelpers(e.session_id, hs);
  }

  /** The main thread's Agent/Task call returned (at launch for a background helper): its description and the model it really runs on. */
  private helperLaunched(sid: string, p: Record<string, unknown>) {
    const { toolUseId, agentId, description, model } = launchedHelper(p);
    const q = this.asked.get(sid);
    const k = q && toolUseId ? q.findIndex((x) => x.toolUseId === toolUseId) : -1;
    if (q && k >= 0) q.splice(k, 1); // no SubagentStart took it: it never started
    const hs = this.helpersOf(sid);
    const h = hs.find((x) => !!agentId && x.id === agentId) ?? hs.find((x) => !!toolUseId && x.toolUseId === toolUseId);
    if (!h) return;
    h.description = description || h.description;
    h.model = modelName(model) || h.model;
    this.saveHelpers(sid, hs);
  }

  /** SubagentStop: when it finished (an internal helper CodeWorks never saw start is left out). */
  private helperStopped(e: CwEvent, p: Record<string, unknown>) {
    const id = str(p.agent_id, 100);
    const hs = this.helpersOf(e.session_id);
    const h = id ? hs.find((x) => x.id === id) : undefined;
    if (!h) return;
    h.stoppedAt = e.ts;
    delete h.noStopSignal; // its own signal came after all (later than the turn's end that closed it out)
    if (!h.description && Array.isArray(p.background_tasks)) {
      const task = (p.background_tasks as unknown[]).map(obj).find((x) => x.id === id);
      if (task) h.description = str(task.description);
    }
    this.saveHelpers(e.session_id, hs);
  }

  /**
   * A helper's own tool call after a turn's end closed it out: it is alive after all (a foreground helper started by a
   * background one, which the end-of-turn list never names), so it runs on from its start, unmarked (lib/state.ts brings
   * it back on the session's running list the same way).
   */
  private helperAlive(e: CwEvent, p: Record<string, unknown>) {
    const id = str(p.agent_id, 100);
    if (!id) return;
    const hs = this.helpersOf(e.session_id);
    const h = hs.find((x) => x.id === id);
    if (!h?.noStopSignal) return;
    h.stoppedAt = null;
    delete h.noStopSignal;
    this.saveHelpers(e.session_id, hs);
  }

  /**
   * A turn ended: a helper still shown as running that the end-of-turn list doesn't carry on (lib/helperRules.ts) lost its
   * own stopped signal. It is closed out at the turn's end and marked so. One the list carries on gets its task from the
   * list if none was seen.
   */
  private turnEnded(e: CwEvent, p: Record<string, unknown>) {
    const r = stillRunning(p);
    if (!r) return;
    const hs = this.helpersOf(e.session_id);
    let changed = false;
    for (const h of hs) {
      if (h.stoppedAt !== null) continue;
      if (carriesOn(h.id, r)) {
        const task = r.helpers.get(h.id);
        if (!h.description && task) { h.description = task; changed = true; }
      } else {
        h.stoppedAt = Math.max(e.ts, h.startedAt);
        h.noStopSignal = true;
        changed = true;
      }
    }
    if (changed) this.saveHelpers(e.session_id, hs);
  }

  /** The session ended (or its Claude exited unexpectedly): no helper of it is still running. */
  private sessionEnded(e: CwEvent) {
    this.asked.delete(e.session_id);
    const hs = this.helpersOf(e.session_id);
    const running = hs.filter((h) => h.stoppedAt === null);
    for (const h of running) h.stoppedAt = e.ts;
    if (running.length) this.saveHelpers(e.session_id, hs);
  }
}

const byCtx = new WeakMap<object, TodoTracker>();
const byKv = new WeakMap<object, TodoTracker>();

/** The tracker of this CodeWorks: it sees every event from the bus, and keeps its clock in kv `todo:clock` every 30 s. */
export function todoTracker(ctx: Ctx): TodoTracker {
  const had = byCtx.get(ctx);
  if (had) return had;
  const t = new TodoTracker(ctx.kv, ctx.sessions, () => (ctx.snapshot.projects ?? []) as Array<{ name: string; path: string; plan?: { file: string } }>);
  byCtx.set(ctx, t);
  byKv.set(ctx.kv, t);
  ctx.bus.on('event', (e: CwEvent) => t.onEvent(e));
  setInterval(() => { try { t.flush(); } catch { /* the database is closing */ } }, SAVE_EVERY_MS).unref();
  return t;
}

/** The tracker todoTracker made for this kv, else one of its own (it sees no events, so it counts no working time). */
export function trackerFor(kv: KV): TodoTracker {
  let t = byKv.get(kv);
  if (!t) { t = new TodoTracker(kv); byKv.set(kv, t); }
  return t;
}
