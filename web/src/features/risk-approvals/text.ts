import type { HoldView } from './types';

/** Plain words shared by the card, the settings card and Help. */
export const HONEST = 'A net against slips, not a wall: it reads the command text, so a script with another name, or a program named in a variable, is not caught.';

/** "3 min" or "45 s" left before a held command is refused. */
export function leftText(h: HoldView, now = Date.now()): string {
  const s = Math.max(0, Math.round((h.until - now) / 1000));
  return s >= 60 ? `${Math.ceil(s / 60)} min` : `${s} s`;
}

/** What happened to a finished hold, in one line. */
export function doneText(h: HoldView): string {
  if (h.state === 'allowed') return 'You approved it; it ran.';
  if (h.state === 'refused') return 'You refused it; it did not run.';
  if (h.state === 'expired') return 'Nobody approved it in time; it did not run.';
  if (h.state === 'abandoned') return 'Claude stopped waiting for it; it did not run.';
  return '';
}
