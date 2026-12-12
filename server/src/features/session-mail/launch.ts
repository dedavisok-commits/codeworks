import type { LaunchInput, LaunchPiece } from '../types.js';
import { profile } from '../../profile/index.js';
import { isAutomaticFolder } from '../../services/lastUsed.js';

/**
 * Session mail's launch part: Claude Code's `crossSessionInbound` setting, which decides what happens to a
 * note another session sends this one. Only `refuse` (no note gets in) is ever set. `accept` is never set: it would let
 * notes in where Claude Code's own default holds them (a session that bypasses permission prompts receiving from one
 * that doesn't). `hold` is not offered yet: nothing in CodeWorks can let a held note in (no Approve card, and accept is
 * never set); a value of `hold` saved or carried before reads as `refuse` (the stricter of the two left).
 * "Claude Code's default" sets nothing, and the launch is then exactly as before.
 *
 * The choice: the strictest of the New session row's value (parts['session-mail'] = { inbound }), what a restart carried and
 * the Settings default (refuse beats default), so no row, carry or old value can loosen what Settings says. A session
 * CodeWorks starts in one of the profile's automatic folders (sessions machines run) or in a helper's worktree under
 * .claude/worktrees/ (server/src/services/lastUsed.ts isAutomaticFolder) always gets `refuse`. It goes into the session's one settings file
 * (--settings), which Claude Code reads above the user's own settings, so it holds for the session's life; a change reaches
 * the session at its next start.
 */
export type Inbound = 'default' | 'refuse';
export const INBOUND: readonly Inbound[] = ['default', 'refuse'];

/** One of the profile's automatic folders (sessions machines run), or inside one, or a helper's worktree (isAutomaticFolder). */
export function automaticFolder(cwd: string | undefined): boolean {
  if (isAutomaticFolder(cwd)) return true;
  const c = (cwd ?? '').replace(/\/+$/, '');
  return !!c && profile().automaticFolders.some((f) => { const t = f.replace(/\/+$/, ''); return c === t || c.startsWith(`${t}/`); });
}

/** The value a part or carry names: `default`, `refuse`, or an old `hold` read as `refuse`. Anything else: null. */
export const inboundOf = (x: unknown): Inbound | null => {
  const v = x && typeof x === 'object' ? (x as { inbound?: unknown }).inbound : undefined;
  if (v === 'hold') return 'refuse';
  return typeof v === 'string' && (INBOUND as readonly string[]).includes(v) ? v as Inbound : null;
};

export function launch(input: LaunchInput, fallback: Inbound): LaunchPiece | null {
  if (automaticFolder(input.cwd)) return { settings: { crossSessionInbound: 'refuse' }, carry: { inbound: 'refuse', automatic: true } };
  const chosen = inboundOf(input.options);
  const carried = inboundOf(input.carried);
  // The strictest wins: refuse from any of the three is refuse.
  if (chosen === 'refuse' || carried === 'refuse' || fallback !== 'default') return { settings: { crossSessionInbound: 'refuse' }, carry: { inbound: 'refuse' } };
  // Claude Code's default: nothing in the launch; an explicit choice is carried.
  return chosen || carried ? { carry: { inbound: 'default' } } : null;
}
