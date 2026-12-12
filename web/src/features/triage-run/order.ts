import { forYou } from '../../lib/testRuns';
import type { SessionView } from '../../lib/types';
import { waitingSince } from '../../win/parts/statusLine';
import { sessionCleared, type WaitingItem } from '../../win/parts/waiting';

/**
 * The order of a Triage Run: everything waiting on the person, the longest wait first. One pure function builds
 * the list, from the lists Home's Needs you card shows (sessions stopped on a question or a permission, and the other
 * waiting items), so the walk shows what Home shows and nothing more. The list is built once when the walk starts and then
 * frozen: a card never changes under the person's cursor, and what arrives later is counted, not slipped in.
 */

export interface SessionStop {
  kind: 'session';
  /** Stable for this stop: the session and the moment it began waiting, so a NEW question from the same session is a new stop. */
  key: string;
  since: number;
  session: SessionView;
  /** Anything not clearly a question (`clearlyQuestion`): drawn with the permission frame and the longer lock. */
  permission: boolean;
}
export interface ItemStop {
  kind: 'item';
  key: string;
  since: number;
  item: WaitingItem;
  /** A console job asks for approval to act on a site: drawn like a permission. */
  permission: boolean;
}
export type Stop = SessionStop | ItemStop;

/**
 * The sessions Home lists as live (win/Shell.tsx `liveSessions`, tested equal in order.test.ts): not finished, and either with a
 * terminal here or active within the hour. Written out here so the feature does not import the whole shell.
 */
export const liveOnes = (sessions: readonly SessionView[], now = Date.now()): SessionView[] =>
  sessions.filter((s) => s.status !== 'done' && (s.tmux || now - s.lastEventAt < 3600_000));

/** needs.kind of a question Claude Code asked and CodeWorks read off the screen (server/src/services/sessions.ts ASK_SCREEN). */
const ASK_SCREEN = 'ask_screen';

/**
 * Is this wait CLEARLY a question (not a request for permission)? Only then is a card drawn as a question; everything else,
 * including a wait CodeWorks cannot name (a Notification's permission_prompt, the folder-trust question, a blocked background
 * session), is drawn as a permission, with the frame and the lock. Clearly a question: a request naming AskUserQuestion, a
 * message that names it, a question in the call running now (unless the message is an "Allow:"), an elicitation, a question
 * read off the screen.
 */
export function clearlyQuestion(v: Pick<SessionView, 'needs' | 'running'>): boolean {
  const n = v.needs;
  if (!n) return false;
  if (n.tool) return n.tool === 'AskUserQuestion';
  if (/^Allow: /.test(n.message ?? '')) return false; // an "Allow: …" is a permission, whatever else its words name
  if (/\bAskUserQuestion\b/.test(n.message ?? '')) return true;
  if (n.kind === 'elicitation' || n.kind === ASK_SCREEN) return true;
  return !!v.running?.question;
}

export const sessionStopKey = (v: Pick<SessionView, 'id' | 'since' | 'needs'>) => `session:${v.id}:${v.needs?.at ?? v.since}`;

/**
 * The stops, oldest wait first (ties: sessions before other items, then by key, so the order is the same every time).
 * Sessions: stopped on the person (`needs_input`), not hidden or a test session (the same `forYou` Home uses, so "Show
 * them" applies), not cleared from Needs you, and not on a box that can't be reached (nothing can be answered there).
 */
export function buildStops(sessions: readonly SessionView[], items: readonly WaitingItem[], cleared: Record<string, number>): Stop[] {
  const stopped = forYou(liveOnes(sessions))
    .filter((v) => v.status === 'needs_input' && !(v.host && v.hostDown) && !sessionCleared(v, cleared))
    .map((v): Stop => ({ kind: 'session', key: sessionStopKey(v), since: waitingSince(v), session: v, permission: !clearlyQuestion(v) }));
  const others = items.map((i): Stop => ({ kind: 'item', key: `item:${i.key}`, since: i.since, item: i, permission: i.kind === 'console' }));
  return [...stopped, ...others].sort((a, b) => a.since - b.since || Number(b.kind === 'session') - Number(a.kind === 'session') || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * Has this stop been dealt with (or overtaken) since the walk began? A session stop is: the session ended, no longer waits,
 * or waits for something NEW (its wait began later). An item stop: it was cleared in the walk (`cleared`, by stop key).
 */
export function resolved(stop: Stop, sessions: readonly SessionView[], cleared: ReadonlySet<string>): boolean {
  if (stop.kind === 'item') return cleared.has(stop.key);
  const live = sessions.find((v) => v.id === stop.session.id);
  return !live || live.status !== 'needs_input' || sessionStopKey(live) !== stop.key;
}

/** Waiting sessions that began waiting after the walk was frozen (counted at the end: "2 new"). */
export function arrivals(stops: readonly Stop[], sessions: readonly SessionView[], cleared: Record<string, number>): number {
  const known = new Set(stops.map((s) => s.key));
  return buildStops(sessions, [], cleared).filter((s) => !known.has(s.key)).length;
}

/** The next stop after `from` that still waits, else -1. */
export function nextOpen(stops: readonly Stop[], from: number, isDone: (s: Stop) => boolean): number {
  for (let i = from + 1; i < stops.length; i++) if (!isDone(stops[i])) return i;
  return -1;
}
