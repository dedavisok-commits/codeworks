import { useRef, useSyncExternalStore } from 'react';
import { fmtTime, short, type AskClaudeQuestion } from './askClaude';
import { typeable } from './messageBox';

/**
 * Sent messages stay visible until Claude reads them. After Send, the Conversation window
 * shows the message at once as a faint bubble ("Sent 2:02 PM · waiting for Claude to read it; it's busy with Running:
 * npm test, 3 min"). It turns into a normal message when it turns up in Claude's transcript, which is the moment Claude
 * takes it in: a message sent while Claude works waits in Claude Code's queue until then. A waiting message that is a
 * question can be put on the Ask AI list with one click, so it can't be dropped.
 *
 * What was sent is kept per session in this browser (localStorage), so a reload, another tab or a second Conversation
 * window of the same session shows the same waiting bubbles. Entries are dropped a day after they were sent, a very long
 * message is kept only as its start (MAX_TEXT), and the lists are swept when CodeWorks opens and every hour: a session's
 * list goes once it has nothing left from the last day, once the session ended (Workbook.tsx calls forgetSent), and
 * beyond the MAX_SESSIONS used most recently. Without that the lists of every session ever used stayed in this
 * browser's storage until it was full, and then drafts and the other things CodeWorks keeps here stopped saving.
 * Imported by views.tsx directly, so it must not import views.tsx.
 */

export interface SentMsg {
  id: string;
  /** What went to Claude, as it was typed ("@agent-Explore …" when it went to a helper; control characters taken out). */
  text: string;
  /** When Send went through (this browser's clock). */
  sentAt: number;
  /** The place in the whole transcript where it can first turn up (the end of the transcript when it was sent);
   *  -1 when the transcript hadn't loaded yet. */
  from: number;
  /** Seen in the transcript: when, and at which place. */
  readAt?: number;
  n?: number;
  /** The Ask AI question it was put on the list as. */
  qid?: string;
}

/** A day: older entries are dropped, read or not. */
export const KEEP_MS = 24 * 60 * 60_000;
/** At most this many entries per session (the newest). */
export const MAX_KEPT = 50;
/** A message longer than this is kept as its start (enough to know it in the transcript by). */
export const MAX_TEXT = 4000;
/** Lists are kept for at most this many sessions, the ones sent to most recently. */
export const MAX_SESSIONS = 30;
/** How much earlier than Send a transcript time may be and still count (the box's clock and this PC's may differ). */
export const CLOCK_SLACK_MS = 5 * 60_000;

/* ---------------- pure rules (sentWaiting.test.ts) ---------------- */

/** Only plain messages wait to be read: a command (/…) or shell line (!…) may never show up as a message. */
export function waitsForRead(text: string): boolean {
  const t = text.trim();
  return !!t && !/^[/!]/.test(t);
}

/** The words as compared: line ends made the same, spaces folded and trimmed on each line, empty lines dropped. */
export function normText(t: string): string {
  return t.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
}

const TRUNCATED = '…[truncated]';

/**
 * What is kept of a sent message: all of it, or for one over MAX_TEXT its start (cut at a space when there is one in the
 * second half) ending in "…[truncated]" on a line of its own, as the server cuts a long one.
 */
export function keptText(text: string): string {
  // What was kept already is never cut again (its marker makes it a little longer than MAX_TEXT).
  if (text.length <= MAX_TEXT + TRUNCATED.length + 1) return text;
  const space = text.slice(0, MAX_TEXT).search(/\s\S*$/);
  return `${text.slice(0, space > MAX_TEXT / 2 ? space : MAX_TEXT).trimEnd()}\n${TRUNCATED}`;
}

/** The words before "…[truncated]" when the text was cut short (normText'ed), or null. */
function cutOf(t: string): string | null {
  return t.endsWith(`\n${TRUNCATED}`) ? t.slice(0, -TRUNCATED.length - 1) : null;
}

