import { useCallback, useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { CwEvent, SessionView } from '../../lib/types';
import { pageHidden } from './statusLine';

/**
 * Waiting On You: everything in the project that only the owner can do. Claude adds a task through the
 * bridge tool waiting_on_you_add (with its links, steps and the why); the window lists it as one line that folds open.
 * Done, Explain more and Ask go to Claude without typing anything: the server keeps the owner's "want" outside the project
 * (STATE_DIR/waiting-on-you, so no session can forge one) and hands it to the session after its next step, as Ask Claude
 * does. Rows from PLAN.md and running sessions' checklists whose Who line names the owner show too, read-only, with the same
 * buttons. Handle it for me (per row) has the item's session do it instead of the owner when it can, and Check the list (the
 * window's own button) has every item's session go through its items: close what's stale, do what it
 * can, make the rest complete. Refuse… turns an item down with his words on why or what to change:
 * it stays in the list, marked refused, until its session rewrites it as he asked or closes it with a one-line reason.
 * These types mirror the server's answers (server/src/services/waitingOnYou.ts).
 */

export type WonAction = 'done' | 'reopen' | 'explain' | 'ask' | 'handle' | 'refuse';
export type WonWantKind = 'explain' | 'ask' | 'done' | 'check' | 'handle' | 'refuse';
export interface WonWant {
  kind: WonWantKind;
  /** ask: the owner's words; done: a question of his that rode along with the Done; handle: his words that go with it; refuse: why he refused it. */
  text?: string;
  /** ask: he had also pressed Explain more. */
  explain?: boolean;
  /** explain or ask on a plan row: he had pressed Done first. */
  done?: boolean;
  /** The one session it goes to. */
  sessionId: string;
  at: number;
  /** First put in front of Claude (until then, Explain more and Ask… wait). */
  handedAt?: number;
  remindedAt?: number;
  idleRetryAt?: number;
  /** check, handle on a plan row: no longer found in its file since (it leaves the list after a minute). */
  missingAt?: number;
}
export interface WonThreadEntry {
  from: string; kind: 'explain' | 'ask' | 'done' | 'reopen' | 'answer' | 'update' | 'check' | 'handle' | 'refuse' | 'gone'; text: string; at: number;
  /** Claude's entries: the session that wrote it. */
  sessionId?: string;
}
export interface WonTask {
  id: string;
  title: string;
  details: string;
  urls: Array<{ url: string; label?: string }>;
  steps: string[];
  addedBy: { sessionId: string; tmux?: string };
  addedAt: number;
  updatedAt: number;
  status: 'open' | 'done';
  doneAt?: number;
  doneBy?: string;
  thread: WonThreadEntry[];
  want?: WonWant;
}
/** A PLAN.md item or a running session's checklist step whose Who line names the owner (read from the file, never stored). */
export interface WonPlanRow {
  id: string; source: 'plan' | 'step'; text: string; file: string;
  /** step: the session whose checklist it is. */
  sessionId?: string;
  /** Its place in the file's list (1 first). */
  n: number;
  /** Its When / How / Who / ETA lines ('' when it has none). */
  claude: { when: string; how: string; who: string; eta: string };
  /** The owner's asks and Claude's answers about it, oldest first ([] when none). */
  thread: WonThreadEntry[];
}
/** One session's part of the last Check the list: its items, whether it runs, how many are left, and when it was done. */
export interface WonCheckTo { sessionId: string; ids: string[]; reportedAt?: number; label: string; state: 'live' | 'quiet' | 'ended'; left: number }
/** The last Check the list (for a day): when, to which sessions, and the items it couldn't send or left out. */
export interface WonCheck { at: number; to: WonCheckTo[]; none: string[]; skipped: string[] }
/** A plan row a Check the list or Handle it for me took off the list in the last day (no longer open in its file). */
export interface WonGoneRow { id: string; title: string; file: string; source: 'plan' | 'step'; kind: 'check' | 'handle' | 'refuse'; at: number; sessionId: string; thread: WonThreadEntry[] }
/** GET /api/waiting-on-you?project=… (server/src/lib/waitingOnYouText.ts WonList; server/test/waitingOnYou.test.ts pins it). */
export interface WonState {
  project: string; tasks: WonTask[]; plan: WonPlanRow[]; wants: Record<string, WonWant>; hash: string;
  check?: WonCheck;
  /** Missing from an older server. */
  gone?: WonGoneRow[];
}
/** Where a button's message went: Claude there is listening ('live'), running but not heard lately ('quiet'), or not running. */
export interface WonSentTo { sessionId: string; label: string; state: 'live' | 'quiet' | 'ended' }
/**
 * What a button's POST answers (server/src/services/waitingOnYou.ts act): the task as it is now (or, for a plan row, its
 * want and thread), where the message went (`sentTo`; for Reopen only when a question the Done carried still goes) and
 * the server's own line for under the buttons (`note`, and only `note`: `text` is the name of the owner's own question
 * everywhere else, so an echoed item never shows as the server's words). A refusal is an HTTP error whose message the window shows.
 */
export interface WonActionReply {
  task?: WonTask;
  plan?: { id: string; want?: WonWant; thread: WonThreadEntry[] };
  sentTo?: WonSentTo;
  note?: string;
}

const enc = encodeURIComponent;
export const wonUrl = (project: string, hashOnly = false) => `/api/waiting-on-you?project=${enc(project)}${hashOnly ? '&hashOnly=1' : ''}`;
/** One button: Done, Reopen, Explain more, Ask's Send, Handle it for me or Refuse's Send, for task or plan row `id`, from the window of session `session`. */
export const wonAct = (project: string, session: string, id: string, action: WonAction, text?: string) =>
  api<WonActionReply>(`/api/waiting-on-you/${enc(id)}/${action}`, { body: { project, session, ...(action === 'ask' || action === 'refuse' ? { text } : {}) } });
/** What Check the list answers: the check as the window shows it, and the server's line for the top of the window. */
export interface WonCheckReply { check: WonCheck; note: string }
/** Check the list, from the window of session `session`. A refusal (nothing to check, no session running) is an HTTP error. */
export const wonCheck = (project: string, session: string) => api<WonCheckReply>('/api/waiting-on-you/check', { body: { project, session } });

/** The most an Ask or a refusal can hold (the server refuses more). */
export const ASK_MAX = 4000;
/** How often an open window checks for changes (as Future ideas does). */
export const WON_POLL_MS = 5000;

/* ---------------- pure helpers (waitingOnYou.test.ts) ---------------- */

/** The link to open for `u`, or null: only http and https addresses are ever made clickable. */
export function safeUrl(u: unknown): string | null {
  if (typeof u !== 'string') return null;
  try {
    const p = new URL(u.trim());
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : null;
  } catch { return null; }
}

export type TextPart = { text: string } | { url: string; text: string };
/** Punctuation that ends a sentence after an address, not part of it ("see https://x.com/a." or "(https://x.com)"). */
const TRAIL = /[.,;:!?'")\]}>]+$/;
/**
 * Plain text with its web addresses picked out, so they can be links. Only http:// and https:// addresses count; a
 * closing bracket stays in an address only when it opened one there (as in a Wikipedia link).
 */
export function splitLinks(text: string): TextPart[] {
  const out: TextPart[] = [];
  const re = /https?:\/\/[^\s<>"'`]+/gi;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let url = m[0];
    let tail = url.match(TRAIL)?.[0] ?? '';
    // Keep a ")" that closes a "(" inside the address.
    while (tail.startsWith(')') && (url.slice(0, url.length - tail.length).split('(').length - 1) > (url.slice(0, url.length - tail.length).split(')').length - 1)) {
      tail = tail.slice(1);
    }
    url = url.slice(0, url.length - tail.length);
    const href = safeUrl(url);
    if (!href || url.length < 10) continue;
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ url: href, text: url });
    last = m.index + url.length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

export type Block = { code: string } | { text: string };
/** Text split into plain paragraphs and fenced code blocks (```), as the Conversation window reads them. */
export function splitBlocks(text: string): Block[] {
  return text.split(/```[\w-]*\n?/).flatMap((p, i): Block[] => {
    if (i % 2 === 1) return [{ code: p.replace(/\n$/, '') }];
    const t = p.replace(/^\n+|\n+$/g, '');
    return t.trim() ? [{ text: t }] : [];
  });
}

/** The window's two task groups: open ones in the order Claude added them, done ones newest first. */
export function sortTasks(tasks: WonTask[]): { open: WonTask[]; done: WonTask[] } {
  const num = (t: WonTask) => Number(t.id.slice(1)) || 0;
  return {
    open: tasks.filter((t) => t.status !== 'done').sort((a, b) => a.addedAt - b.addedAt || num(a) - num(b)),
    done: tasks.filter((t) => t.status === 'done').sort((a, b) => (b.doneAt ?? b.updatedAt) - (a.doneAt ?? a.updatedAt) || num(b) - num(a)),
  };
}

/** When Claude last answered (its newest 'answer' or 'update' in the thread), 0 when it never has. */
export function lastAnswerAt(thread: WonThreadEntry[] | undefined): number {
  let at = 0;
  for (const e of thread ?? []) if (e.from === 'claude' && (e.kind === 'answer' || e.kind === 'update') && e.at > at) at = e.at;
  return at;
}

/**
 * The badge on a row: what the owner asked and is still waiting for, or that Claude answered since he last opened the row
 * (`seenAt`: when he last had it open here). '' for none.
 */
export function badgeOf(want: WonWant | undefined, thread: WonThreadEntry[] | undefined, seenAt: number, plan = false): string {
  if (want?.kind === 'explain') return 'Asked for more · waiting for Claude';
  if (want?.kind === 'ask') return 'Question sent · waiting for Claude';
  if (want?.kind === 'handle') return 'Handed to Claude · waiting for what it did';
  if (want?.kind === 'check') return 'Being checked by Claude';
  if (want?.kind === 'refuse') return 'Refused · Claude is reworking it';
  if (want?.kind === 'done' && plan) return 'Marked done · Claude is told to tick it';
  const answered = lastAnswerAt(thread);
  if (answered <= seenAt) return '';
  return needsYouAfterHandOver(thread) ? 'Claude says this needs you' : reworkedAfterRefusal(thread) ? 'Claude reworked it' : 'Claude answered';
}

/**
 * Whether Claude changed the task after the owner's refusal of it (it rewrote it the way he asked), with nothing of his
 * since: once he asks something else, Claude's next answer is just an answer.
 */
export function reworkedAfterRefusal(thread: WonThreadEntry[] | undefined): boolean {
  let mine = -1;
  (thread ?? []).forEach((e, i) => { if (e.from !== 'claude' && e.kind !== 'gone') mine = i; });
  const t = thread ?? [];
  return mine >= 0 && t[mine].kind === 'refuse' && t.slice(mine + 1).some((e) => e.from === 'claude' && e.kind === 'update');
}

/** Whether Claude's last word on a row came after the owner's Handle it for me, without closing it: it says why it needs him. */
export function needsYouAfterHandOver(thread: WonThreadEntry[] | undefined): boolean {
  let handed = -1;
  // Only when his latest hand-over or refusal is the hand-over (a refusal after it asks for something else).
  (thread ?? []).forEach((e, i) => { if (e.from !== 'claude' && (e.kind === 'handle' || e.kind === 'refuse')) handed = e.kind === 'handle' ? i : -1; });
  if (handed < 0) return false;
  const after = (thread ?? []).slice(handed + 1);
  return after.some((e) => e.from === 'claude' && e.kind === 'answer') && !after.some((e) => e.kind === 'done');
}

/** A badge that means Claude has something for the owner to read (green), rather than that it waits for Claude (amber). */
export const badgeIsNews = (badge: string) => badge === 'Claude answered' || badge === 'Claude says this needs you' || badge === 'Claude reworked it';

/**
 * Why Explain more and Ask… wait, or '' when they don't. The server keeps one request ("want") per task and a new one
 * replaces it, so while Claude hasn't been handed the last one (no `handedAt`), a second would quietly drop it: both
 * buttons wait until Claude has it. Explain more also stays greyed out while Claude owes an answer to an earlier one.
 * Done never waits: once it's done, a question still on its way doesn't matter. Refuse… never waits either: the server
 * joins his words to whatever still waits, so nothing is dropped.
 * `ended`: the session the request went to isn't running (wantEnded). Then nothing waits: it would wait for good, and
 * the server takes both presses (Ask joins the waiting words, Explain more moves the request, each to a running session
 * of the project), so the buttons are how the request gets out.
 */
export function heldBy(want: WonWant | undefined, ended = false): { explain: string; ask: string; handle: string; line: string } {
  const free = { explain: '', ask: '', handle: '', line: '' };
  if (!want) return free;
  // A check is list upkeep: any button takes its place (the server does the same).
  if (want.kind === 'check') return free;
  if (ended && want.kind === 'refuse') {
    return { ...free, line: "Your refusal waits for a session that isn't running. Refuse… or Ask… sends it on to a session of this project that runs." };
  }
  if (ended && want.kind !== 'done') {
    return { ...free, line: "Your last request waits for a session that isn't running. Explain more, Ask… or Handle it for me sends it on to a session of this project that runs." };
  }
  if (ended) return free;
  if (want.kind === 'handle') {
    const t = 'Already handed to Claude: waiting for what it did';
    return { ...free, explain: t, handle: t, line: want.handedAt ? 'Handed to Claude: what it did, or why it needs you, shows here when it comes. Ask… adds to it.' : 'Handed to Claude: waiting for Claude to pick it up. Ask… adds to it.' };
  }
  if (want.kind === 'refuse') {
    const t = 'You refused it: Claude is reworking it';
    return { ...free, explain: t, handle: t, line: want.handedAt ? 'Refused: Claude is rewriting it the way you asked, or closing it with why. Ask… or Refuse… adds to what you said.' : 'Refused: waiting for Claude to pick it up. Ask… or Refuse… adds to what you said.' };
  }
  const later = 'Explain more and Ask… open again once it has.';
  if (!want.handedAt) {
    if (want.kind === 'ask') {
      const t = 'Waiting for Claude to pick up your question first';
      return { ...free, explain: t, ask: t, line: `Your question is waiting for Claude to pick it up. ${later}` };
    }
    if (want.kind === 'explain') {
      return { ...free, explain: 'You already asked for more: waiting for Claude to answer', ask: 'Waiting for Claude to pick up your request for more first', line: `Already asked for more: waiting for Claude to pick it up. ${later}` };
    }
    const t = 'Waiting for Claude to pick up that it is done first';
    return { ...free, explain: t, ask: t, line: `Marked done: waiting for Claude to pick it up. ${later}` };
  }
  if (want.kind === 'explain') return { ...free, explain: 'You already asked for more: waiting for Claude to answer', line: 'Already asked for more: waiting for Claude.' };
  return free;
}

/**
 * Whether a thread entry's text shows under its line: the owner's own question or refusal, and Claude's answers and what it changed.
 * The server's text of every other entry ("the owner marked it done.", "Claude marked it done.") only repeats the line
 * above it, and the entries of the owner's buttons are never his own words, so they never show in «».
 */
export const entryShowsText = (e: Pick<WonThreadEntry, 'from' | 'kind'>) =>
  e.from !== 'claude' ? e.kind === 'ask' || e.kind === 'refuse' : e.kind === 'answer' || e.kind === 'update';

/** A session's short name, as its worksheet tab shows it (Shell.tsx sessionLabel), or what is known of it. */
export function labelOf(sessionId: string, tmux: string | undefined, sessions: SessionView[]): string {
  const s = sessions.find((x) => x.id === sessionId);
  if (s) return s.name && !/^cw-/.test(s.name) ? s.name : s.tmux ? s.tmux.replace(/^cw-/, '') : s.project || s.id.slice(0, 8);
  if (tmux) return tmux.replace(/^cw-/, '');
  return `session ${sessionId.slice(0, 8)}`;
}

/**
 * Whether the window's session can hear a message now: running in CodeWorks, not ended. A session whose last turn failed
 * (a usage limit, an API error) still runs, as the server counts it (services/bridgeCaller.ts callerRefusal).
 */
export const sessionRunning = (s: Pick<SessionView, 'tmux' | 'status'>) => !!s.tmux && s.status !== 'done';

/** Whether the session a request went to isn't running (it ended, or CodeWorks doesn't know it any more). */
export const wantEnded = (want: Pick<WonWant, 'sessionId'> | undefined, sessions: readonly Pick<SessionView, 'id' | 'tmux' | 'status'>[]) =>
  !!want && !sessions.some((s) => s.id === want.sessionId && sessionRunning(s));

/**
 * The line under the buttons after one of them: what was done and when Claude gets it. The server's own words (`note`)
 * are the line; only without them is it worked out, from where the reply says it went (`sentTo`) or, failing that, from
 * whether the window's session runs. Reopen tells Claude nothing, except a question the Done had carried (then `sentTo`).
 */
export function sentLine(action: WonAction, session: Pick<SessionView, 'tmux' | 'status' | 'id'>, reply: WonActionReply | null | undefined): string {
  const said = typeof reply?.note === 'string' && reply.note.trim() ? reply.note.trim() : '';
  if (said) return said;
  if (action === 'reopen') {
    // A question Claude hadn't been shown before the Done still goes (the reply then says where): never "isn't told".
    return reply?.sentTo ? `Reopened: it is back in your list. Your earlier question still goes to Claude in ${reply.sentTo.label}.`
      : 'Reopened: it is back in your list. Claude isn\'t told; use Ask… if you want to tell it why.';
  }
  if (action === 'handle') {
    const to = reply?.sentTo;
    return `Handed to Claude in ${to?.label || session.tmux || `session ${session.id.slice(0, 8)}`}. It does it itself if it can and marks it done, or says here why it needs you.`;
  }
  if (action === 'refuse') {
    const to = reply?.sentTo;
    return `Refusal sent to Claude in ${to?.label || session.tmux || `session ${session.id.slice(0, 8)}`}. It rewrites it the way you asked, or closes it with why.`;
  }
  const lead = action === 'done' ? 'Marked done.' : action === 'explain' ? 'Asked for a fuller explanation.' : 'Question sent.';
  const to = reply?.sentTo;
  const waits = to ? to.state === 'ended' : !sessionRunning(session);
  if (waits) return `${lead} That session isn't running: it will get it when it runs again.`;
  return `${lead} Sent to Claude in ${to?.label || session.tmux || `session ${session.id.slice(0, 8)}`}; it arrives at Claude's next step.`;
}

/**
 * The lines the window shows for the last Check the list: one per session it went to (how many items, and whether it
 * has reported back, is still going through them, or isn't running), then the items it couldn't send or left out.
 * `clock(at)` is how a time shows.
 */
export function checkLines(c: WonCheck, clock: (at: number) => string): Array<{ key: string; text: string; tone: 'ok' | 'wait' | 'warn' }> {
  const n = (k: number) => `${k} item${k === 1 ? '' : 's'}`;
  const out: Array<{ key: string; text: string; tone: 'ok' | 'wait' | 'warn' }> = c.to.map((t) => {
    const head = `${t.label}: ${n(t.ids.length)}`;
    if (t.reportedAt !== undefined) return { key: t.sessionId, text: `${head} · reported back ${clock(t.reportedAt)}`, tone: 'ok' };
    if (t.state === 'ended') return { key: t.sessionId, text: `${head} · ${n(t.left)} left, and that session isn't running: start a session in this project, then press Check the list again`, tone: 'warn' };
    const where = t.state === 'quiet' ? ', once Claude there checks in again' : '';
    return { key: t.sessionId, text: `${head} · going through them${where} (${t.left} left)`, tone: 'wait' };
  });
  if (c.skipped.length) out.push({ key: 'skipped', text: `${n(c.skipped.length)} left out: ${c.skipped.length === 1 ? 'it already waits' : 'they already wait'} for Claude's answer to your earlier request`, tone: 'wait' });
  if (c.none.length) out.push({ key: 'none', text: `${n(c.none.length)} not sent: no session of this project was running to take ${c.none.length === 1 ? 'it' : 'them'}. Start a session in this project, then press Check the list again`, tone: 'warn' });
  return out;
}

/** How long tasks Claude closed after Check the list, Handle it for me or a refusal stay in their own group at the top. */
export const CLOSED_SHOWN_MS = 24 * 3600_000;

/** Claude's newest answer on a row, its first line ('' when it has none). */
export function lastClaudeAnswer(thread: WonThreadEntry[] | undefined): string {
  const e = [...(thread ?? [])].reverse().find((x) => x.from === 'claude' && x.kind === 'answer');
  return e ? e.text.trim().split('\n')[0].trim() : '';
}

/**
 * The done tasks Claude closed in the last day after the owner's Check the list, Handle it for me or Refuse… (each with which), so
 * he sees what went and why without opening the Done group; `rest` is the Done group without them.
 */
export type ClosedAfter = 'check' | 'handle' | 'refuse';
export function closedByClaude(done: WonTask[], now: number): { closed: Array<{ task: WonTask; after: ClosedAfter }>; rest: WonTask[] } {
  const closed: Array<{ task: WonTask; after: ClosedAfter }> = [];
  const rest: WonTask[] = [];
  for (const t of done) {
    const asked = [...t.thread].reverse().find((e) => e.from !== 'claude' && (e.kind === 'check' || e.kind === 'handle' || e.kind === 'refuse'));
    const at = t.doneAt ?? t.updatedAt;
    if (t.doneBy === 'claude' && asked && asked.at <= at && now - at < CLOSED_SHOWN_MS) closed.push({ task: t, after: asked.kind as ClosedAfter });
    else rest.push(t);
  }
  return { closed, rest };
}

/** Whether every session the last check went to has reported back. */
export const checkDone = (c: WonCheck) => c.to.every((t) => t.reportedAt !== undefined);

/** The id of the newest Waiting On You event (`waiting_on_you_*`), 0 when there is none. */
export function lastWonEvent(events: CwEvent[]): number {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].kind.startsWith('waiting_on_you_')) return events[i].id;
  return 0;
}

/**
 * "Open this task" (a Task row in Home's Needs you): the project's Waiting On You window picks it up once, folds the
 * task open and scrolls to it, like the Design board's requests (boardRequests.ts).
 */
export interface WonFocus { project: string; tid: string; seq: number }
let focusSeq = 0;
export const useWonFocus = create<{ req: WonFocus | null; handled: number; open(project: string, tid: string): void; done(seq: number): void }>((set, get) => ({
  req: null,
  handled: 0,
  open: (project, tid) => set({ req: { project, tid, seq: ++focusSeq } }),
  done: (seq) => { if (seq > get().handled) set({ handled: seq }); },
}));

/* ---------------- what this browser remembers per project ---------------- */

const openKey = (project: string) => `cw-won-open:${project}`;
const seenKey = (project: string) => `cw-won-seen:${project}`;

/** The rows the owner left open (by task or plan id), so a reload shows them open again. */
export function readOpen(project: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(openKey(project)) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 500) : []);
  } catch { return new Set(); }
}
export function saveOpen(project: string, open: ReadonlySet<string>): void {
  try { localStorage.setItem(openKey(project), JSON.stringify([...open].slice(-500))); } catch { /* storage off: open rows just aren't remembered */ }
}
/**
 * What is typed in the Ask… and Refuse… boxes, by `ask:<id>` / `refuse:<id>`, so a reload or a restart of CodeWorks
 * (the page comes back) still has it. Kept until it is sent or emptied; at most 50, each at most ASK_MAX characters.
 */
