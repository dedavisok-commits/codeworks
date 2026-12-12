import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { useNav } from '../nav';
import { useWorkbook } from '../workbook';
import { SCREEN } from '../screens/protocol';
import type { CwEvent } from '../../lib/types';

/**
 * Ask Claude: the owner's own list of questions for a session's Claude. The server owns the
 * list (server/src/services/askClaude.ts, beside the session's step checklist); these types mirror it.
 */

export type AskClaudeStatus = 'open' | 'helper' | 'answered' | 'accepted';
/** Why the question is open: first asked, Dig deeper, or Edit & resubmit. */
export type AskClaudeWant = 'ask' | 'deeper' | 'reworded';
export interface AskClaudeAnswer { text: string; at: number; round: number; /** the wording it answered */ question: string; /** found by a background helper */ helper: boolean }
export interface AskClaudeQuestion {
  id: string; text: string; askedAt: number; status: AskClaudeStatus;
  round: number; want: AskClaudeWant; roundAt: number; previousText?: string;
  handedAt?: number; remindedAt?: number; idleRetryAt?: number; helperAt?: number;
  /** oldest first */ answers: AskClaudeAnswer[]; acceptedAt?: number;
  /** when the owner last had its answer in front of him here (Home's Needs you lists answers newer than this) */ seenAt?: number;
}
/** GET /api/sessions/:id/ask-claude. `list` null: CodeWorks didn't start this session, so it has no list. */
export interface AskClaudeList { list: AskClaudeQuestion[] | null; /** the bridge called in the last minute */ connected: boolean; reason?: string }

