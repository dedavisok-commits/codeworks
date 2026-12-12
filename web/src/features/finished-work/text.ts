/** The words of the Finished-work queue, in one place so the window, the Home card and the ribbon say the same thing. */

export const SPLIT_LINE = 'Needs you: Claude is blocked. Waiting On You: only you can do it. Finished work: Claude is finished, and nobody has looked.';

/** A card's age in whole units: "just now", "12 min", "5 h", "3 days". */
export function age(at: number, now: number): string {
  const m = Math.max(0, Math.floor((now - at) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

/** "just now" or "12 min ago", for a sentence like "Finished just now" (never "just now ago"). */
export const ago = (at: number, now: number): string => { const a = age(at, now); return a === 'just now' ? a : `${a} ago`; };
/** How long something has waited: "under a minute", "12 min". */
export const waited = (at: number, now: number): string => { const a = age(at, now); return a === 'just now' ? 'under a minute' : a; };

export const debtWords = (n: number) => `${n} finished ${n === 1 ? 'job' : 'jobs'} not looked at yet`;

/** Parking choices: how long, and the time that many ms ahead. */
export const PARK_CHOICES: Array<{ key: string; label: string; ms: number }> = [
  { key: 'day', label: 'Tomorrow', ms: 24 * 3600_000 },
  { key: 'three', label: 'In 3 days', ms: 3 * 24 * 3600_000 },
  { key: 'week', label: 'Next week', ms: 7 * 24 * 3600_000 },
  { key: 'month', label: 'Next month', ms: 30 * 24 * 3600_000 },
];

/** What the status of a session behind a card means for the buttons. */
export const sessionNote = (live: boolean | undefined, known: boolean): string =>
  !known ? 'Its session is no longer listed; resume it from Home to send a note.' : live ? '' : 'Its session has ended. A note sent back waits in Up next until you resume it.';
