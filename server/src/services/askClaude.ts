import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../ctx.js';
import type { SessionView } from '../lib/state.js';
import {
  answerResult, handText, helperResult, idlePrompt, remindText, short, stopText, summaryLine,
  type AskClaudeFile, type AskClaudeList, type AskClaudeQuestion, type AskClaudeStatus, type AskClaudeWant,
} from '../lib/askClaudeText.js';
import { readRegularFile } from './boardWatcher.js';
import { boxOfView, notOnBoxes } from './remote/sessionBox.js';
import { folderSessionDir } from './sessions.js';
import { callerRefusal } from './bridgeCaller.js';
import { keepCodeworksPrivate } from '../lib/privateFolder.js';
import { waitingOnYou } from './waitingOnYou.js';
import { consoleJobs } from './consoleJobs.js';
import { owner, ownerPossessive } from '../lib/owner.js';

export type { AskClaudeAnswer, AskClaudeFile, AskClaudeList, AskClaudeQuestion, AskClaudeStatus, AskClaudeWant } from '../lib/askClaudeText.js';

/**
 * Ask Claude: the owner's own list of questions for a session, which Claude can't forget.
 * The list is a JSON file beside the session's step checklist; only CodeWorks writes it. The codeworks-bridge mod asks
 * this service what to put in front of Claude and when (lib/askClaudeText.ts has every text): a new question goes to
 * Claude after its very next step, even mid-task; one left open is brought up again every 2 minutes and with each
 * prompt; an idle session is woken for it; and a turn can't end while one is open. Claude records answers through the
 * mod's two tools; the owner accepts an answer, asks for a fuller one, or rewords the question.
 *
 * The same moments carry what the owner's buttons in the Waiting On You window ask of Claude (services/waitingOnYou.ts
 * decides and writes those texts): next() and stop() hand them over beside the questions, in the same reply.
 */

export const MAX_QUESTION = 4000;
export const MAX_ANSWER = 20_000;
export const CUT_NOTE = '\n\n[Cut at 20,000 characters.]';
/** Questions waiting for Claude (open, or with a helper) at once. */
export const MAX_WAITING = 20;
/** Questions kept per session: past this, the oldest accepted ones go. */
export const MAX_KEPT = 200;
/** A list file bigger than this reads as empty, so no save makes one. */
export const MAX_FILE = 2 * 1024 * 1024;
/** An open question Claude was shown this long ago is shown again at its next step. */
export const REMIND_MS = 2 * 60_000;
/** A prompt's summary leaves out questions Claude was shown this recently. */
export const SUMMARY_QUIET_MS = 30_000;
/** An idle session is woken once more for an open question it was last shown this long ago. */
export const IDLE_RETRY_MS = 5 * 60_000;
/** A question marked as being looked into by a helper, with no helper running this long after: the Stop check asks about it. */
export const ORPHAN_MS = 60_000;
/** The session's mod called in this recently: Claude is listening. */
export const CONNECTED_MS = 60_000;

export const NOT_CODEWORKS = "Ask AI works in sessions CodeWorks started; this one wasn't.";
export const noList = () => `This session has no Ask AI list (CodeWorks didn't start it), so nothing was recorded. Give ${owner()} the answer in your reply.`;
const LIST_FULL = "This session's Ask AI list is full. Accept the answers you're done with, so CodeWorks can clear the oldest ones, then try again.";
/** What each of Claude's two tools should do instead when nothing could be recorded. */
const answerInstead = () => `Give ${owner()} the answer in your reply.`;
const helperInstead = () => `Carry on, and when the helper reports back, give ${owner()} its answer in your reply.`;

