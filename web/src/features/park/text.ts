/** Park the fleet's words, one place (the Help topic says the same). */
export const SPEND = 'This spends a turn of usage in every session it asks, and Bring back spends another. Nothing is cut off mid-command: a request goes in only when a session has finished its turn and nobody is typing in it.';

export const STATE_TEXT: Record<string, string> = {
  waiting: 'waiting for its turn', parked: 'parked', skipped: 'skipped', gone: 'ended before it answered', failed: 'failed', returning: 'coming back', back: 'brought back',
};
export const stateText = (s: string): string => STATE_TEXT[s] ?? s;

export function fileText(found: { bytes: number; at: number } | null | undefined): string {
  if (found === undefined) return '';
  if (found === null) return 'no handoff file found where it was asked to write it';
  const kb = found.bytes < 1024 ? `${found.bytes} bytes` : `${Math.round(found.bytes / 1024)} KB`;
  const at = new Date(found.at);
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  // The day too when it isn't today (the browser's own day), so a file from another day never reads as fresh.
  return `handoff file ${kb}, written ${at.toDateString() === new Date().toDateString() ? time : `${at.toLocaleDateString()} ${time}`}`;
}

/** What the sheet says for one session before the press. */
export function askNote(c: { repo: boolean; changed: number | null; commit: boolean; commitWhy: string | null; mates: string[] }): string {
  const changes = c.changed === null ? '' : c.changed === 0 ? 'No files changed. ' : `${c.changed} file${c.changed === 1 ? '' : 's'} changed. `;
  if (c.commit && c.changed) return `${changes}It will be asked to commit them on a branch of its own.`;
  if (c.commit) return `${changes}Only a handoff is asked for.`;
  return `${changes}${c.commitWhy ?? ''}`.trim();
}