/** What every picture is compared as. */
export const PICTURE = '[Image]';
const IMG_EXT = '(?:png|jpe?g|gif|webp)';
const PICTURES = new RegExp([
  // A quoted absolute path to a picture ("/a b/shot.png" or '/a/shot.png').
  `(["'])/[^"'\\n]*?\\.${IMG_EXT}\\1`,
  // An unquoted one (a space in it escaped with a backslash), standing on its own and ending at a space, a quote, a bracket,
  // a comma and so on, or a full stop that ends the sentence.
  `(?<![^\\s(\\[<])/(?:[^\\s"'\\\\]|\\\\.)*?\\.${IMG_EXT}(?=$|[\\s"'\`),;:!?\\]>]|\\.(?!\\w))`,
  // What Claude Code writes in the transcript instead of the path.
  '\\[Image #\\d+\\]',
].join('|'), 'gi');

/**
 * Pictures made the same: a message with a screenshot goes out with the picture's path in it, and Claude Code reads the
 * file and keeps "[Image #1]" in its place in the transcript. So every absolute path to a picture (.png, .jpg, .jpeg,
 * .gif, .webp, quoted or not) and every "[Image #n]" is compared as one placeholder.
 */
export function foldPictures(t: string): string {
  return t.replace(PICTURES, PICTURE);
}

/**
 * Whether a transcript message holds what was sent: the same words, or (when Claude took in several waiting messages
 * at once as one) the sent words as whole lines inside it. The server cuts a very long message short and ends it with
 * "…[truncated]": then the start must match. A sent message kept only as its start (keptText) matches a message that
 * starts with it, or holds it from the start of a line. Pictures are compared as one placeholder on both sides
 * (foldPictures).
 */
export function sameWords(sent: string, got: string): 'same' | 'inside' | null {
  const a = normText(foldPictures(sent)), b = normText(foldPictures(got));
  if (!a || !b) return null;
  if (a === b) return 'same';
  const aCut = cutOf(a), bCut = cutOf(b);
  if (aCut === '' || bCut === '') return null;
  if (aCut && bCut) return aCut.startsWith(bCut) || bCut.startsWith(aCut) ? 'same' : null;
  if (bCut && a.startsWith(bCut)) return 'same';
  if (aCut) return b.startsWith(aCut) ? 'same' : `\n${b}`.includes(`\n${aCut}`) ? 'inside' : null;
  return `\n${b}\n`.includes(`\n${a}\n`) ? 'inside' : null;
}

interface TranscriptMsg { role: string; text: string; ts: number; n?: number }

/**
 * Which waiting messages have turned up in the transcript, and where: each is matched, oldest sent first, with a message
 * of the owner's from its place in the transcript on, written no earlier than a few minutes before Send. A message that is
 * exactly one sent is used once, so the same short reply sent twice ("yes", "yes") needs two in the transcript.
 */
export function matchSent(entries: readonly SentMsg[], msgs: readonly TranscriptMsg[] | null): Map<string, number> {
  const found = new Map<string, number>();
  if (!msgs?.length) return found;
  const used = new Set<number>();
  for (const e of entries) if (e.n !== undefined) used.add(e.n);
  const waiting = entries.filter((e) => e.n === undefined).sort((a, b) => a.sentAt - b.sentAt);
  for (const e of waiting) {
    for (let k = 0; k < msgs.length; k++) {
      const m = msgs[k];
      const n = m.n ?? k;
      if (m.role !== 'user' || n < e.from) continue;
      if (m.ts > 0 && m.ts < e.sentAt - CLOCK_SLACK_MS) continue;
      const how = sameWords(e.text, m.text);
      if (!how || (how === 'same' && used.has(n))) continue;
      if (how === 'same') used.add(n);
      found.set(e.id, n);
      break;
    }
  }
  return found;
}