const QID = /^q\d{1,6}$/;
const STATUSES: readonly AskClaudeStatus[] = ['open', 'helper', 'answered', 'accepted'];
const WANTS: readonly AskClaudeWant[] = ['ask', 'deeper', 'reworded'];
const TIMES = ['handedAt', 'remindedAt', 'idleRetryAt', 'helperAt', 'acceptedAt', 'seenAt'] as const;

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * A session's list file: beside its step checklist (the file named in its system prompt), so it is kept across /clear,
 * resume and Restart with Bypass, and a folder session's stays in its own folder. task-<id8>.md → ask-<id8>.json,
 * task.md → ask.json; null for anything else, or no checklist (not a CodeWorks-started session: no list).
 */
export function askFileFor(taskFile: string | null | undefined): string | null {
  if (!taskFile || !path.isAbsolute(taskFile)) return null;
  const base = path.basename(taskFile);
  const m = /^task-([0-9A-Za-z_-]{1,64})\.md$/.exec(base);
  if (!m && base !== 'task.md') return null;
  return path.join(path.dirname(taskFile), m ? `ask-${m[1]}.json` : 'ask.json');
}

/** A question id as Claude may write it ("q3", "Q3", "3", "#3"), or null. */
export function normQid(x: unknown): string | null {
  const s = (typeof x === 'string' ? x : typeof x === 'number' && Number.isInteger(x) ? String(x) : '').trim().toLowerCase().replace(/^#/, '');
  const m = /^q?(\d{1,6})$/.exec(s);
  return m && Number(m[1]) > 0 ? `q${Number(m[1])}` : null;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const isRound = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 1_000_000;
const isText = (x: unknown, max: number): x is string => typeof x === 'string' && x.trim().length > 0 && x.length <= max;
const emptyFile = (): AskClaudeFile => ({ v: 1, next: 1, questions: [] });
const waiting = (q: AskClaudeQuestion) => q.status === 'open' || q.status === 'helper';
/**
 * When CodeWorks started keeping seen marks (the build with Home's "everything waiting on you" list went live). A question saved
 * before then has no seenAt even when the owner read its answer days ago, so one
 * whose newest answer is older than this and has no mark is read as seen at that answer (cleanQuestion): it isn't listed
 * as new. An answer recorded after it has a real mark, or none because he hasn't seen it yet.
 */
export const SEEN_MARKS_FROM = Date.parse('2026-10-16T07:06:00Z');

/** An answer the owner hasn't had in front of him yet: answered (not accepted), its newest answer after its seen mark. */
export const answerUnseen = (q: AskClaudeQuestion): boolean => q.status === 'answered' && q.answers.length > 0 && (q.seenAt ?? -1) < q.answers[q.answers.length - 1].at;

function cleanQuestion(x: unknown): AskClaudeQuestion | null {
  if (!isObj(x) || typeof x.id !== 'string' || !QID.test(x.id) || !isText(x.text, MAX_QUESTION) || !isTime(x.askedAt) || !isTime(x.roundAt)) return null;
  if (!STATUSES.includes(x.status as AskClaudeStatus) || !WANTS.includes(x.want as AskClaudeWant) || !isRound(x.round)) return null;
  if (x.previousText !== undefined && !isText(x.previousText, MAX_QUESTION)) return null;
  if (TIMES.some((k) => x[k] !== undefined && !isTime(x[k])) || !Array.isArray(x.answers)) return null;
  const answers = [];
  for (const a of x.answers as unknown[]) {
    if (!isObj(a) || !isText(a.text, MAX_ANSWER + CUT_NOTE.length) || !isTime(a.at) || !isRound(a.round) || !isText(a.question, MAX_QUESTION) || typeof a.helper !== 'boolean') return null;
    answers.push({ text: a.text, at: a.at, round: a.round, question: a.question, helper: a.helper });
  }
  const status = x.status as AskClaudeStatus;
  if ((status === 'answered' || status === 'accepted') && !answers.length) return null;
  const q: AskClaudeQuestion = { id: x.id, text: x.text, askedAt: x.askedAt, status, round: x.round, want: x.want as AskClaudeWant, roundAt: x.roundAt, answers };
  if (x.previousText !== undefined) q.previousText = x.previousText;
  for (const k of TIMES) if (x[k] !== undefined) q[k] = x[k] as number;
  // Saved before seen marks were kept (SEEN_MARKS_FROM): its answer counts as seen when it came.
  const newest = answers.length ? answers[answers.length - 1].at : null;
  if (status === 'answered' && q.seenAt === undefined && newest !== null && newest < SEEN_MARKS_FROM) q.seenAt = newest;
  return q;
}

/** A list file's contents, every field checked: anything not valid JSON of this shape is an empty list; bad questions are dropped. */
export function parseAskFile(raw: string): AskClaudeFile {
  let j: unknown;
  try { j = JSON.parse(raw); } catch { return emptyFile(); }
  if (!isObj(j) || j.v !== 1 || !Array.isArray(j.questions)) return emptyFile();
  const questions: AskClaudeQuestion[] = [];
  for (const x of j.questions) {
    const q = cleanQuestion(x);
    if (q && !questions.some((o) => o.id === q.id)) questions.push(q);
  }
  const top = questions.reduce((m, q) => Math.max(m, Number(q.id.slice(1))), 0);
  return { v: 1, next: Math.max(isRound(j.next) ? j.next : 1, top + 1), questions };
}

/**
 * The list as saved: at most MAX_KEPT questions and no bigger than a read accepts, made room for by dropping the
 * oldest accepted questions. Still too big after that: refused (413), so a save never makes the list unreadable.
 */
function serialize(data: AskClaudeFile): string {
  const accepted = data.questions.filter((q) => q.status === 'accepted').sort((a, b) => (a.acceptedAt ?? a.askedAt) - (b.acceptedAt ?? b.askedAt));
  const gone = new Set<AskClaudeQuestion>();
  for (const q of accepted) { if (data.questions.length - gone.size <= MAX_KEPT) break; gone.add(q); }
  let bytes = Buffer.byteLength(JSON.stringify({ ...data, questions: data.questions.filter((q) => !gone.has(q)) }));
  for (const q of accepted) {
    if (bytes <= MAX_FILE) break;
    if (!gone.has(q)) { gone.add(q); bytes -= Buffer.byteLength(JSON.stringify(q)) + 1; }
  }
  data.questions = data.questions.filter((q) => !gone.has(q));
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json) > MAX_FILE) throw httpError(413, LIST_FULL);
  return json;
}

