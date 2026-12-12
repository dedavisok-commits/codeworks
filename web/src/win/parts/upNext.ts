import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import type { CwEvent } from '../../lib/types';
import { fmtTime } from './askClaude';
import { owner } from '../../lib/owner';
import { PROFILE } from '../../profile';

/**
 * Up next: the owner's job queue for one session. The server owns the list (server/src/services/upNext.ts, beside the
 * session's step checklist) and sends each job through the normal Send once the session is free; these types mirror it.
 */

export type UpNextStatus = 'waiting' | 'sending' | 'sent' | 'failed';
export type UpNextWait = { kind: 'time'; at: number } | { kind: 'reset'; at: number };
export interface UpNextJob {
  id: string; text: string; addedAt: number; editedAt?: number; status: UpNextStatus; paused: boolean;
  wait?: UpNextWait; sentAt?: number; error?: string;
  /** A sent job: when its turn began, and when it really ended (the bridge's end-of-turn report). */
  turnAt?: number; endedAt?: number;
  /** Paused by CodeWorks: 'ended', the session ended (or was resumed) while it waited. */
  pausedWhy?: 'ended' | 'parked'; goAt?: number;
}
export type HoldCode =
  | 'not-running'
  | 'failed'
  | 'paused'
  | 'ended'
  | 'time'
  | 'reset'
  | 'handed-off'
  | 'not-heard'
  | 'new-session'
  | 'working'
  | 'question'
  | 'turn-open'
  | 'just-sent'
  | 'typed'
  | 'checklist'
  | 'checklist-owner'
  | 'unsent-text'
  | 'no-input'
  | 'busy'
  | 'turn-failed'
  | 'fuel';
/**
 * `text`: the checklist step that waits on the owner (checklist-owner), what CodeWorks can't hear (not-heard), what it hasn't
 * heard yet from a new session (new-session), or the handoff's stage (handed-off: asked, written, continued). `since`:
 * when the turn still open began (turn-open), and `until` there: when it counts as ended if nothing more comes from the
 * session (a Stop has come, but no end-of-turn report).
 */
export interface Hold { code: HoldCode; until?: number; count?: number; job?: string; text?: string; since?: number }
/** GET /api/sessions/:id/up-next. `list` null: no list for this session (reason says why). */
export interface UpNextList { list: UpNextJob[] | null; reason?: 'other-box' | 'not-codeworks'; hold: Hold | null; fiveHourReset: number | null; noFiveHour?: boolean }
/** What the window asks a job to wait for: nothing, a time, or the 5-hour reset (the server fills in when). */
export type WaitChoice = null | { kind: 'time'; at: number } | { kind: 'reset' };

const listPath = (sessionId: string) => `/api/sessions/${encodeURIComponent(sessionId)}/up-next`;
const jobPath = (sessionId: string, jid: string, what = '') => `${listPath(sessionId)}/${encodeURIComponent(jid)}${what ? `/${what}` : ''}`;
type One = { job: UpNextJob };
export const jobAdd = (sessionId: string, text: string, wait: WaitChoice) => api<One>(listPath(sessionId), { body: { text, wait } });
export const jobEdit = (sessionId: string, jid: string, text: string, wait: WaitChoice) => api<One>(jobPath(sessionId, jid), { method: 'PUT', body: { text, wait } });
export const jobMove = (sessionId: string, jid: string, to: number) => api<One>(jobPath(sessionId, jid, 'move'), { body: { to } });
export const jobPause = (sessionId: string, jid: string, paused: boolean) => api<One>(jobPath(sessionId, jid, 'pause'), { body: { paused } });
export const jobRetry = (sessionId: string, jid: string) => api<One>(jobPath(sessionId, jid, 'retry'), { body: {} });
export const jobDelete = (sessionId: string, jid: string) => api<{ ok: boolean }>(jobPath(sessionId, jid), { method: 'DELETE' });

