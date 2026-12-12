import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import type { SessionView } from '../lib/state.js';
import { parseChecklist } from '../lib/checklist.js';
import { isTestFolder } from '../lib/testRuns.js';
import { fuelWaiting } from '../features/fuel-stop/needs.js';
import { riskWaiting } from '../features/risk-approvals/needs.js';
import { deskWaiting } from '../features/handoff-desk/needs.js';
import { packageWaiting } from '../features/package-check/needs.js';
import { askClaude, answerUnseen } from './askClaude.js';
import { listProjectDirs, scanRootsOf } from './projects.js';
import { boxOfView } from './remote/sessionBox.js';
import { waitingOnYou } from './waitingOnYou.js';

/**
 * Home's Needs you, widened (the feature "One list of everything waiting on you"): besides the sessions stopped on a
 * question (which the web app has already), everything only the owner can move forward, from every project:
 *
 *   - answer: an Ask AI answer he hasn't had in front of him yet (answered, not accepted, newer than its seen mark);
 *   - step:   an open step of a running session's checklist whose Who line names him (and not Claude);
 *   - plan:   an open PLAN.md (or docs/PLAN.md) item whose Who line names him, in any project;
 *   - error:  an Error inbox entry he marked fixed that came back;
 *   - task:   an open task in a project's Waiting On You window (services/waitingOnYou.ts), which a session added for him;
 *   - fuel:   a session the Hard fuel stop has paused (features/fuel-stop/needs.ts), until he raises the ceiling or the window resets;
 *   - risk:   a command Risk-tiered approvals or the New-package check holds for his typed approval
 *             (features/risk-approvals/needs.ts, features/package-check/needs.ts);
 *   - desk:   a Handoff Desk request waiting for his Send (features/handoff-desk/needs.ts).
 *
 * Each says when it started waiting and how that was worked out. This only reads: it never ticks, accepts or marks
 * anything (the seen mark is the Ask AI window's). Never listed: CodeWorks' own test
 * project (lib/testRuns.ts) and sessions on other boxes.
 */

export type WaitingKind =
  | 'answer'
  | 'step'
  | 'plan'
  | 'error'
  | 'task'
  | 'fuel'
  | 'risk'
  | 'desk';
/**
 * How `since` was worked out: the answer's time, the time the error came back, a file's time (see `firstSeenAt`), when
 * Claude added the task, or when the Hard fuel stop paused the session.
 */
export type WaitingBasis = 'answered' | 'came-back' | 'file' | 'added' | 'paused' | 'held';
export interface WaitingItem {
  key: string;
  kind: WaitingKind;
  /** What it is: the question, the step, the plan item or the error message. */
  text: string;
  /** Where: the project's name ('' for a session outside every project). */
  project: string;
  /** answer and step: the session it is in; task: the session that added it. */
  sessionId?: string;
  qid?: string;
  /** step and plan: the file it is in; plan and task: also its project's folder (to find a session there). */
  file?: string;
  projectPath?: string;
  /** step and plan: its place in that file's list (1 first). */
  n?: number;
  errorId?: number;
  /** task: its id in the project's Waiting On You list ('w3'). */
  taskId?: string;
  /** desk: the request's id on the Handoff Desk ('h3'). */
  deskId?: string;
  /** When it started waiting, at the latest. */
  since: number;
  basis: WaitingBasis;
  /** basis 'file': when CodeWorks first saw it; `since` is the file's last change before that. */
  firstSeenAt?: number;
}
/**
 * `items`: what still waits on the owner; `hidden`: what he cleared that still would (so the card can say how many and
 * bring them back); `sessionsCleared`: for a session stopped on a question (which the web app lists itself), the moment
 * of the stop he cleared, by session id.
 */
export interface WaitingList { now: number; items: WaitingItem[]; hidden: WaitingItem[]; sessionsCleared: Record<string, number> }

