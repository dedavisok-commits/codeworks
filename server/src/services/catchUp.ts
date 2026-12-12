import type { Ctx } from '../ctx.js';
import type { SessionView } from '../lib/state.js';
import { EDIT_TOOLS, MAX_ITEMS, commitLines, commitsFrom, errorsFrom, filesFrom, type CatchAnswer, type CatchHelper, type CatchRow, type CatchUp } from '../lib/catchUp.js';
import { planPlace, todoTracker } from './todo.js';
import { askClaude } from './askClaude.js';

/**
 * The catch-up card (lib/catchUp.ts): what a session did between two moments, from what CodeWorks already stores: the
 * hook events (files, commits, errors), the To-do & plan window's step timings and helpers, and the Ask AI list's
 * answers. It only reads; Claude is never asked anything.
 */

/** Most events read for one card (a night of work is a few thousand); past this the newest ones are left out. */
export const MAX_ROWS = 20_000;

const EDITS = [...EDIT_TOOLS].map((t) => `'${t}'`).join(',');
// Only the fields the card needs come out of each payload (a command's whole output can be 64 KB): the file an edit tool
// changed, a Bash command, what a git command printed (for its commit line), and a failure's error text. The kind comes
// first so the other events (pre_tool_use, Read results and the rest) are never parsed. The session index
// (events_session: session_id, id) does the search, so a scan from a later id visits only the newer events; `+ts` keeps
// the planner off the ts index, which would walk every session's events in the window. The first read starts at the
// window (floorId: after the last of this server's own events before it), so a long-lived session's older history is never
// walked either.
const SQL = `
  SELECT id, ts, agent, kind, summary,
    coalesce(json_extract(payload, '$.tool_name'), '') AS tool,
    coalesce(json_extract(payload, '$.tool_input.file_path'), json_extract(payload, '$.tool_input.notebook_path'), '') AS file,
    CASE WHEN json_extract(payload, '$.tool_name') = 'Bash' THEN substr(coalesce(json_extract(payload, '$.tool_input.command'), ''), 1, 2000) ELSE '' END AS command,
    CASE WHEN kind = 'post_tool_use' AND json_extract(payload, '$.tool_name') = 'Bash' AND instr(coalesce(json_extract(payload, '$.tool_input.command'), ''), 'git') > 0
      THEN substr(coalesce(json_extract(payload, '$.tool_response.stdout'), ''), 1, 20000) ELSE '' END AS stdout,
    CASE WHEN kind = 'tool_failure' THEN substr(coalesce(json_extract(payload, '$.error'), ''), 1, 4000) ELSE '' END AS error,
    coalesce(json_extract(payload, '$.is_interrupt'), 0) AS interrupt
  FROM events
  WHERE session_id = ? AND id > ? AND id <= ? AND +ts > ? AND +ts <= ?
    AND kind IN ('tool_failure', 'stop_failure', 'cw_session_failed', 'post_tool_use') AND json_valid(payload)
    AND (kind <> 'post_tool_use' OR json_extract(payload, '$.tool_name') IN (${EDITS}, 'Bash'))
  ORDER BY id LIMIT ?`;
const LAST_ID = 'SELECT coalesce(max(id), 0) AS id FROM events WHERE session_id = ?';
// The events stored at or before a moment, newest time first, by the time index (a step down it, not a walk); floorId
// stops at the first of this server's own.
const AT_OR_BEFORE = 'SELECT id, host FROM events WHERE ts <= ? ORDER BY ts DESC LIMIT ?';
// The events in the order they were stored (a step along the ids), for floorId when this server has none of its own before
// the moment.
const BY_ID = 'SELECT id, ts FROM events ORDER BY id LIMIT ?';