const askPath = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/ask-claude`;
const qPath = (sessionId: string, qid: string, what: string) => `${askPath(sessionId)}/${encodeURIComponent(qid)}/${what}`;
type One = { question: AskClaudeQuestion };
export const askAdd = (sessionId: string, text: string) => api<One>(askPath(sessionId), { body: { text } });
export const askAccept = (sessionId: string, qid: string) => api<One>(qPath(sessionId, qid, 'accept'), { body: {} });
export const askDeeper = (sessionId: string, qid: string) => api<One>(qPath(sessionId, qid, 'deeper'), { body: {} });
export const askResubmit = (sessionId: string, qid: string, text: string) => api<One>(qPath(sessionId, qid, 'resubmit'), { body: { text } });
export const askSeen = (sessionId: string, ids: string[]) => api<{ marked: number }>(`${askPath(sessionId)}/seen`, { body: { ids } });

/** Fired in this browser when something here changed what Home's Needs you holds (this window marking answers seen). */
export const WAITING_CHANGED = 'cw-waiting';

/** The answered questions whose newest answer came after their seen mark (as the server's answerUnseen decides). */
export function unseenAnswers(list: AskClaudeQuestion[] | null | undefined): AskClaudeQuestion[] {
  if (!Array.isArray(list)) return [];
  return list.filter((q) => q.status === 'answered' && q.answers.length > 0 && (q.seenAt ?? -1) < q.answers[q.answers.length - 1].at);
}

/**
 * Whether `el` is laid out on the page: still in it, and neither it nor anything around it is display:none, `hidden` or
 * visibility:hidden. The Sessions page stays mounted, hidden, while Home or another page is in front (Shell.tsx), so a
 * window in it is in the page without being on screen.
 */
export function laidOut(el: Element | null | undefined): boolean {
  if (!el || !el.isConnected) return false;
  if (getComputedStyle(el).visibility === 'hidden') return false;
  for (let e: Element | null = el; e; e = e.parentElement) {
    if ((e as HTMLElement).hidden || getComputedStyle(e).display === 'none') return false;
  }
  return true;
}

/**
 * The Ask AI window marks the answers it shows as seen, so Home's Needs you stops listing them: only while the window
 * is really in front of the owner, once per answer (a newer answer is marked again when it comes). In front means the page
 * is showing (not a background browser tab), in the main window the Sessions page is the one open (it stays mounted
 * behind Home and the other pages; an extra screen has no other pages), this window's session is the worksheet showing,
 * and the window itself is laid out (`root`, its outermost element). It never accepts anything.
 */
export function useMarkSeen(sessionId: string, list: AskClaudeQuestion[] | null | undefined, root: RefObject<HTMLElement | null>): void {
  const sent = useRef(new Set<string>());
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
  const onSessions = useNav((n) => SCREEN !== 1 || n.route.page === 'sessions');
  const showing = useWorkbook((w) => (w.sheets.find((x) => x.sessionId === w.active) ?? w.sheets[0])?.sessionId === sessionId);
  // Coming into view without any of the above changing (a hidden window shown again): check again.
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const h = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', h);
    return () => document.removeEventListener('visibilitychange', h);
  }, []);
  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setShown((n) => n + 1); });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);
  useEffect(() => {
    if (!visible || !onSessions || !showing || !laidOut(root.current)) return;
    const fresh = unseenAnswers(list).filter((q) => !sent.current.has(`${sessionId}:${q.id}@${q.answers[q.answers.length - 1].at}`));
    if (!fresh.length) return;
    for (const q of fresh) sent.current.add(`${sessionId}:${q.id}@${q.answers[q.answers.length - 1].at}`);
    void askSeen(sessionId, fresh.map((q) => q.id))
      .then(() => { window.dispatchEvent(new Event(WAITING_CHANGED)); })
      .catch(() => { for (const q of fresh) sent.current.delete(`${sessionId}:${q.id}@${q.answers[q.answers.length - 1].at}`); });
  }, [sessionId, list, visible, onSessions, showing, shown, root]);
}

/** The id of this session's newest Ask AI event (`ask_claude_*`), 0 when there is none. */
export function lastAskEvent(events: CwEvent[], sessionId: string): number {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.session_id === sessionId && e.kind.startsWith('ask_claude_')) return e.id;
  }
  return 0;
}

/**
 * The session's question list: loaded on mount, again whenever an Ask AI event of this session arrives (asked,
 * handed over, answered…), and every 20 s with `poll` (the Ask AI window; the Conversation window's notes need only
 * the events). An answer that comes back after a newer request was sent is dropped.
 */
export function useAskClaude(sessionId: string, { poll = true }: { poll?: boolean } = {}) {
  const [state, setState] = useState<{ id: string; data: AskClaudeList | null; error: string }>({ id: sessionId, data: null, error: '' });
  const lastEvent = useApp((a) => lastAskEvent(a.events, sessionId));
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const data = await api<AskClaudeList>(askPath(sessionId));
      if (n === seq.current) setState({ id: sessionId, data, error: '' });
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ id: sessionId, data: cur.id === sessionId ? cur.data : null, error: (e as Error).message }));
    }
  }, [sessionId]);
  useEffect(() => { void reload(); }, [reload, lastEvent]);
  useEffect(() => {
    if (!poll) return;
    const h = setInterval(() => void reload(), 20_000);
    return () => clearInterval(h);
  }, [reload, poll]);
  // After /clear the worksheet follows the new session id: never show the previous id's list under it.
  const mine = state.id === sessionId;
  return { data: mine ? state.data : null, error: mine ? state.error : '', reload };
}

/* ---------------- pure helpers (askClaude.test.ts) ---------------- */

/** One line: whitespace folded, cut at n characters with "…". */
export const short = (s: string, n: number) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** "10:42 AM" today, "Oct 11, 3:05 PM" on another day (the browser's time zone). */
export function fmtTime(ms: number, now = Date.now()): string {
  const d = new Date(ms), n = new Date(now);
  // Newer ICU puts a narrow no-break space before AM/PM: a plain space reads (and matches) the same everywhere.
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\u202f/g, ' ');
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay ? time : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
}

/** The answer shown under the question (the newest, once answered or accepted) and the earlier ones folded below it. */
export function splitAnswers(q: AskClaudeQuestion): { current?: AskClaudeAnswer; earlier: AskClaudeAnswer[] } {
  if ((q.status === 'answered' || q.status === 'accepted') && q.answers.length) return { current: q.answers[q.answers.length - 1], earlier: q.answers.slice(0, -1) };
  return { earlier: q.answers.slice() };
}

/** The window's two groups: questions still in play (newest asked first) and accepted ones (newest accepted first). */
export function sortForWindow(list: AskClaudeQuestion[]): { active: AskClaudeQuestion[]; accepted: AskClaudeQuestion[] } {
  const num = (q: AskClaudeQuestion) => Number(q.id.slice(1)) || 0;
  const active = list.filter((q) => q.status !== 'accepted').sort((a, b) => b.askedAt - a.askedAt || num(b) - num(a));
  const accepted = list.filter((q) => q.status === 'accepted').sort((a, b) => (b.acceptedAt ?? b.askedAt) - (a.acceptedAt ?? a.askedAt) || num(b) - num(a));
  return { active, accepted };
}

/** Where an open question stands with Claude (empty once it has an answer). */
export function statusLine(q: AskClaudeQuestion, now = Date.now()): string {
  if (q.status !== 'open' && q.status !== 'helper') return '';
  const where = q.status === 'helper' ? `Being looked into by a helper since ${fmtTime(q.helperAt ?? q.roundAt, now)}`
    : q.handedAt ? `Handed to Claude at ${fmtTime(q.handedAt, now)}` : "Waiting for Claude's next step";
  const again = q.round <= 1 ? '' : q.want === 'deeper' ? `You asked for more detail at ${fmtTime(q.roundAt, now)}`
    : q.want === 'reworded' ? `You reworded it at ${fmtTime(q.roundAt, now)}` : '';
  return again ? `${where} · ${again}` : where;
}

/** One Conversation-window note per answer that came in. */
export interface AskNote { key: string; ts: number; qid: string; /** the wording answered */ question: string; helper: boolean }

export function answerNotes(list: AskClaudeQuestion[] | null): AskNote[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((q) => (q.answers ?? []).map((a, k) => ({ key: `${q.id}:${k + 1}`, ts: a.at, qid: q.id, question: a.question, helper: a.helper })))
    .sort((a, b) => a.ts - b.ts);
}

export type ConversationRow<M> = { kind: 'msg'; msg: M; /** its index among the messages */ i: number } | { kind: 'note'; note: AskNote };

/**
 * The conversation with the notes in time order: a note goes just before the first message newer than it (or last).
 * Notes older than the first message belong to an earlier conversation (before /clear) and are left out, as are all
 * of them while there are no messages.
 */
export function interleaveNotes<M extends { ts: number }>(msgs: M[], notes: AskNote[]): Array<ConversationRow<M>> {
  if (!msgs.length) return [];
  const due = notes.filter((n) => n.ts >= msgs[0].ts).sort((a, b) => a.ts - b.ts);
  const rows: Array<ConversationRow<M>> = [];
  let k = 0;
  msgs.forEach((msg, i) => {
    while (k < due.length && due[k].ts < msg.ts) rows.push({ kind: 'note', note: due[k++] });
    rows.push({ kind: 'msg', msg, i });
  });
  while (k < due.length) rows.push({ kind: 'note', note: due[k++] });
  return rows;
}

/** A prompt CodeWorks typed to hand Ask AI questions to an idle session ("[Ask AI] ..."; "[Ask Claude] ..." in
 *  transcripts from before the window was renamed): not the owner's words, so the conversation shows it as a short note
 *  instead of a bubble in his name. Null for anything else. */
export function askHandover(text: string): string | null {
  const m = /^\[Ask (?:AI|Claude)\]( Reminder:)?/.exec(text);
  if (!m) return null;
  return m[1] ? 'Ask AI reminded Claude of your question.' : 'Ask AI handed your question to Claude.';
}