/** At most this many of each kind (the oldest first). */
export const MAX_PER_KIND = 50;
const MAX_LIST_BYTES = 256 * 1024;
const MAX_PLAN_BYTES = 4 * 1024 * 1024;
const KV_KEY = 'waiting:firstSeen';
const CLEARED_KV = 'waiting:cleared';
/** A session stopped on a question is cleared under `session:<id>`, the others under their own item key. */
export const SESSION_PREFIX = 'session:';
/** A cleared record not seen on the list for this long is forgotten (the item is long gone). */
export const CLEARED_KEEP = 30 * 24 * 60 * 60 * 1000;
/** A record still matching an item is marked seen again at most this often, so a poll doesn't write each time. */
const SEEN_EVERY = 24 * 60 * 60 * 1000;
export const MAX_CLEARED = 1000;
const MAX_KEY = 600;
/** How long an item's first-seen record outlives the item dropping out of the list (its session ended, a file unreadable for a moment). */
export const FIRST_SEEN_GRACE = 24 * 60 * 60 * 1000;
const MAX_TEXT = 300;

/** Inside `dir` (a real path): `dir` itself or below it. */
const insideDir = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

/**
 * A plain file's text and its last change; null when missing, a link, not a file, or too big. O_NOFOLLOW only refuses a link as the file's own name, so the folder it is in is checked by its real
 * path before it is opened (a project's `docs` may be a link into another project), and the opened file's real path
 * after (so a folder swapped for a link in between is caught too). A file with more than one name (a hard link) is refused too: no real
 * path tells where its other name is. `within`: the real path of the project folder the file must be in.
 */
export function readPlain(file: string, max: number, within?: string): { text: string; mtimeMs: number } | null {
  const allowed = (real: string) => within === undefined || insideDir(real, within);
  try { if (!allowed(fs.realpathSync(path.dirname(file)))) return null; } catch { return null; }
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > max || st.nlink !== 1) return null;
    if (!allowed(fs.realpathSync(`/proc/self/fd/${fd}`))) return null;
    return { text: fs.readFileSync(fd, 'utf8'), mtimeMs: st.mtimeMs };
  } catch { return null; } finally { fs.closeSync(fd); }
}

type ClearedRec = { upTo: number; seen: number };

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);

export class Waiting {
  /** The clock every list reads (tests set it). */
  clock: () => number = Date.now;
  constructor(private ctx: Ctx) {}