/** Typing in the Conversation window's message box: tell the server, at most every 15 s per session, so Up next waits. */
const told = new Map<string, number>();
export const TYPING_EVERY_MS = 15_000;
export function noteTyping(sessionId: string, now = Date.now()): boolean {
  if (!sessionId || now - (told.get(sessionId) ?? -Infinity) < TYPING_EVERY_MS) return false;
  told.set(sessionId, now);
  void api(`/api/sessions/${encodeURIComponent(sessionId)}/typing`, { body: {} }).catch(() => undefined);
  return true;
}

/** The id of this session's newest Up next event (`upnext_*`), 0 when there is none. */
export function lastUpNextEvent(events: CwEvent[], sessionId: string): number {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.session_id === sessionId && e.kind.startsWith('upnext_')) return e.id;
  }
  return 0;
}

/** The session's queue: loaded on mount, on each Up next event of the session, and every 5 s (the wait reasons change). */
export function useUpNext(sessionId: string) {
  const [state, setState] = useState<{ id: string; data: UpNextList | null; error: string }>({ id: sessionId, data: null, error: '' });
  const lastEvent = useApp((a) => lastUpNextEvent(a.events, sessionId));
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const data = await api<UpNextList>(listPath(sessionId));
      if (n === seq.current) setState({ id: sessionId, data, error: '' });
    } catch (e) {
      if (n === seq.current) setState((cur) => ({ id: sessionId, data: cur.id === sessionId ? cur.data : null, error: (e as Error).message }));
    }
  }, [sessionId]);
  useEffect(() => { void reload(); }, [reload, lastEvent]);
  useEffect(() => {
    const h = setInterval(() => void reload(), 5_000);
    return () => clearInterval(h);
  }, [reload]);
  const mine = state.id === sessionId;
  return { data: mine ? state.data : null, error: mine ? state.error : '', reload };
}

/* ---------------- pure helpers (upNext.test.ts) ---------------- */

/** The window's two groups: the jobs still to go, in the order they go, and the sent ones (newest first). */
export function splitJobs(list: UpNextJob[]): { toGo: UpNextJob[]; sent: UpNextJob[] } {
  return {
    toGo: list.filter((j) => j.status !== 'sent'),
    sent: list.filter((j) => j.status === 'sent').sort((a, b) => (b.sentAt ?? 0) - (a.sentAt ?? 0)),
  };
}

/** Why CodeWorks paused a job itself, in plain words, or '' when the owner paused it (or it isn't paused). */
export function pausedText(j: Pick<UpNextJob, 'paused' | 'pausedWhy'>): string {
  if (!j.paused) return '';
  if (j.pausedWhy === 'parked') return 'Held by Park the fleet. Press Resume to let it go.';
  return j.pausedWhy === 'ended' ? 'Paused: the session ended. Press Resume to send it once the session runs.' : '';
}

/** What a job waits for, in a few words ("Waits until 6:00 PM"), or '' for none. */
export function waitText(w: UpNextWait | undefined, now = Date.now()): string {
  if (!w) return '';
  return w.kind === 'time' ? `Waits until ${fmtTime(w.at, now)}` : `Waits for the 5-hour limit to reset (${fmtTime(w.at, now)})`;
}