/** A question: a "?" that ends a word or a sentence (not one inside a link), outside code blocks. */
export function isQuestion(text: string): boolean {
  return /\?(?=$|[\s"'’”)\]*_.,!?])/m.test(text.replace(/```[\s\S]*?(```|$)/g, ''));
}

/** The question as it goes on the Ask AI list: the owner's words, without the "@agent-…" a helper message starts with. */
export function questionOf(text: string): string {
  return text.replace(/^@agent-\S+\s+/, '').trim();
}

/** The Ask AI question this message is already on the list as: the one it was put there as, or the same words asked
 *  since a minute before it was sent (put there from another window or device). */
export function trackedAs(e: SentMsg, list: readonly AskClaudeQuestion[] | null | undefined): string | null {
  if (e.qid) return e.qid;
  const words = normText(questionOf(e.text));
  return list?.find((q) => q.askedAt >= e.sentAt - 60_000 && normText(q.text) === words)?.id ?? null;
}

/** What the session is doing, when that says more than "between turns" (as the server's doingNow). */
export function doingNow(activity: string): string {
  return /^(|Starting up|Session started|Waiting for your next prompt|Prompt: .*|Background task .*|Context compacted.*|Finished responding)$/s.test(activity) ? '' : activity;
}

/** "under a minute", "3 min", "1 hr 5 min". */
export function howLong(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return 'under a minute';
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`;
}

/**
 * The line under a waiting bubble: "Sent 2:02 PM · waiting for Claude to read it; it's busy with Running: npm test,
 * 3 min". `activityAt` is when the session started on what it is doing now.
 */
export function waitingLine(e: Pick<SentMsg, 'sentAt'>, s: { status: string; activity: string }, activityAt: number, now = Date.now()): string {
  const head = `Sent ${fmtTime(e.sentAt, now)} · waiting for Claude to read it`;
  const doing = short(doingNow(s.activity ?? ''), 80);
  if (s.status === 'working') return doing ? `${head}; it's busy with ${doing}, ${howLong(now - activityAt)}` : `${head}; it's busy`;
  if (s.status === 'needs_input') return `${head}; Claude is waiting on you first (a question or a permission prompt)`;
  if (s.status === 'done' || s.status === 'failed') return `${head}; this session isn't running`;
  return head;
}

/* ---------------- the per-session list (this browser) ---------------- */

const PREFIX = 'cw-sent:';
const keyOf = (sessionId: string) => `${PREFIX}${sessionId}`;
const cache = new Map<string, readonly SentMsg[]>();
const listeners = new Map<string, Set<() => void>>();
const NONE: readonly SentMsg[] = [];

const fresh = (e: SentMsg, now: number) => e.sentAt > now - KEEP_MS;

function valid(x: unknown): x is SentMsg {
  const e = x as SentMsg;
  return !!e && typeof e === 'object' && typeof e.id === 'string' && typeof e.text === 'string' && typeof e.sentAt === 'number' && typeof e.from === 'number'
    && (e.n === undefined || typeof e.n === 'number') && (e.qid === undefined || typeof e.qid === 'string');
}

function load(sessionId: string, now = Date.now()): readonly SentMsg[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(keyOf(sessionId)) ?? '[]');
    const list = Array.isArray(v) ? v.filter(valid).filter((e) => fresh(e, now)) : [];
    return list.length ? list : NONE;
  } catch { return NONE; }
}

export function sentList(sessionId: string): readonly SentMsg[] {
  let v = cache.get(sessionId);
  if (!v) { v = load(sessionId); cache.set(sessionId, v); }
  return v;
}

function notify(sessionId: string) { listeners.get(sessionId)?.forEach((l) => l()); }

/** Every session with a list stored in this browser. */
function storedIds(): string[] {
  const ids: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith(PREFIX)) ids.push(k.slice(PREFIX.length)); }
  } catch { /* storage blocked */ }
  return ids;
}

/** Drops a session's list (its session ended): in this browser's storage and on screen. */
export function forgetSent(sessionId: string) {
  let had = cache.has(sessionId) && cache.get(sessionId) !== NONE;
  try { if (localStorage.getItem(keyOf(sessionId)) !== null) { localStorage.removeItem(keyOf(sessionId)); had = true; } } catch { /* blocked */ }
  cache.delete(sessionId);
  if (had) notify(sessionId);
}

/**
 * Tidies every list stored in this browser: one with nothing left from the last day (or that can't be read) goes, one
 * holding older entries is written again without them, and only the MAX_SESSIONS lists sent to most recently stay.
 */