/**
 * Events are stored in the order they come. This server's own (hooks, notes, launches, usage: host NULL) are stamped with
 * the server's clock as they are stored, so an event of its own with a later time has a bigger id. A box's events from its
 * log copy keep their line's own time, taken from the box's clock; a box that couldn't be reached for a while hands in
 * old times with new ids. As long as a box's clock isn't ahead of the server's, a box's event with a time after a moment
 * was stored after every event of this server's own up to that moment, so the read can start just after the last of those.
 * A box's event never sets the floor: one stored late with an old time would skip everything stored before it.
 * FLOOR_SLACK_MS, the read starting an hour before the moment, covers a box's clock running up to an hour ahead of the
 * server's (its event's time can then be up to an hour later than when it was stored) and the server's clock being set
 * back by up to an hour.
 */
export const FLOOR_SLACK_MS = 60 * 60_000;
/** Most events looked at for one floor (newest time first, then in id order); past this the start is less tight. */
export const FLOOR_LOOK = 10_000;

/**
 * The id a read of the events after `since` can start after, so a session's events from before the window are never
 * walked: the last of this server's own events stored at or before since - FLOOR_SLACK_MS. When there is none (a moment
 * older than every event kept, as for a device that last looked 30 days ago, or a new store), it is the id just before
 * the first event, in the order they were stored, with a time after since - FLOOR_SLACK_MS: every event before that one
 * is at or before it, so none in the window is skipped, a box's event stored late with an old time included, and Home's
 * stepped read never walks the empty ids below the oldest event kept (ids keep growing after old events go). When none
 * of the first FLOOR_LOOK events is after it, the last of those (the newest id when there are fewer): every event up to
 * it is at or before it.
 */