/** Why the next job isn't going, in plain words; null when nothing is in the way. */
export function holdText(hold: Hold | null, now = Date.now()): string | null {
  if (!hold) return null;
  // an older server's name for the checklist hold (profile legacyOwnerFields) reads as the current one
  const h: Hold = PROFILE.legacyOwnerFields && (hold.code as string) === PROFILE.legacyOwnerFields.holdCode ? { ...hold, code: 'checklist-owner' } : hold;
  const at = (ms?: number) => (ms ? fmtTime(ms, now) : '');
  switch (h.code) {
    case 'not-running': return "This session isn't running. Jobs wait here and go when it runs again.";
    case 'failed': return `${h.job ?? 'A job'} didn't send. Try it again or delete it; nothing else goes until then.`;
    case 'paused': return 'Every job left is paused.';
    case 'ended': return 'The session ended, so its jobs were paused: none goes into a later Resume by itself. Press Resume on a job to send it once the session runs.';
    case 'time': return `${h.job ?? 'The next job'} waits until ${at(h.until)}.`;
    case 'reset': return `${h.job ?? 'The next job'} waits for your 5-hour limit to reset (goes after ${at(h.until)}).`;
    case 'turn-failed': return `${h.job ?? 'The next job'} waits: Claude's last turn ended with an error, so it would likely fail the same way. Send something yourself when it's fixed; the jobs carry on after that.`;
    case 'fuel': return `${h.job ?? 'The next job'} waits: over budget. ${h.text ?? 'A usage ceiling you set was reached.'}${h.until ? ` It goes after ${at(h.until)}, when the window resets, or sooner if you raise the ceiling.` : ' It goes when you raise the ceiling.'}`;
    case 'handed-off': return h.text === 'continued'
      ? "Handed off: this session's work carries on in the new session, so nothing more is typed here by itself."
      : `Handed off: start the new session first. This session ${h.text === 'asked' ? 'was asked for its handoff' : 'has written its handoff'}, so its jobs wait; they move to the new session when you start it from the handoff.`;
    case 'not-heard': return `Waiting: CodeWorks can't hear this session properly${h.text ? ` (${h.text.replace(/\.$/, '')})` : ''}, so it can't tell when its turn ends. Jobs go once it hears it again (see Settings › Claude Code hooks).`;
    case 'new-session': return `Waiting to hear from this new session: CodeWorks hasn't heard ${h.text ?? 'its hooks and its bridge'} since it started, so it can't yet tell when a turn ends.`;
    case 'working': return "Waiting for Claude's turn to end.";
    case 'question': return 'Waiting: Claude is asking you something. Answer it first.';
    case 'turn-open': {
      // "at 2:02 PM" today, "on Oct 15 at 10:00 AM" on another day (fmtTime adds the date then).
      const began = h.since ? ` that began ${((s) => (s.includes(', ') ? `on ${s.replace(', ', ' at ')}` : `at ${s}`))(at(h.since))}` : '';
      const quiet = h.until ? ` (Claude has stopped: that minute is up at ${at(h.until)})` : '';
      return `Waiting for Claude's turn to end: CodeWorks hasn't seen the end of the turn${began}. A turn ends with the bridge's end-of-turn report, or a minute after Claude stops with nothing more from the session${quiet}. If it looks stuck, send Claude a message yourself (the end of that turn counts), or restart or resume the session.`;
    }
    case 'just-sent': return `Waiting for the job just sent to finish${h.until ? ` (at most until ${at(h.until)}, then only once Claude isn't working)` : ''}.`;
    case 'typed': return `Waiting: you typed in this session in the last minute (goes after ${at(h.until)} at the earliest).`;
    case 'checklist': return `Waiting: the step checklist has ${h.count ?? 'some'} unticked step${h.count === 1 ? '' : 's'}.`;
    case 'checklist-owner': return `Waiting on you: the checklist step "${h.text ?? '…'}" is yours (Who: ${owner()}), and Claude can't tick it. Do it and tell Claude in the Conversation window; once Claude ticks it, the jobs go.`;
    case 'unsent-text': return "Waiting: there's unsent text in Claude's input line (Terminal window). Send or clear it there.";
    case 'no-input': return "Waiting: Claude's input line isn't showing in the terminal.";
    case 'busy': return 'CodeWorks is typing in this session right now.';
  }
}

/** A datetime-local field's value for a time (the browser's time zone), and back; NaN for an empty or bad field. */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export function fromLocalInput(s: string): number { return s ? new Date(s).getTime() : NaN; }