  list(now = this.clock()): WaitingList {
    // Per item: `since`, the file's last change when CodeWorks first saw the item there (it has waited at least since
    // then), and `at`, when that was. Kept in the kv store, so a restart doesn't make old items look new; `gone`, when
    // the item was first missing from the list (kept FIRST_SEEN_GRACE after that, so it comes back with its old time).
    type Rec = { since: number; at: number; gone?: number };
    const raw = this.ctx.kv.get<Record<string, Rec>>(KV_KEY, {});
    const before: Record<string, Rec> = raw && typeof raw === 'object' ? raw : {};
    const valid = (r: Rec | undefined): r is Rec => !!r && Number.isFinite(r.since) && Number.isFinite(r.at);
    const after: Record<string, Rec> = {};
    const fromFile = (key: string, mtimeMs: number) => {
      const old = Object.hasOwn(before, key) ? before[key] : undefined;
      const rec = valid(old) ? { since: old.since, at: old.at } : { since: Math.min(now, mtimeMs), at: now };
      after[key] = rec;
      return { since: rec.since, firstSeenAt: rec.at };
    };

    const sessions = this.ctx.sessions.list().filter((v) => this.sessionCounts(v));
    const answers: WaitingItem[] = [];
    const steps: WaitingItem[] = [];
    const ask = askClaude(this.ctx);
    for (const v of sessions) {
      const file = ask.fileOf(v);
      if (file) {
        for (const q of ask.read(file).questions) {
          if (!answerUnseen(q)) continue;
          answers.push({ key: `answer:${v.id}:${q.id}`, kind: 'answer', text: oneLine(q.text), project: v.project, sessionId: v.id, qid: q.id, since: q.answers[q.answers.length - 1].at, basis: 'answered' });
        }
      }
      const task = v.taskFile && path.isAbsolute(v.taskFile) ? readPlain(v.taskFile, MAX_LIST_BYTES) : null;
      if (task && v.taskFile) {
        const count = new Map<string, number>();
        parseChecklist(task.text).steps.forEach((s, i) => {
          if (s.done || !s.waitsOnOwner) return;
          const k = (count.get(s.text) ?? 0) + 1;
          count.set(s.text, k);
          const key = `step:${v.taskFile}:${s.text}#${k}`;
          steps.push({ key, kind: 'step', text: oneLine(s.text), project: v.project, sessionId: v.id, file: v.taskFile, n: i + 1, basis: 'file', ...fromFile(key, task.mtimeMs) });
        });
      }
    }

    const plans: WaitingItem[] = [];
    const tasks: WaitingItem[] = [];
    const won = waitingOnYou(this.ctx);
    for (const p of listProjectDirs(scanRootsOf(this.ctx.settings.get()))) {
      // Checked before anything in the folder is read.
      if (isTestFolder(p.path)) continue; // a hidden folder hides sessions, never the project's own to-do items
      let real: string;
      try { real = fs.realpathSync(p.path); } catch { continue; }
      // Its Waiting On You tasks: kept in CodeWorks' own folder, so nothing in the project is read for them.
      for (const t of won.openTasks(real, now)) {
        tasks.push({ key: `task:${real}:${t.id}`, kind: 'task', text: oneLine(t.title), project: p.name, projectPath: p.path, sessionId: t.addedBy.sessionId, taskId: t.id, since: t.addedAt, basis: 'added' });
      }
      for (const rel of ['PLAN.md', 'docs/PLAN.md']) {
        const file = path.join(p.path, rel);
        const plan = readPlain(file, MAX_PLAN_BYTES, real);
        if (!plan) continue;
        const count = new Map<string, number>();
        parseChecklist(plan.text).steps.forEach((s, i) => {
          if (s.done || !s.waitsOnOwner) return;
          const k = (count.get(s.text) ?? 0) + 1;
          count.set(s.text, k);
          const key = `plan:${file}:${s.text}#${k}`;
          plans.push({ key, kind: 'plan', text: oneLine(s.text), project: p.name, file, projectPath: p.path, n: i + 1, basis: 'file', ...fromFile(key, plan.mtimeMs) });
        });
        break; // the first of the two that exists, as the project list reads it
      }
    }

    const errors: WaitingItem[] = [];
    const rows = this.ctx.db.prepare("SELECT id, project, message, file, url, status_at, last_seen FROM errors WHERE came_back = 1 AND status = 'open' ORDER BY last_seen DESC LIMIT 200")
      .all() as Array<{ id: number; project: string; message: string; file: string | null; url: string | null; status_at: number | null; last_seen: number }>;
    for (const r of rows) {
      errors.push({ key: `error:${r.id}`, kind: 'error', text: oneLine(r.message), project: r.project, errorId: r.id, since: r.status_at ?? r.last_seen, basis: 'came-back' });
    }

    // What is no longer listed is kept for a day after it went, then forgotten, so the record never grows.
    for (const [k, r] of Object.entries(before)) {
      if (Object.hasOwn(after, k) || !valid(r)) continue;
      const gone = Number.isFinite(r.gone) ? r.gone! : now;
      if (now - gone < FIRST_SEEN_GRACE) after[k] = { since: r.since, at: r.at, gone };
    }
    const keys = Object.keys(after);
    const same = keys.length === Object.keys(before).length
      && keys.every((k) => before[k]?.since === after[k].since && before[k]?.at === after[k].at && before[k]?.gone === after[k].gone);
    if (!same) this.ctx.kv.set(KV_KEY, after);
    const oldest = (a: WaitingItem, b: WaitingItem) => a.since - b.since;
    const fuels = fuelWaiting(this.ctx, sessions);
    const risks = [...riskWaiting(this.ctx, sessions), ...packageWaiting(this.ctx, sessions)];
    const desks = deskWaiting(this.ctx);
    const all = [answers, steps, plans, errors, tasks, fuels, risks, desks].flatMap((l) => l.sort(oldest).slice(0, MAX_PER_KIND)).sort(oldest);

    // What the owner cleared stays out until it changes: an item is hidden while it hasn't happened again since the moment
    // he cleared (`upTo`: its `since` then), so a new answer, an error that came back or a task added again shows.
    const cleared = this.clearedRecords();
    const live = new Set(all.map((i) => i.key));
    for (const v of this.ctx.sessions.list()) if (v.status !== 'done') live.add(SESSION_PREFIX + v.id);
    const kept = this.keepCleared(cleared, live, now);
    const items: WaitingItem[] = [];
    const clearedItems: WaitingItem[] = [];
    for (const i of all) (Object.hasOwn(kept, i.key) && i.since <= kept[i.key].upTo ? clearedItems : items).push(i);
    const sessionsCleared: Record<string, number> = {};
    for (const [k, r] of Object.entries(kept)) if (k.startsWith(SESSION_PREFIX)) sessionsCleared[k.slice(SESSION_PREFIX.length)] = r.upTo;
    return { now, items, hidden: clearedItems, sessionsCleared };
  }