/** A folder reached through no link: lstat says folder, and its real path is its path. */
function realFolder(dir: string): boolean {
  try { return fs.lstatSync(dir).isDirectory() && fs.realpathSync(dir) === path.resolve(dir); } catch { return false; }
}

/** The owner's question text: trimmed, 1 to 4,000 characters, no control characters but line breaks and tabs. */
function questionText(text: unknown): string {
  const t = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim() : '';
  if (!t) throw httpError(400, 'Type a question first.');
  if (t.length > MAX_QUESTION) throw httpError(400, 'That question is too long (over 4,000 characters).');
  return t;
}

/** The first n UTF-16 units of s, never splitting a character in two. */
const cutAt = (s: string, n: number) => { const t = s.slice(0, n); return /[\ud800-\udbff]$/.test(t) ? t.slice(0, -1) : t; };

type Logged = Array<[kind: string, summary: string, q: AskClaudeQuestion]>;
type Reply = { context?: string; prompt?: string };

/** Replies as one: each text Ask Claude's first, then Waiting On You's, then the console helper's; a part none has is left out. */
function joined<T extends Record<string, string | undefined>>(...parts: T[]): T {
  const out: Record<string, string> = {};
  for (const k of new Set(parts.flatMap((p) => Object.keys(p)))) {
    const v = parts.map((p) => p[k]).filter((x): x is string => !!x).join('\n\n');
    if (v) out[k] = v;
  }
  return out as T;
}

export class AskClaude {
  /** The clock every decision reads (tests set it). */
  clock: () => number = Date.now;
  private cache = new Map<string, { mtimeMs: number; size: number; data: AskClaudeFile }>();
  /** When each list's session last called in from its mod. */
  private lastSeen = new Map<string, number>();