export function floorId(ctx: Ctx, since: number): number {
  for (const r of ctx.db.prepare(AT_OR_BEFORE).iterate(since - FLOOR_SLACK_MS, FLOOR_LOOK) as Iterable<{ id: number; host: string | null }>) {
    if (r.host === null) return Number(r.id);
  }
  let last = 0;
  for (const r of ctx.db.prepare(BY_ID).iterate(FLOOR_LOOK) as Iterable<{ id: number; ts: number }>) {
    if (Number(r.ts) > since - FLOOR_SLACK_MS) return Number(r.id) - 1;
    last = Number(r.id);
  }
  return last;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
type IdRow = CatchRow & { id: number };

/** Counts the events the card's query returned (a seam for the tests: Home's second look reads only the new ones). */
export const scanned = { rows: 0 };

/** The session's events with ids in (afterId, upToId] and times in (since, until], oldest id first, at most `limit`. */
function scan(ctx: Ctx, sessionId: string, afterId: number, upToId: number, since: number, until: number, limit: number): IdRow[] {
  const raw = ctx.db.prepare(SQL).all(sessionId, afterId, upToId, since, until, limit) as Array<Record<string, unknown>>;
  scanned.rows += raw.length;
  return raw.map((r) => ({
    id: Number(r.id), ts: Number(r.ts), agent: text(r.agent), kind: text(r.kind), summary: text(r.summary), tool: text(r.tool), file: text(r.file),
    // Only git's commit lines are kept of what a command printed: that is all the card reads, and Home keeps the rows.
    command: text(r.command), stdout: commitLines(text(r.stdout)), error: text(r.error), interrupt: Number(r.interrupt) === 1,
  }));
}

const bare = ({ id: _id, ...r }: IdRow): CatchRow => r;
const lastId = (ctx: Ctx, sessionId: string) => Number((ctx.db.prepare(LAST_ID).get(sessionId) as { id: number }).id);

/** The events of a session in the window, as rows. */
export function rowsOf(ctx: Ctx, sessionId: string, since: number, until: number): CatchRow[] {
  return scan(ctx, sessionId, floorId(ctx, since), lastId(ctx, sessionId), since, until, MAX_ROWS).map(bare);
}

/*
 * Home asks every minute for each session it shows, each from the moment this device last looked at it, which hardly
 * moves between asks. So the rows read for a session are kept with the last event id read, and the next ask reads only
 * the events stored since: the card's work is done once, not once a minute. A copy reaches back SLACK_MS before the
 * moment asked, so an ask a few ms earlier (the device's "ago" against the server's clock) still uses it; an ask from
 * farther back reads again from scratch. A copy no ask used for IDLE_MS goes.
 */
interface Kept { since: number; lastId: number; rows: IdRow[]; usedAt: number }
const kept = new WeakMap<Ctx['db'], Map<string, Kept>>();
export const SLACK_MS = 5 * 60_000;
export const IDLE_MS = 10 * 60_000;
/** Most sessions kept at once (Home asks for up to 50). */
export const MAX_KEPT = 100;

/** Most event ids one step of Home's read walks through (catchUpRead): the request lets other work in between steps. */
export const STEP_IDS = 5_000;

/**
 * Bring the kept copy of a session up to date for a window from `since`, reading at most `stepIds` ids' worth of its
 * events (all of them by default). True once it has read every event stored so far; false when there is more to read
 * (call it again: it carries on where it stopped).
 */
export function fillKept(ctx: Ctx, sessionId: string, since: number, now = Date.now(), stepIds = Number.MAX_SAFE_INTEGER): boolean {
  let all = kept.get(ctx.db);
  if (!all) { all = new Map(); kept.set(ctx.db, all); }
  for (const [id, k] of all) if (now - k.usedAt > IDLE_MS) all.delete(id);
  let k = all.get(sessionId);
  if (!k || since < k.since) k = { since: since - SLACK_MS, lastId: floorId(ctx, since - SLACK_MS), rows: [], usedAt: now };
  // Full: the oldest rows the window no longer reaches make room for newer ones (as a fresh read would give).
  if (k.rows.length >= MAX_ROWS && since > k.since) { k.rows = k.rows.filter((r) => r.ts > since); k.since = since; }
  const hi = lastId(ctx, sessionId);
  let done = true;
  if (hi > k.lastId && k.rows.length < MAX_ROWS) {
    // No upper time here: an event stored with a time a little ahead of this ask is kept for the next one.
    const room = MAX_ROWS - k.rows.length;
    const upTo = hi - k.lastId > stepIds ? k.lastId + stepIds : hi;
    const more = scan(ctx, sessionId, k.lastId, upTo, k.since, Number.MAX_SAFE_INTEGER, room);
    for (const r of more) k.rows.push(r);
    k.lastId = more.length === room ? more[more.length - 1].id : upTo;
    done = k.lastId >= hi || k.rows.length >= MAX_ROWS;
  }
  k.usedAt = now;
  all.delete(sessionId);
  all.set(sessionId, k);
  while (all.size > MAX_KEPT) all.delete(all.keys().next().value as string);
  return done;
}

/** The rows of a session in (since, until], from the kept copy plus whatever was stored after it. */
export function keptRowsOf(ctx: Ctx, sessionId: string, since: number, until: number, now = Date.now()): CatchRow[] {
  fillKept(ctx, sessionId, since, now);
  const k = kept.get(ctx.db)?.get(sessionId);
  return (k ? k.rows : []).filter((r) => r.ts > since && r.ts <= until).map(bare);
}

/** Forget every kept copy (tests). */
export function forgetKept(ctx: Ctx) { kept.delete(ctx.db); }

/** The helpers that ran in the window: started before its end and still running, or stopped, after its start. */
export function helpersIn(ctx: Ctx, sid: string, since: number, until: number): CatchHelper[] {
  return todoTracker(ctx).helperList(sid)
    .filter((h) => h.startedAt <= until && (h.stoppedAt === null || h.stoppedAt > since))
    .map((h) => ({ type: h.type, description: h.description.slice(0, 200), startedAt: h.startedAt, stoppedAt: h.stoppedAt }))
    .slice(-MAX_ITEMS);
}

/** The Ask AI answers recorded in the window (none for a session CodeWorks didn't start, or one on another box). */
export function answersIn(ctx: Ctx, v: SessionView, since: number, until: number): CatchAnswer[] {
  const a = askClaude(ctx);
  const file = a.fileOf(v);
  if (!file) return [];
  const out: CatchAnswer[] = [];
  for (const q of a.read(file).questions) {
    for (const ans of q.answers) if (ans.at > since && ans.at <= until) out.push({ id: q.id, question: ans.question.replace(/\s+/g, ' ').trim().slice(0, 200), at: ans.at });
  }
  return out.sort((x, y) => x.at - y.at).slice(-MAX_ITEMS);
}

/**
 * The whole card for a session between `since` (not included) and `until`. Never throws for one bad part: it is left
 * empty. `keep`: Home's asks, whose rows are kept for the next ask (keptRowsOf).
 */
export function catchUpOf(ctx: Ctx, v: SessionView, since: number, until: number, now = Date.now(), keep = false): CatchUp {
  const safe = <T>(f: () => T, none: T): T => { try { return f(); } catch { return none; } };
  const rows = safe(() => (keep ? keptRowsOf(ctx, v.id, since, until, now) : rowsOf(ctx, v.id, since, until)), [] as CatchRow[]);
  const skip = new Set(v.taskFile ? [v.taskFile] : []);
  const { files, count } = filesFrom(rows, v.cwd, skip);
  const projects = (ctx.snapshot.projects ?? []) as Array<{ path: string; plan?: { file: string } }>;
  return {
    since, until,
    steps: safe(() => todoTracker(ctx).ticked(v, planPlace(v, projects).projectRoot, since, until, now).slice(-MAX_ITEMS), []),
    files, fileCount: count,
    commits: commitsFrom(rows),
    helpers: safe(() => helpersIn(ctx, v.id, since, until), []),
    answers: safe(() => answersIn(ctx, v, since, until), []),
    errors: errorsFrom(rows, v.cwd),
  };
}

/** The limits of one Home request (catchUpRead); tests change them. */
export const homeLimits = {
  /** Most time one request spends reading; the sessions it didn't reach are answered on the next ask. */
  budgetMs: 400,
  /** Event ids read per step; other requests, hooks and terminals get their turn between steps. */
  stepIds: STEP_IDS,
};

/** Let the server's other work run (hooks, WebSocket pushes, terminals) before carrying on. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));
/** The sessions the last request had no time left for: the next one reads them first, so none waits for ever. */
const behind = new WeakMap<Ctx['db'], Set<string>>();

/**
 * Home's lines for several sessions, read a step at a time with a break between steps so the server never stalls, and
 * at most homeLimits.budgetMs of reading per request. What it read is kept (keptRowsOf), so a session it didn't reach
 * this time (listed in `later`) costs this request nothing and is read on the next ask, a minute later. One session that
 * fails is left out; the others still come.
 */
export async function catchUpRead(
  ctx: Ctx, asks: Array<{ v: SessionView; since: number }>, now: number, clock: () => number = Date.now,
): Promise<{ cards: Map<string, CatchUp>; later: string[] }> {
  const start = clock();
  const wasBehind = behind.get(ctx.db) ?? new Set<string>();
  asks = [...asks.filter((a) => wasBehind.has(a.v.id)), ...asks.filter((a) => !wasBehind.has(a.v.id))];
  const cards = new Map<string, CatchUp>();
  const later: string[] = [];
  const spent = () => clock() - start >= homeLimits.budgetMs;
  for (let i = 0; i < asks.length; i++) {
    const { v, since } = asks[i];
    if (i > 0 && spent()) { later.push(...asks.slice(i).map((a) => a.v.id)); break; }
    try {
      let done = fillKept(ctx, v.id, since, now, homeLimits.stepIds);
      while (!done && !spent()) { await breathe(); done = fillKept(ctx, v.id, since, now, homeLimits.stepIds); }
      if (done) cards.set(v.id, catchUpOf(ctx, v, since, now, now, true));
      else later.push(v.id);
    } catch { /* this session is left out; the others still come */ }
    if (i < asks.length - 1) await breathe();
  }
  behind.set(ctx.db, new Set(later));
  return { cards, later };
}