const draftsKey = (project: string) => `cw-won-drafts:${project}`;
export function readDrafts(project: string): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(draftsKey(project)) ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1]).slice(-50).map(([k, t]) => [k, t.slice(0, ASK_MAX)]));
  } catch { return {}; }
}
export function saveDrafts(project: string, drafts: Record<string, string>): void {
  try {
    const keep = Object.entries(drafts).filter(([, t]) => t).slice(-50);
    if (keep.length) localStorage.setItem(draftsKey(project), JSON.stringify(Object.fromEntries(keep)));
    else localStorage.removeItem(draftsKey(project));
  } catch { /* storage off: drafts just aren't kept past a reload */ }
}
/** One box's text, read and written afresh, so two windows of one project never wipe each other's drafts. */
export function saveDraft(project: string, key: string, text: string): void {
  const { [key]: _old, ...rest } = readDrafts(project);
  saveDrafts(project, text ? { ...rest, [key]: text } : rest);
}

/** When the owner last had each row open here (its "Claude answered" badge goes once he opens it). */
export function readSeen(project: string): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(seenKey(project)) ?? '{}') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
  } catch { return {}; }
}
export function saveSeen(project: string, seen: Record<string, number>): void {
  try {
    const keep = Object.entries(seen).sort((a, b) => b[1] - a[1]).slice(0, 500);
    localStorage.setItem(seenKey(project), JSON.stringify(Object.fromEntries(keep)));
  } catch { /* storage off */ }
}

