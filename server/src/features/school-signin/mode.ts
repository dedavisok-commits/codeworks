import type { LoginMode } from '../../services/claudeLogin.js';
import { SCHOOL_SIGNIN_ASSUMPTIONS } from './assumptions.js';

export type ModeAnswer = { mode: LoginMode } | { status: 400 | 403; error: string };

/**
 * Which sign-in POST /api/claude-login/start may run, from the body's `mode` (routes/setup.ts). It only ever adds:
 * - no `mode` at all: the Claude account sign-in, exactly as before this feature;
 * - `'claudeai'`: the same, always;
 * - `'console'`: the Anthropic Console sign-in, only while the School sign-in path (the Education switch) is on and the
 *   assumption in assumptions.ts allows it; otherwise refused with 403, so a switched-off feature never runs it;
 * - anything else (another word, a different case, a number, null): refused with 400. Never free text to the program.
 * A feature that isn't loaded counts as off (featureOn answers false), so this fails closed.
 */
export function signInModeFor(raw: unknown, schoolOn: boolean): ModeAnswer {
  if (raw === undefined || raw === 'claudeai') return { mode: 'claudeai' };
  if (raw === 'console') {
    if (schoolOn && SCHOOL_SIGNIN_ASSUMPTIONS.consoleChoice) return { mode: 'console' };
    return { status: 403, error: 'The Anthropic Console sign-in is part of the School sign-in path, which is turned off here. Sign in with a Claude account instead.' };
  }
  return { status: 400, error: 'Pick Claude account or Anthropic Console account.' };
}