  /** The cleared records in the kv store, each checked. */
  private clearedRecords(): Record<string, ClearedRec> {
    const raw = this.ctx.kv.get<Record<string, ClearedRec>>(CLEARED_KV, {});
    const out: Record<string, ClearedRec> = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [k, r] of Object.entries(raw)) if (r && Number.isFinite(r.upTo) && Number.isFinite(r.seen)) out[k] = { upTo: r.upTo, seen: r.seen };
    return out;
  }

  /**
   * The records worth keeping: a record whose item or session is on the list is marked seen (once a day at most); one
   * not seen for CLEARED_KEEP is dropped. Saves when that changed anything, and returns the result.
   */
  private keepCleared(cleared: Record<string, ClearedRec>, live: Set<string>, now: number): Record<string, ClearedRec> {
    const out: Record<string, ClearedRec> = {};
    let changed = false;
    for (const [k, r] of Object.entries(cleared)) {
      if (live.has(k) && now - r.seen >= SEEN_EVERY) { out[k] = { upTo: r.upTo, seen: now }; changed = true; }
      else if (now - r.seen >= CLEARED_KEEP) changed = true;
      else out[k] = r;
    }
    if (changed) this.ctx.kv.set(CLEARED_KV, out);
    return out;
  }

  /**
   * Clear these (Home's Clear and Clear all): each stays off the list until it happens again after `upTo`, the moment
   * the browser showed it from (an item's `since`, a session's `since`). Returns how many were taken. This only hides:
   * it never ticks, accepts or marks anything the list points at.
   */
  clear(entries: unknown, now = this.clock()): number {
    if (!Array.isArray(entries)) return 0;
    const cleared = this.clearedRecords();
    let taken = 0;
    for (const e of entries.slice(0, MAX_CLEARED)) {
      if (!e || typeof e !== 'object') continue;
      const { key, upTo } = e as { key?: unknown; upTo?: unknown };
      if (typeof key !== 'string' || !key || key.length > MAX_KEY || typeof upTo !== 'number' || !Number.isFinite(upTo)) continue;
      const old = Object.hasOwn(cleared, key) ? cleared[key].upTo : -Infinity;
      cleared[key] = { upTo: Math.max(old, Math.min(upTo, now)), seen: now };
      taken++;
    }
    // Over the cap: the least recently seen go.
    const keys = Object.keys(cleared).sort((a, b) => cleared[b].seen - cleared[a].seen).slice(0, MAX_CLEARED);
    const next: Record<string, ClearedRec> = {};
    for (const k of keys) next[k] = cleared[k];
    if (taken) this.ctx.kv.set(CLEARED_KV, next);
    return taken;
  }

  /** Bring back everything cleared (Home's Bring back). Returns how many records there were. */
  restore(): number {
    const n = Object.keys(this.clearedRecords()).length;
    if (n) this.ctx.kv.set(CLEARED_KV, {});
    return n;
  }

  /** A session whose lists count: running, on this box, not a test, not hidden by the owner. */
  private sessionCounts(v: SessionView): boolean {
    return !(v.status === 'done' || v.test || v.hidden || boxOfView(v));
  }
}

const instances = new WeakMap<object, Waiting>();
export function waiting(ctx: Ctx): Waiting {
  let w = instances.get(ctx);
  if (!w) { w = new Waiting(ctx); instances.set(ctx, w); }
  return w;
}
