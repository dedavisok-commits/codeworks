import type { HearingKey, HearingState, SessionHearing } from '../../lib/types';

/**
 * "Can CodeWorks hear Claude?" in words (server/src/services/hearing.ts works it out): the title bar's alert, its
 * pop-up, the Settings › Claude Code hooks rows and each session's "hooks heard … · bridge …" line.
 */

/** A clock time the way the rest of CodeWorks writes it ("2:05 PM"). */
export const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** The title bar's alert, or null when CodeWorks hears Claude fine. */
export function alertText(h: HearingState | null, at: (t: number) => string = clock): string | null {
  if (!h || h.ok || !h.problems.length) return null;
  const more = h.problems.length > 1 ? ` (+${h.problems.length - 1} more)` : '';
  return `CodeWorks can't hear Claude: ${h.problems[0].text}${more}${h.since ? ` since ${at(h.since)}` : ''} · Fix in Settings`;
}

/**
 * The alert's pop-up: every problem, and how to fix it. Refused calls are counted for CodeWorks as a whole, never for a
 * session (without the key, the session a call names is only its own word), so no session is named. `_name` is what
 * named them once; it is no longer used.
 */
export function alertDetail(h: HearingState, _name?: (id: string) => string): string {
  const lines = h.problems.map((p) => `• ${p.text.charAt(0).toUpperCase()}${p.text.slice(1)}`);
  lines.push('Settings › Claude Code hooks › Reinstall puts the hooks and keys right. A session that started with a wrong key keeps it until it is restarted.');
  return lines.join('\n');
}

/** How long ago, in short words: "4 s ago", "3 min ago", "2 h ago". */
export function ago(t: number, now: number): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  return `${Math.floor(s / 3600)} h ago`;
}

/** A session's line: "hooks heard 4 s ago · bridge 12 s ago" (or "not heard yet" for either). */
export function heardLine(h: SessionHearing, now: number): string {
  const hooks = h.hookAt ? `hooks heard ${ago(h.hookAt, now)}` : 'hooks not heard yet';
  const bridge = h.bridgeAt ? `bridge ${ago(h.bridgeAt, now)}` : 'bridge not heard yet';
  return `${hooks} · ${bridge}`;
}

/** A key's state in Settings › Claude Code hooks. */
export function keyWords(k: HearingKey | 'none'): { text: string; good: boolean } {
  switch (k) {
    case 'match': return { text: "Matches CodeWorks' key", good: true };
    case 'wrong': return { text: "Doesn't match CodeWorks' key", good: false };
    case 'missing': return { text: 'Missing', good: false };
    case 'unreadable': return { text: "Can't be read", good: false };
    default: return { text: 'Not used', good: true };
  }
}

/** True for what the server sent as the hearing state (an older server, or a stand-in, may send something else). */
export function isHearing(v: unknown): v is HearingState {
  const o = v as HearingState | null;
  return !!o && typeof o === 'object' && typeof o.ok === 'boolean' && Array.isArray(o.problems) && !!o.refused && typeof o.refused === 'object';
}