/* ---------------- the list ---------------- */

/**
 * The project's list: read when the window opens, again on every Waiting On You event (a task added, answered, done…),
 * and when the 5 s hash check finds it changed while the page shows. An answer that comes back after a newer read, or
 * for another project, is dropped.
 */
export function useWaitingOnYou(project: string) {
  const [state, setState] = useState<{ project: string; data: WonState | null; error: string }>({ project, data: null, error: '' });
  const lastEvent = useApp((a) => lastWonEvent(a.events));
  const seq = useRef(0);
  const shownHash = useRef<{ project: string; hash: string } | null>(null);
  const reload = useCallback(async (): Promise<WonState | null> => {
    const n = ++seq.current;
    try {
      const data = await api<WonState>(wonUrl(project));
      if (n === seq.current) { shownHash.current = { project, hash: data.hash }; setState({ project, data, error: '' }); }
      return data;
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ project, data: cur.project === project ? cur.data : null, error: (e as Error).message }));
      return null;
    }
  }, [project]);
  useEffect(() => { shownHash.current = null; void reload(); }, [reload, lastEvent]);
  useEffect(() => {
    const h = setInterval(() => {
      if (pageHidden()) return;
      const was = shownHash.current;
      if (!was || was.project !== project) { void reload(); return; }
      const n = seq.current;
      void api<{ hash: string }>(wonUrl(project, true)).then((r) => {
        if (n === seq.current && r && r.hash !== was.hash) void reload();
      }).catch(() => undefined);
    }, WON_POLL_MS);
    return () => clearInterval(h);
  }, [project, reload]);
  const mine = state.project === project;
  return { data: mine ? state.data : null, error: mine ? state.error : '', reload };
}
