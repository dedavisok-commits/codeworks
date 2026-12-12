import { forYou } from '../../lib/testRuns';
import type { SessionView, StuckSign, StuckState } from '../../lib/types';

/**
 * "May be stuck" (server/src/services/stuck.ts): which sessions show a sign, and the words for the title bar and the tabs.
 * Pure: the alert (StuckAlerts.tsx) and the worksheet tabs (pages/Workbook.tsx) draw them.
 */

export interface StuckRow { session: SessionView; signs: StuckSign[] }

/**
 * The sessions to show, in the sessions list's order: still working (a session that has gone idle or is waiting for
 * the owner since the last look drops off at once; the exception is a stop sign on an idle session, one still at Claude Code's
 * first-run screens), and never CodeWorks' own test sessions.
 */
export function stuckRows(state: StuckState | null, sessions: SessionView[]): StuckRow[] {
  if (!state) return [];
  const out: StuckRow[] = [];
  for (const session of forYou(sessions)) {
    const signs = state.sessions[session.id];
    // A session still at the first-run screens before Claude Code's first hook sits idle with a stop sign (server stuck.ts).
    const atFirstRun = session.status === 'idle' && !!signs?.some((s) => s.kind === 'stop');
    if (signs?.length && (session.status === 'working' || atFirstRun) && !session.hostDown) out.push({ session, signs });
  }
  return out;
}

export const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** One sign with when it started, as the tooltip and the details say it. */
export const signLine = (s: StuckSign) => `${s.text} (since ${clock(s.since)})`;

/** The title bar button's words. */
export function alertText(rows: StuckRow[], label: (s: SessionView) => string): string {
  return rows.length === 1 ? `${label(rows[0].session)}: may be stuck` : `${rows.length} sessions may be stuck`;
}

/** The title bar button's tooltip: every session and what was seen. */
export function alertTitle(rows: StuckRow[], label: (s: SessionView) => string): string {
  return rows.map((r) => `${label(r.session)}: ${r.signs.map(signLine).join('; ')}`).join('\n');
}

/** What a worksheet tab's tooltip adds, and its mark's label: the first sign, and how many more. */
export function tabText(signs: StuckSign[] | undefined): string {
  if (!signs?.length) return '';
  return `May be stuck: ${signs[0].text}${signs.length > 1 ? ` (+${signs.length - 1} more)` : ''}`;
}