  constructor(private ctx: Ctx) {}

  /**
   * The list file beside the session's checklist. None for a session on another box: its checklist path is on the box,
   * and a file at that path here would be another project's (the list moves into STATE_DIR for box sessions in step 9).
   */
  fileOf(v: SessionView | undefined): string | null { return boxOfView(v) ? null : askFileFor(v?.taskFile); }

  /** The session's mod called in within the last minute (it calls every 15 s while Claude runs). */
  connected(file: string, now = this.clock()): boolean {
    const at = this.lastSeen.get(file);
    return at !== undefined && now - at < CONNECTED_MS;
  }

  /** The list in `file`: empty when it is missing, a link, not a plain file, in a linked folder, over 2 MB or not valid. Cached by mtime and size. */
  read(file: string): AskClaudeFile {
    let st: fs.Stats;
    try { st = fs.lstatSync(file); } catch { this.cache.delete(file); return emptyFile(); }
    if (!st.isFile() || st.size > MAX_FILE || !realFolder(path.dirname(file))) return emptyFile();
    const c = this.cache.get(file);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return structuredClone(c.data);
    const buf = readRegularFile(file, MAX_FILE); // O_NOFOLLOW, one link only
    const data = buf ? parseAskFile(buf.toString('utf8')) : emptyFile();
    this.cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, data });
    return structuredClone(data);
  }

  /**
   * Save the list: a new 0600 file renamed over the old one, so nothing is ever written through a link. Its folder (the
   * session's .codeworks, or a folder session's own folder) is made only when missing, and only as a real folder.
   */
  private write(v: SessionView, file: string, data: AskClaudeFile) {
    const dir = path.dirname(file);
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (!st) {
      const own = folderSessionDir(v);
      if (own && path.resolve(own) === dir) this.ctx.sessions.stateDirFor(own); // made the way the session's start made it
      else if (realFolder(path.dirname(dir))) {
        try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      }
    }
    if (!realFolder(dir)) throw httpError(409, `CodeWorks can't save the Ask AI list: ${dir} is a link, or not a folder.`);
    keepCodeworksPrivate(dir); // a project's .codeworks: readable only by the owner's account (lib/privateFolder.ts)
    const json = serialize(data);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      const fd = fs.openSync(tmp, 'wx', 0o600); // never an existing path, never through a link
      try { fs.writeFileSync(fd, json); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, file);
    } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing left to clean */ } throw e; }
    const after = fs.lstatSync(file);
    this.cache.set(file, { mtimeMs: after.mtimeMs, size: after.size, data: structuredClone(data) });
  }

  /** Save, then log the changes as events (the windows reload on them, and read what was saved). */
  private save(v: SessionView, file: string, data: AskClaudeFile, logged: Logged, now: number) {
    this.write(v, file, data);
    for (const [kind, summary, q] of logged) this.ctx.sessions.ingest({ ts: now, session_id: v.id, project: v.project, agent: 'main', kind, summary, payload: { qid: q.id, round: q.round } });
  }

  /** Put a question in front of Claude. The first time in a round is its hand-over (logged); every time counts as a reminder. */
  private hand(q: AskClaudeQuestion, now: number, logged: Logged) {
    if (q.handedAt === undefined) { q.handedAt = now; logged.push(['ask_claude_handed', `Handed ${q.id} to Claude`, q]); }
    q.remindedAt = now;
  }

  private listFile(v: SessionView): string {
    const box = boxOfView(v);
    if (box) throw notOnBoxes(box);
    const file = this.fileOf(v);
    if (!file) throw httpError(409, NOT_CODEWORKS);
    return file;
  }

  private roomForOne(data: AskClaudeFile) {
    if (data.questions.filter(waiting).length >= MAX_WAITING) throw httpError(409, `${MAX_WAITING} questions are already waiting for Claude. Wait for some answers first.`);
  }

  /* ---------------- the owner (the Ask AI window) ---------------- */

  list(v: SessionView, now = this.clock()): AskClaudeList {
    if (boxOfView(v)) return { list: null, connected: false, reason: 'other-box' };
    const file = this.fileOf(v);
    if (!file) return { list: null, connected: false, reason: 'not-codeworks' };
    const list = this.read(file).questions.sort((a, b) => a.askedAt - b.askedAt || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    return { list, connected: this.connected(file, now) };
  }

  add(v: SessionView, text: unknown, now = this.clock()): AskClaudeQuestion {
    const t = questionText(text);
    const file = this.listFile(v);
    const data = this.read(file);
    this.roomForOne(data);
    if (data.next > 999_999) throw httpError(409, "This session's Ask AI list has used up its question numbers.");
    const q: AskClaudeQuestion = { id: `q${data.next}`, text: t, askedAt: now, status: 'open', round: 1, want: 'ask', roundAt: now, answers: [] };
    data.next++;
    data.questions.push(q);
    this.save(v, file, data, [['ask_claude_added', `Asked Claude (${q.id}): ${short(t, 120)}`, q]], now);
    return q;
  }

  private pick(v: SessionView, qid: unknown) {
    const file = this.listFile(v);
    const data = this.read(file);
    const q = typeof qid === 'string' && QID.test(qid) ? data.questions.find((x) => x.id === qid) : undefined;
    if (!q) throw httpError(404, "That question isn't in this session's list.");
    return { file, data, q };
  }

  private mustBeAnswered(q: AskClaudeQuestion) {
    if (q.status === 'accepted') throw httpError(409, 'You already accepted that answer.');
    if (q.status !== 'answered') throw httpError(409, 'That question has no answer to act on yet.');
  }

  /** Dig deeper and Edit & resubmit: the question is open again for a new round, handed to Claude afresh. */
  private newRound(q: AskClaudeQuestion, want: AskClaudeWant, now: number) {
    q.status = 'open';
    q.round++;
    q.want = want;
    q.roundAt = now;
    delete q.handedAt; delete q.remindedAt; delete q.idleRetryAt; delete q.helperAt;
  }

  accept(v: SessionView, qid: unknown, now = this.clock()): AskClaudeQuestion {
    const { file, data, q } = this.pick(v, qid);
    if (q.status === 'accepted') return q; // already (a second window, a second press)
    this.mustBeAnswered(q);
    q.status = 'accepted';
    q.acceptedAt = now;
    this.save(v, file, data, [['ask_claude_accepted', `Accepted the answer to ${q.id}`, q]], now);
    return q;
  }

  /**
   * The Ask AI window showed the owner these questions' answers: each answered one (not yet accepted) whose newest
   * answer came after its last mark is marked seen now, so Home's Needs you stops listing it. Nothing else changes, no
   * event is logged and nothing is ever accepted. Returns how many it marked (0: nothing written).
   */
  seen(v: SessionView, ids: unknown, now = this.clock()): number {
    const want = new Set((Array.isArray(ids) ? ids : []).slice(0, MAX_KEPT).filter((x): x is string => typeof x === 'string' && QID.test(x)));
    if (!want.size) return 0;
    const file = this.listFile(v);
    const data = this.read(file);
    let n = 0;
    for (const q of data.questions) {
      if (!want.has(q.id) || !answerUnseen(q)) continue;
      q.seenAt = now;
      n++;
    }
    if (n) this.write(v, file, data);
    return n;
  }

  deeper(v: SessionView, qid: unknown, now = this.clock()): AskClaudeQuestion {
    const { file, data, q } = this.pick(v, qid);
    this.mustBeAnswered(q);
    this.roomForOne(data);
    this.newRound(q, 'deeper', now);
    this.save(v, file, data, [['ask_claude_deeper', `Asked Claude to dig deeper on ${q.id}`, q]], now);
    return q;
  }

  resubmit(v: SessionView, qid: unknown, text: unknown, now = this.clock()): AskClaudeQuestion {
    const t = questionText(text);
    const { file, data, q } = this.pick(v, qid);
    this.mustBeAnswered(q);
    this.roomForOne(data);
    q.previousText = q.text;
    q.text = t;
    this.newRound(q, 'reworded', now);
    this.save(v, file, data, [['ask_claude_reworded', `Reworded ${q.id}: ${short(t, 120)}`, q]], now);
    return q;
  }

  /**
   * Handoff in one flow (routes/handoffs.ts): the questions still waiting in `from`'s list (open, or with a helper) move
   * to `to`'s list, the session started from its handoff. Each keeps its wording, when it was asked, its earlier answers
   * and why it is open (Dig deeper, Edit & resubmit), takes the next number in the new list and starts there as open and
   * not yet handed to Claude (a helper of the old session can't answer in the new one). The new list is saved first, so
   * a failure leaves a question in both lists rather than in neither. As many move as the new list has room for (20
   * waiting at once); `left` is how many stayed behind. Nothing moves for a session without a list, or on another box.
   */
  moveOpen(from: SessionView, to: SessionView, now = this.clock()): { moved: number; left: number } {
    const src = this.fileOf(from), dst = this.fileOf(to);
    if (!src || !dst || src === dst) return { moved: 0, left: 0 };
    const a = this.read(src);
    const open = a.questions.filter(waiting).sort((x, y) => x.askedAt - y.askedAt || Number(x.id.slice(1)) - Number(y.id.slice(1)));
    if (!open.length) return { moved: 0, left: 0 };
    const b = this.read(dst);
    const room = Math.max(0, Math.min(MAX_WAITING - b.questions.filter(waiting).length, 1_000_000 - b.next));
    const going = open.slice(0, room);
    if (!going.length) return { moved: 0, left: open.length };
    const logA: Logged = [], logB: Logged = [];
    for (const q of going) {
      const nq: AskClaudeQuestion = { ...structuredClone(q), id: `q${b.next++}`, status: 'open' };
      delete nq.handedAt; delete nq.remindedAt; delete nq.idleRetryAt; delete nq.helperAt;
      b.questions.push(nq);
      logB.push(['ask_claude_added', `Asked Claude (${nq.id}, moved from the session before): ${short(nq.text, 120)}`, nq]);
      logA.push(['ask_claude_moved', `Moved ${q.id} to the new session as its ${nq.id}`, q]);
    }
    this.save(to, dst, b, logB, now);
    a.questions = a.questions.filter((q) => !going.includes(q));
    this.save(from, src, a, logA, now);
    return { moved: going.length, left: open.length - going.length };
  }

  /* ---------------- Claude (the codeworks-bridge mod) ---------------- */

  /**
   * The session the mod called in for, and its list file; null for an unknown session, one without a list, or one that is
   * not a session CodeWorks started that runs now on this box (services/bridgeCaller.ts), as the other bridge services
   * take it: a key may speak for a conversation no pane runs, which must not open an ended session's questions.
   */
  private called(sessionId: string, now: number): { v: SessionView; file: string } | null {
    const v = this.ctx.sessions.get(sessionId);
    const file = this.fileOf(v);
    if (!v || !file || callerRefusal(v)) return null;
    this.lastSeen.set(file, now);
    return { v, file };
  }

  /**
   * What to put in front of Claude now. 'tool' (after each main-thread step): new questions in full, and a reminder of
   * open ones last shown 2 minutes ago or more. 'prompt' (each prompt): new questions in full, and a line on the other
   * waiting ones not shown in the last 30 s. 'idle' (every 15 s; only when the session is idle in CodeWorks): a prompt
   * for new questions, or, once a round, for open ones last shown 5 minutes ago or more. Waiting On You's wants for
   * the session come after the questions, by the same rules (WaitingOnYou.next); a fault there never costs a question.
   */
  next(sessionId: string, at: 'tool' | 'prompt' | 'idle', now = this.clock()): Reply {
    const own = this.nextQuestions(sessionId, at, now);
    let won: Reply = {};
    try { won = waitingOnYou(this.ctx).next(sessionId, at, now); } catch (e) { console.error('Waiting On You delivery failed:', (e as Error).message); }
    let cons: Reply = {};
    try { cons = consoleJobs(this.ctx).next(sessionId, at, now); } catch (e) { console.error('Console helper delivery failed:', (e as Error).message); }
    return joined(own, won, cons);
  }

  private nextQuestions(sessionId: string, at: 'tool' | 'prompt' | 'idle', now: number): Reply {
    const s = this.called(sessionId, now);
    if (!s || (at === 'idle' && (s.v.status !== 'idle' || !s.v.tmux))) return {};
    const data = this.read(s.file);
    const waitingNow = data.questions.filter(waiting);
    if (!waitingNow.length) return {};
    const open = waitingNow.filter((q) => q.status === 'open');
    const fresh = open.filter((q) => q.handedAt === undefined);
    const shownAgo = (q: AskClaudeQuestion) => now - (q.remindedAt ?? q.handedAt ?? -Infinity);
    const out: Reply = {};
    let shown: AskClaudeQuestion[]; // the open ones this puts in front of Claude
    if (at === 'tool') {
      const stale = open.filter((q) => q.handedAt !== undefined && shownAgo(q) >= REMIND_MS);
      if (!fresh.length && !stale.length) return {};
      out.context = [fresh.length ? handText(fresh) : '', stale.length ? remindText(stale) : ''].filter(Boolean).join('\n\n');
      shown = [...fresh, ...stale];
    } else if (at === 'prompt') {
      const summed = waitingNow.filter((q) => !fresh.includes(q) && !(q.handedAt !== undefined && shownAgo(q) < SUMMARY_QUIET_MS));
      if (!fresh.length && !summed.length) return {};
      out.context = [fresh.length ? handText(fresh) : '', summed.length ? summaryLine(summed) : ''].filter(Boolean).join('\n\n');
      shown = [...fresh, ...summed.filter((q) => q.status === 'open')]; // a helper's question is listed, not reminded
    } else {
      const retry = open.filter((q) => q.handedAt !== undefined && q.idleRetryAt === undefined && shownAgo(q) >= IDLE_RETRY_MS);
      shown = open.filter((q) => fresh.includes(q) || retry.includes(q));
      if (!shown.length) return {};
      out.prompt = idlePrompt(shown, !fresh.length);
      for (const q of retry) q.idleRetryAt = now;
    }
    if (shown.length) {
      const logged: Logged = [];
      for (const q of shown) this.hand(q, now, logged);
      this.save(s.v, s.file, data, logged, now);
    }
    return out;
  }

  /**
   * At the end of a turn: block it while a question is open, or while one is marked as being looked into by a helper
   * (60 s or more ago) but no helper runs. `background` is the Stop hook's in-flight work; without it, the subagents
   * CodeWorks tracks from the hooks. Also while one of the owner's Waiting On You requests waits for an answer
   * (WaitingOnYou.stop), in the same block, so the mod's limit of 3 sends-back a turn covers both.
   */
  stop(sessionId: string, background?: Array<{ type: string; status: string }>, now = this.clock()): { block?: string } {
    const own = this.stopQuestions(sessionId, background, now);
    let won: { block?: string } = {};
    try { won = waitingOnYou(this.ctx).stop(sessionId, now); } catch (e) { console.error('Waiting On You delivery failed:', (e as Error).message); }
    return joined(own, won);
  }

  private stopQuestions(sessionId: string, background: Array<{ type: string; status: string }> | undefined, now: number): { block?: string } {
    const s = this.called(sessionId, now);
    if (!s) return {};
    const data = this.read(s.file);
    const open = data.questions.filter((q) => q.status === 'open');
    const helperRuns = background ? background.some((t) => t.type === 'subagent') : s.v.subagents.length > 0;
    const orphans = helperRuns ? [] : data.questions.filter((q) => q.status === 'helper' && now - (q.helperAt ?? 0) >= ORPHAN_MS);
    if (!open.length && !orphans.length) return {};
    const block = stopText(open, orphans);
    if (open.length) {
      const logged: Logged = [];
      for (const q of open) this.hand(q, now, logged);
      this.save(s.v, s.file, data, logged, now);
    }
    return { block };
  }

  /** save() for Claude's two tools: a refusal (Claude reads it as the tool's reply) says nothing was recorded and what to do instead. */
  private saveForClaude(s: { v: SessionView; file: string }, data: AskClaudeFile, logged: Logged, now: number, instead: string) {
    try { this.save(s.v, s.file, data, logged, now); } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 413) throw httpError(413, `${ownerPossessive()} Ask AI list is full, so nothing was recorded. ${instead}`);
      throw code ? httpError(code, `${(e as Error).message} Nothing was recorded. ${instead}`) : e;
    }
  }

  /** The question Claude named, or 404 saying which ones are waiting. */
  private named(data: AskClaudeFile, id: unknown): AskClaudeQuestion {
    const qid = normQid(id);
    const q = qid ? data.questions.find((x) => x.id === qid) : undefined;
    if (q) return q;
    const ids = data.questions.filter(waiting).map((x) => x.id);
    throw httpError(404, `There is no question "${qid ?? short(String(id ?? ''), 40)}" in this session's Ask AI list.${ids.length ? ` Waiting: ${ids.join(', ')}.` : ''}`);
  }

  /** Claude's answer (ask_claude_answer): shown under the question. Again on an answered one: a newer answer. */
  answer(sessionId: string, id: unknown, answer: unknown, now = this.clock()): { question: AskClaudeQuestion; text: string } {
    const s = this.called(sessionId, now);
    if (!s) throw httpError(404, noList());
    const text = typeof answer === 'string' ? answer.trim() : '';
    if (!text) throw httpError(400, 'The answer is empty; nothing was recorded.');
    const data = this.read(s.file);
    const q = this.named(data, id);
    if (q.status === 'accepted') throw httpError(409, `${owner()} already accepted the answer to ${q.id}; nothing more is needed.`);
    q.answers.push({ text: text.length > MAX_ANSWER ? cutAt(text, MAX_ANSWER) + CUT_NOTE : text, at: now, round: q.round, question: q.text, helper: q.status === 'helper' });
    q.status = 'answered';
    this.saveForClaude(s, data, [['ask_claude_answered', `Claude answered ${q.id}: ${short(q.text, 100)}`, q]], now, answerInstead());
    return { question: q, text: answerResult(q) };
  }

  /** ask_claude_helper: a background helper is looking into it (the window says so; the Stop check watches for it). */
  helper(sessionId: string, id: unknown, now = this.clock()): { question: AskClaudeQuestion; text: string } {
    const s = this.called(sessionId, now);
    if (!s) throw httpError(404, noList());
    const data = this.read(s.file);
    const q = this.named(data, id);
    if (q.status === 'accepted') throw httpError(409, `${owner()} already accepted the answer to ${q.id}; nothing more is needed.`);
    if (q.status === 'answered') throw httpError(409, `${q.id} is already answered; nothing to hand to a helper.`);
    const logged: Logged = q.status === 'open' ? [['ask_claude_helper', `A helper is looking into ${q.id}`, q]] : [];
    q.status = 'helper';
    q.helperAt = now;
    this.saveForClaude(s, data, logged, now, helperInstead());
    return { question: q, text: helperResult(q) };
  }
}

const instances = new WeakMap<object, AskClaude>();
export function askClaude(ctx: Ctx): AskClaude {
  let a = instances.get(ctx);
  if (!a) { a = new AskClaude(ctx); instances.set(ctx, a); }
  return a;
}