export function sweepSent(now = Date.now()) {
  const kept: Array<{ id: string; last: number }> = [];
  for (const id of storedIds()) {
    let raw: string | null;
    try { raw = localStorage.getItem(keyOf(id)); } catch { return; }
    let all: SentMsg[] = [];
    try { const v: unknown = JSON.parse(raw ?? '[]'); all = Array.isArray(v) ? v.filter(valid) : []; } catch { /* not ours */ }
    const list = all.filter((e) => fresh(e, now)).map((e) => ({ ...e, text: keptText(e.text) }));
    if (!list.length) { forgetSent(id); continue; }
    if (list.length !== all.length || all.length > MAX_KEPT || list.some((e, i) => e.text !== all[i].text)) save(id, list, now);
    kept.push({ id, last: Math.max(...list.map((e) => e.sentAt)) });
  }
  kept.sort((a, b) => b.last - a.last).slice(MAX_SESSIONS).forEach((x) => forgetSent(x.id));
}

function save(sessionId: string, list: SentMsg[], now = Date.now()) {
  const kept = list.filter((e) => fresh(e, now)).slice(-MAX_KEPT);
  cache.set(sessionId, kept.length ? kept : NONE);
  try {
    if (kept.length) localStorage.setItem(keyOf(sessionId), JSON.stringify(kept));
    else localStorage.removeItem(keyOf(sessionId));
  } catch { /* storage blocked or full: this tab still shows them */ }
  notify(sessionId);
}

/**
 * Remembers a message that just went to Claude; it waits until it turns up in the transcript. It is kept as the server
 * typed it, without control characters (typeable): kept with them, it never matched the transcript and waited a day.
 */
export function addSent(sessionId: string, text: string, from: number, now = Date.now()): SentMsg {
  const e: SentMsg = { id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`, text: keptText(typeable(text)), sentAt: now, from };
  const before = sentList(sessionId);
  save(sessionId, [...before, e], now);
  // A session's first list: the others are tidied, so there are never more than MAX_SESSIONS of them.
  if (!before.length) sweepSent(now);
  return e;
}

/** Marks messages found in the transcript (id → place) as read. */
export function markRead(sessionId: string, found: ReadonlyMap<string, number>, now = Date.now()) {
  if (!found.size) return;
  const list = sentList(sessionId);
  if (!list.some((e) => e.n === undefined && found.has(e.id))) return;
  save(sessionId, list.map((e) => (e.n === undefined && found.has(e.id) ? { ...e, n: found.get(e.id), readAt: now } : e)), now);
}

/** Records the Ask AI question a message was put on the list as. */
export function setTracked(sessionId: string, id: string, qid: string) {
  save(sessionId, sentList(sessionId).map((e) => (e.id === id ? { ...e, qid } : e)));
}

/** Stops showing a waiting bubble (it doesn't take the message back from Claude). */
export function removeSent(sessionId: string, id: string) {
  save(sessionId, sentList(sessionId).filter((e) => e.id !== id));
}

// Other tabs and windows of this browser share the lists. They are tidied when CodeWorks opens, and every hour.
if (typeof window !== 'undefined') {
  sweepSent();
  setInterval(() => sweepSent(), 60 * 60_000);
  window.addEventListener('storage', (e) => {
    if (!e.key?.startsWith(PREFIX)) return;
    const sid = e.key.slice(PREFIX.length);
    cache.delete(sid);
    notify(sid);
  });
}

export function useSentList(sessionId: string): readonly SentMsg[] {
  return useSyncExternalStore((cb) => {
    let set = listeners.get(sessionId);
    if (!set) { set = new Set(); listeners.set(sessionId, set); }
    set.add(cb);
    return () => { set.delete(cb); };
  }, () => sentList(sessionId));
}

/** When the session started on what it is doing now: its last event when the window opened, then each change seen. */
export function useActivityStart(s: { id: string; activity: string; lastEventAt: number }, now = Date.now()): number {
  const seen = useRef<{ id: string; activity: string; at: number } | null>(null);
  if (!seen.current || seen.current.id !== s.id) seen.current = { id: s.id, activity: s.activity, at: s.lastEventAt > 0 ? Math.min(s.lastEventAt, now) : now };
  else if (seen.current.activity !== s.activity) seen.current = { id: s.id, activity: s.activity, at: now };
  return seen.current.at;
}
