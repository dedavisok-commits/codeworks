import { useLayoutEffect } from 'react';
import { create } from 'zustand';
import type { SessionView } from '../../lib/types';
import { useApp } from '../../store/app';
import { useNav } from '../nav';
import { useWorkbook } from '../workbook';
import { fmtTime } from './askClaude';

/**
 * Tabs that finished while the owner was on another one (the feature "Mark tabs that finished while you were away").
 *
 * Each device remembers, per session, the newest moment it had that session's tab in front (on the Sessions page). A
 * session that finished a turn, or got an Ask AI answer, after that moment gets a small check mark after its name
 * on its tab, and a line on Home › Running now, until its tab is in front again. Every time compared is the server's
 * own (when the turn ended, when the answer was recorded, the session's newest event), so a device whose clock is a
 * little off never marks the tab the owner is looking at.
 *
 * Only this device's browser keeps it (localStorage): another device keeps its own, and losing it only means no marks
 * until the next turn ends.
 */

export const SEEN_KEY = 'cw-tab-seen';
/** Most sessions remembered; the ones seen longest ago go first. */
export const MAX_SEEN = 400;

type Seen = Record<string, number>;

/** The newest moment this device knows of in a session (all on the server's clock). */
export function seenStamp(v: SessionView): number {
  return Math.max(v.since || 0, v.lastEventAt || 0, v.turnEndedAt ?? 0, v.answeredAt ?? 0);
}

export interface Unseen { kind: 'finished' | 'answered'; at: number }

/**
 * What happened in a session since its tab was last in front on this device, or null. Finished: Claude ended a turn and
 * is waiting for the next prompt (a session that has since started working again isn't marked). Answered: Ask Claude
 * recorded an answer, while it works or not. A session this device has never seen (`seenAt` undefined) has no mark, and
 * neither has one with no tmux (started outside CodeWorks, listed on Home › Running now): it can't be opened as a tab,
 * so nothing could ever clear its mark.
 */
export function unseen(v: SessionView | undefined, seenAt: number | undefined): Unseen | null {
  if (!v || !v.tmux || seenAt === undefined) return null;
  const finished = v.status === 'idle' && v.turnEndedAt !== undefined && v.turnEndedAt > seenAt ? v.turnEndedAt : 0;
  const answered = v.answeredAt !== undefined && v.answeredAt > seenAt ? v.answeredAt : 0;
  if (!finished && !answered) return null;
  return answered > finished ? { kind: 'answered', at: answered } : { kind: 'finished', at: finished };
}

/** The words for it, on the tab's tooltip and on Home › Running now. */
export function unseenText(u: Unseen, now = Date.now()): string {
  const when = fmtTime(u.at, now);
  return u.kind === 'finished' ? `Finished at ${when}, not looked at yet` : `Answered your Ask AI question at ${when}, not looked at yet`;
}

/**
 * The remembered moments after one look at the sessions: the session in front is seen up to its newest moment; one this
 * device hasn't met before is taken as seen as it is now (nothing that happened before is marked); an ended session is
 * forgotten (its tab closes; if it is resumed it starts afresh). A session missing from the list is kept: the list is
 * empty for a moment while CodeWorks connects. Null when nothing changed.
 */
export function nextSeen(seen: Seen, sessions: SessionView[], front: string | null): Seen | null {
  const out: Seen = { ...seen };
  let changed = false;
  for (const v of sessions) {
    const cur = seen[v.id];
    if (v.status === 'done') {
      if (cur !== undefined) { delete out[v.id]; changed = true; }
      continue;
    }
    if (cur === undefined || v.id === front) {
      const next = Math.max(cur ?? 0, seenStamp(v));
      if (next !== cur) { out[v.id] = next; changed = true; }
    }
  }
  const ids = Object.keys(out);
  if (ids.length > MAX_SEEN) {
    for (const id of ids.sort((a, b) => out[b] - out[a]).slice(MAX_SEEN)) delete out[id];
    changed = true;
  }
  return changed ? out : null;
}

function readStored(): Seen {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null') as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Seen = {};
    for (const [k, n] of Object.entries(v as Record<string, unknown>)) if (typeof n === 'number' && Number.isFinite(n)) out[k] = n;
    return out;
  } catch { return {}; }
}

/** Two copies (this window's and the one stored, which another CodeWorks window of this browser may have moved on). */
function newest(a: Seen, b: Seen): Seen {
  const out: Seen = { ...a };
  for (const [k, n] of Object.entries(b)) if (out[k] === undefined || n > out[k]) out[k] = n;
  return out;
}

export const useSeen = create<{ seen: Seen }>(() => ({ seen: readStored() }));

/** Read the stored copy again (tests start each case from a clean browser). */
export function reloadSeen() { useSeen.setState({ seen: readStored() }); }

/**
 * Another CodeWorks window of this browser stored its copy (the browser tells every other window, never the one that
 * wrote it): take its newer moments at once, so opening a tab there clears its mark here too. A cleared storage (key
 * null) leaves this window's copy as it is.
 */
export function onSeenStorage(e: Pick<StorageEvent, 'key'>) {
  if (e.key !== SEEN_KEY) return;
  const cur = useSeen.getState().seen;
  const next = newest(cur, readStored());
  if (JSON.stringify(next) !== JSON.stringify(cur)) useSeen.setState({ seen: next });
}
if (typeof window !== 'undefined') window.addEventListener('storage', onSeenStorage);

/**
 * The session whose tab is in front: the one the Sessions page shows (as the Workbook picks it), and only while the
 * main window is on the Sessions page.
 */
export function frontSession(page: string, sheets: Array<{ sessionId: string }>, active: string | null): string | null {
  if (page !== 'sessions') return null;
  return (sheets.find((x) => x.sessionId === active) ?? sheets[0])?.sessionId ?? null;
}

/**
 * Keeps this device's memory current. Main window only (Workbook), once. It runs before the screen is drawn, so the tab
 * just brought to the front never shows its mark for a moment.
 */
export function useUnseenTracker(on: boolean) {
  const sessions = useApp((a) => a.sessions);
  const page = useNav((n) => n.route.page);
  const sheets = useWorkbook((w) => w.sheets);
  const active = useWorkbook((w) => w.active);
  const front = frontSession(page, sheets, active);
  useLayoutEffect(() => {
    if (!on) return;
    const stored = readStored();
    const base = newest(useSeen.getState().seen, stored);
    const next = nextSeen(base, sessions, front) ?? base;
    const json = JSON.stringify(next);
    if (json !== JSON.stringify(useSeen.getState().seen)) useSeen.setState({ seen: next });
    if (json !== JSON.stringify(stored)) {
      try { localStorage.setItem(SEEN_KEY, json); } catch { /* storage blocked: this window still remembers until a reload */ }
    }
  }, [on, sessions, front]);
}

/** What a session has that wasn't looked at yet on this device, or null. */
export function useUnseen(v: SessionView | undefined): Unseen | null {
  const seenAt = useSeen((s) => (v ? s.seen[v.id] : undefined));
  return unseen(v, seenAt);
}
