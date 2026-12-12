import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { listProjectDirs, scanRootsOf } from '../services/projects.js';
import { folderSessionDir } from '../services/sessions.js';
import { boxOfView, notOnBoxesMessage } from '../services/remote/sessionBox.js';
import { askClaude } from '../services/askClaude.js';
import { handoffFresh, stopHandoffFresh } from '../services/handoffFresh.js';
import { MAX_WAITING as MAX_JOBS_WAITING, RESET_GRACE_MS, upNext, type UpNext, type UpNextJob, type UpNextWait } from '../services/upNext.js';
import type { SessionView } from '../lib/state.js';
import { personRefusal } from '../lib/personCheck.js';

/**
 * Handoff files sessions wrote for the next session (the Conversation window's Handoff button), for Home ›
 * From handoff. They sit next to a session's step checklist: a project's .codeworks folder, or a folder session's own folder.
 */
export interface HandoffInfo {
  path: string; folder: string; project?: string; at: number; title: string;
  /** The session CodeWorks asked to write this very file (Handoff in one flow): New session takes its settings. */
  from?: string;
}
export const HANDOFF_NAME = /^handoff-[\w.-]*\.md$/i;
const MAX_LISTED = 50;
const HEAD_BYTES = 4096;

/** The first heading of a handoff (else its first line), for the list. */
export function handoffTitle(text: string): string {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const h = lines.find((l) => /^#{1,3}\s/.test(l));
  return (h ? h.replace(/^#{1,3}\s+/, '') : lines[0] ?? '').slice(0, 140);
}

/** Handoff files directly in `dir` (never through a link, and never one with a second name: a hard link), with where a new session should start for each. */
export function readHandoffs(dir: string, folder: string, project?: string): HandoffInfo[] {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out: HandoffInfo[] = [];
  for (const n of names) {
    if (!HANDOFF_NAME.test(n)) continue;
    const p = path.join(dir, n);
    try {
      const st = fs.lstatSync(p);
      if (!st.isFile() || st.nlink !== 1) continue;
      const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const buf = Buffer.alloc(HEAD_BYTES);
      let len = 0;
      try { len = fs.readSync(fd, buf, 0, HEAD_BYTES, 0); } finally { fs.closeSync(fd); }
      out.push({ path: p, folder, ...(project ? { project } : {}), at: st.mtimeMs, title: handoffTitle(buf.subarray(0, len).toString('utf8')) });
    } catch { /* gone or unreadable */ }
  }
  return out;
}

/* ---------------- Handoff in one flow ---------------- */

/** How long CodeWorks watches for a handoff file it asked for. */
export const HANDOFF_WATCH_MS = 24 * 3600_000;
/** How often it looks. */
export const HANDOFF_CHECK_MS = 3000;
/** A file older than the request by more than this isn't the one asked for (clocks of the PC and the box differ a little). */
const HANDOFF_SKEW_MS = 2 * 60_000;
/** Show reads at most this much of a handoff. */
export const HANDOFF_SHOW_BYTES = 256 * 1024;

/**
 * Where the handoff a session is asked to write goes: the folder of its step checklist (the Handoff prompt says so), with
 * the name the button gave it. Null for a name that isn't a handoff file's, or a session with no checklist.
 */
export function handoffPathFor(v: Pick<SessionView, 'taskFile'> | undefined, file: unknown): string | null {
  if (typeof file !== 'string' || file.includes('/') || !HANDOFF_NAME.test(file) || !v?.taskFile || !path.isAbsolute(v.taskFile)) return null;
  return path.join(path.dirname(v.taskFile), file);
}

/** When the handoff asked for at `askedAt` was written: a plain, non-empty file (not a link) changed since then; else null. */
export function handoffWrittenAt(file: string, askedAt: number): number | null {
  try {
    const st = fs.lstatSync(file);
    return st.isFile() && st.size > 0 && st.mtimeMs >= askedAt - HANDOFF_SKEW_MS ? st.mtimeMs : null;
  } catch { return null; }
}

/** One look at every handoff still awaited: each one written since is marked (the Conversation window then offers the new session). */
export function checkHandoffs(ctx: Ctx, now = Date.now()): number {
  let marked = 0;
  for (const v of ctx.sessions.list()) {
    const h = v.handoff;
    if (!h || h.writtenAt || h.next || boxOfView(v) || now - h.askedAt > HANDOFF_WATCH_MS) continue;
    const at = handoffWrittenAt(h.file, h.askedAt);
    if (at !== null) { ctx.sessions.setHandoff(v.id, { ...h, writtenAt: Math.min(at, now) }); marked++; }
  }
  return marked;
}

/**
 * The first `max` bytes of a plain file, opened without following a link; null for anything else, a file with a second
 * name (a hard link).
 */
export function readHead(file: string, max: number): Buffer | null {
  return readHeadInfo(file, max).buf;
}

/** Why a handoff file was not read: 'link', 'hard-link', 'not-file', 'gone', 'other'. */
export type Unreadable = 'link' | 'hard-link' | 'not-file' | 'gone' | 'other';

/**
 * readHead, with what the descriptor says (size and time of the very file read, so a write between a stat and the read is not
 * missed) and, when nothing was read, which case it was. Same safety: no link followed, no hard link.
 */
export function readHeadInfo(file: string, max: number): { buf: Buffer; size: number; mtimeMs: number; why?: undefined } | { buf: null; why: Unreadable } {
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { buf: null, why: code === 'ELOOP' ? 'link' : code === 'ENOENT' ? 'gone' : 'other' };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { buf: null, why: 'not-file' };
    if (st.nlink !== 1) return { buf: null, why: 'hard-link' };
    const buf = Buffer.alloc(max);
    let len = 0;
    for (let n = 1; n > 0 && len < max; len += n) n = fs.readSync(fd, buf, len, max - len, len);
    return { buf: buf.subarray(0, len), size: st.size, mtimeMs: st.mtimeMs };
  } catch { return { buf: null, why: 'other' }; } finally { fs.closeSync(fd); }
}

const fail = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/** What a moved job waits for, worked out again for the new list (Up next's add() checks it as if the owner had picked it). */
function waitAgain(w: UpNextWait | undefined, now: number): Array<{ kind: 'time'; at: number } | { kind: 'reset' } | undefined> {
  if (!w || w.kind === 'time') return [w && w.at > now ? w : undefined];
  // The 5-hour reset it waited for, gone by (with the minute Up next allows after it): nothing left to wait for.
  const after = w.at + RESET_GRACE_MS;
  if (after <= now) return [undefined];
  // Reset already, the minute after it still to run: that minute, as a set time (the next reset is hours away).
  if (w.at <= now) return [{ kind: 'time', at: after }];
  // Else the next reset CodeWorks knows of; when it knows none just now, the same moment as a set time.
  return [{ kind: 'reset' }, { kind: 'time', at: after }];
}

/**
 * Handoff in one flow, for Up next: the old session's jobs still to go move to the new session's list, in their order,
 * the way its open Ask AI questions move. A waiting job keeps its words, pause and what it waits for; a failed one
 * (it may be in the old session's input line, or may have gone) stays failed in the new list (UpNext.addFailed), so the
 * jobs behind it wait there too until the owner has looked (Try again or Delete).
 * A job being typed right now, and the sent ones, stay. Only as many as the new list has room for move.
 * A job the person lined up (`byPerson`) keeps its mark in the new list, and moves only when `person` is true (the move came
 * from the person's own browser, lib/personCheck.ts): otherwise it stays in the old list, still marked, and is counted in
 * `left` and `yours`. Fail closed: `person` is false unless the caller says so.
 */
export function moveUpNext(u: UpNext, from: SessionView, to: SessionView, now = Date.now(), person = false): { moved: number; left: number; yours?: number } {
  const src = u.fileOf(from), dst = u.fileOf(to);
  if (!src || !dst || src === dst) return { moved: 0, left: 0 };
  // A Temp space Clean up request names the old session's own temp folders: it has no business in the new session.
  const pending = (u.list(from).list ?? []).filter((j) => j.status === 'waiting' || j.status === 'failed');
  for (const j of pending) if (j.tempCleanup) { try { u.remove(from, j.id); } catch { /* it began to go meanwhile */ } }
  const carried = pending.filter((j) => !j.tempCleanup);
  const going = person ? carried : carried.filter((j) => j.byPerson !== true);
  const yours = carried.length - going.length; // the person's jobs, left where they are by a move that isn't theirs
  if (!going.length) return { moved: 0, left: yours, ...(yours ? { yours } : {}) };
  let room = MAX_JOBS_WAITING - (u.list(to).list ?? []).filter((j) => j.status === 'waiting').length;
  let moved = 0;
  for (const j of going) {
    if (room <= 0) break;
    let copy: UpNextJob | null = null;
    if (j.status === 'failed') {
      try { copy = u.addFailed(to, j.text, j.error ?? "It didn't send.", { byPerson: j.byPerson === true }); } catch { /* the new list can't take it */ }
    } else for (const wait of waitAgain(j.wait, now)) {
      try { copy = u.add(to, { text: j.text, wait: wait ?? null, paused: j.paused }, { byPerson: j.byPerson === true }); break; } catch { /* the next way to wait */ }
    }
    if (!copy) break; // the new list can't take it (full, or it can't be saved): this one and the rest stay
    try { u.remove(from, j.id); } catch { // it began to go meanwhile: it stays where it is
      try { u.remove(to, copy.id); } catch { /* the copy is there too; never typed twice by this move */ }
      continue;
    }
    moved++; room--;
  }
  return { moved, left: going.length - moved + yours, ...(yours ? { yours } : {}) };
}

/** What the continued route answers for Up next: how many jobs moved and stayed, and why the ones that stayed did. */
export interface CarriedJobs {
  moved: number; left: number;
  /** Stayed because the new list had no room (50 can wait at once). */
  full?: number;
  /** Stayed because CodeWorks couldn't save the move (the new list couldn't take it, or the old one couldn't let it go). */
  unsaved?: number;
  /** Stayed because it began to go in the old session as the others moved. */
  began?: number;
  /** Stayed because it is the person's own job and the move didn't come from the person's browser (moveUpNext `person`). */
  yours?: number;
  /** Nothing could be moved at all: what to tell the owner. */
  error?: string;
}
export const JOBS_NOT_MOVED = "The Up next jobs couldn't be moved; they stayed with the old session.";

/**
 * moveUpNext for the continued route, with why each job that stayed did: the room the new list had before (the move
 * stops when it runs out), and what the old list shows afterwards. If the move throws as a whole, nothing moved and the
 * answer says so (`error`), rather than a quiet zero.
 */
export function carriedJobs(u: UpNext, from: SessionView, to: SessionView, person = false): CarriedJobs {
  const isPending = (j: UpNextJob) => j.status === 'waiting' || j.status === 'failed';
  let pending = 0;
  try {
    const before = (u.list(from).list ?? []).filter(isPending);
    pending = before.length;
    if (!pending) return { moved: 0, left: 0 };
    const room = MAX_JOBS_WAITING - (u.list(to).list ?? []).filter((j) => j.status === 'waiting').length;
    const r = moveUpNext(u, from, to, Date.now(), person);
    if (r.left <= 0) return r;
    const yours = r.yours ?? 0;
    const ids = new Set(before.map((j) => j.id));
    let began = 0;
    try { began = (u.list(from).list ?? []).filter((j) => ids.has(j.id) && !isPending(j)).length; } catch { /* counted below as unsaved */ }
    began = Math.min(began, r.left - yours);
    const rest = r.left - yours - began;
    return { ...r, ...(rest ? (r.moved >= room ? { full: rest } : { unsaved: rest }) : {}), ...(began ? { began } : {}) };
  } catch {
    return { moved: 0, left: pending, error: JOBS_NOT_MOVED };
  }
}

export default async function handoffRoutes(app: FastifyInstance, ctx: Ctx) {
  const bodyOf = (b: unknown) => (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
  const viewOf = (id: string) => {
    const v = ctx.sessions.get(id);
    if (!v) throw fail(404, 'Unknown session');
    return v;
  };

  /**
   * The Handoff button (Conversation window, or the context alert's menu) just sent its request: remember the file it
named, so CodeWorks can watch for it. Body: `file`, the name the request gave (handoff-<date>-<time>.md), and `mode`:
   * 'fresh' (clear this very session once the file is written and Claude's turn has ended, then send it the file as the new
   * conversation's first message: services/handoffFresh.ts) or 'new' (the default, for callers from before: a new session
   * is started from the file).
   */
  app.post('/api/sessions/:id/handoff', async (req) => {
    const v = viewOf((req.params as { id: string }).id);
    if (boxOfView(v)) throw fail(409, notOnBoxesMessage(v.host));
    const file = handoffPathFor(v, bodyOf(req.body).file);
    if (!file) throw fail(400, v.taskFile ? 'file must be a handoff file name, like handoff-2026-10-13-0912.md' : "This session has no step checklist (CodeWorks didn't start it), so CodeWorks can't tell where its handoff goes.");
    const mode = bodyOf(req.body).mode;
    if (mode !== undefined && mode !== 'fresh' && mode !== 'new') throw fail(400, "mode must be 'fresh' or 'new'");
    if (mode === 'fresh' && !v.tmux) throw fail(409, 'Continue here, fresh needs a session running in CodeWorks.');
    const handoff = { file, askedAt: Date.now(), mode: mode ?? 'new' } as const;
    ctx.sessions.setHandoff(v.id, handoff);
    return { handoff };
  });

  /**
   * The Handoff request didn't reach the session (its send failed: busy, the pane gone): forget the handoff the button
   * noted just before, so the Conversation window doesn't say "waiting for Claude to write…" for a day and Up next doesn't
   * hold the session's jobs (the web app calls this when the send fails). Only that very request is forgotten: `askedAt`
   * (the query) must match, and `file` too when given, and it must not have been written or carried on since. Answer:
   * `cleared`.
   */
  app.delete('/api/sessions/:id/handoff', async (req) => {
    const v = viewOf((req.params as { id: string }).id);
    const q = (req.query ?? {}) as { askedAt?: unknown; file?: unknown };
    const askedAt = Number(q.askedAt);
    if (!Number.isFinite(askedAt)) throw fail(400, 'askedAt must be the time the handoff was asked for');
    const h = v.handoff;
    const named = typeof q.file !== 'string' || h?.file === q.file || h?.file === handoffPathFor(v, q.file);
    if (!h || h.askedAt !== askedAt || !named || h.writtenAt !== undefined || h.next || h.fresh) return { cleared: false };
    ctx.sessions.setHandoff(v.id, undefined);
    return { cleared: true };
  });

  /**
   * A new session started from this session's handoff (Home › New session, filled in from it): remember it, so Home
   * offers End for this one, and move this session's open Ask AI questions and its Up next jobs still to go to it.
   * Body: `to`, the new session's id. Answer: the questions' `moved` and `left`, and `jobs` (carriedJobs), the same for
   * Up next with why each one that stayed did; `elsewhere` when the new session runs on another box, whose lists
   * CodeWorks doesn't keep, so nothing moved.
   * Jobs the person lined up move only when this call is the person's own (lib/personCheck.ts personRefusal, fail closed);
   * from anyone else they stay in the old session, still the person's (`jobs.yours`), and the rest of the handoff goes on.
   * The check is awaited first: everything after it runs in one synchronous step.
   */
  app.post('/api/sessions/:id/handoff/continued', async (req) => {
    const person = (await personRefusal(ctx, req)) === null;
    const v = viewOf((req.params as { id: string }).id);
    const to = bodyOf(req.body).to;
    const next = typeof to === 'string' ? ctx.sessions.get(to) : undefined;
    if (!next) throw fail(400, 'to must be the new session');
    if (next.id === v.id) throw fail(400, 'A session can\'t carry on from itself');
    if (!v.handoff) throw fail(409, 'CodeWorks never asked this session for a handoff.');
    ctx.sessions.setHandoff(v.id, { ...v.handoff, next: next.id });
    if (boxOfView(next)) return { moved: 0, left: 0, jobs: { moved: 0, left: 0 }, elsewhere: true };
    const questions = askClaude(ctx).moveOpen(v, next);
    return { ...questions, jobs: carriedJobs(upNext(ctx), v, next, person) };
  });

  /** Show: a handoff's text, for a file From handoff lists or one CodeWorks asked a session for. `path`: its full path. */
  app.get('/api/handoffs/file', async (req) => {
    const p = (req.query as { path?: unknown }).path;
    if (typeof p !== 'string' || !path.isAbsolute(p) || !HANDOFF_NAME.test(path.basename(p))) throw fail(400, 'path must be a handoff file');
    const known = ctx.sessions.list().some((v) => v.handoff?.file === p) || (await listHandoffs()).some((h) => h.path === p);
    if (!known) throw fail(404, "That isn't one of the handoffs CodeWorks knows about.");
    const buf = readHead(p, HANDOFF_SHOW_BYTES + 1);
    if (!buf) throw fail(404, "That handoff file can't be read (gone, or not a plain file).");
    const truncated = buf.length > HANDOFF_SHOW_BYTES;
    return { path: p, text: buf.subarray(0, HANDOFF_SHOW_BYTES).toString('utf8').replace(/\uFFFD$/, ''), truncated };
  });

  handoffFresh(ctx); // from now on, it hears the owner's own messages as they go (noteSaid)
  const timer = setInterval(() => {
    try { checkHandoffs(ctx); } catch { /* the next look tries again */ }
    // A fresh handoff whose file is written and whose turn has ended: clear the session and send it the file.
    void handoffFresh(ctx).check().catch(() => undefined);
  }, HANDOFF_CHECK_MS);
  timer.unref();
  app.addHook('onClose', async () => { clearInterval(timer); stopHandoffFresh(ctx); });

  /**
   * Newest first: every project's .codeworks folder, then every folder session's own folder.
   */
  const listHandoffs = async (): Promise<HandoffInfo[]> => {
    const all: HandoffInfo[] = [];
    for (const p of listProjectDirs(scanRootsOf(ctx.settings.get()))) {
      const dir = path.join(p.path, '.codeworks');
      all.push(...readHandoffs(dir, p.path, p.name));
    }
    const seen = new Set<string>();
    for (const v of ctx.sessions.list()) {
      const dir = folderSessionDir(v);
      if (!dir || seen.has(dir) || !v.cwd || boxOfView(v)) continue; // a box session's folders are on the box
      seen.add(dir);
      all.push(...readHandoffs(dir, v.cwd));
    }
    all.sort((a, b) => b.at - a.at);
    // The session each file was asked of (its newest request, when two asked for the same file).
    const asked = new Map<string, { id: string; at: number }>();
    for (const v of ctx.sessions.list()) {
      const h = v.handoff;
      if (h && !boxOfView(v) && (asked.get(h.file)?.at ?? -1) < h.askedAt) asked.set(h.file, { id: v.id, at: h.askedAt });
    }
    return all.slice(0, MAX_LISTED).map((h) => (asked.has(h.path) ? { ...h, from: asked.get(h.path)!.id } : h));
  };
  app.get('/api/handoffs', async () => ({ handoffs: await listHandoffs() }));
}
