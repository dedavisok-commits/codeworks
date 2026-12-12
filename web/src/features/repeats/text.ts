import type { Job, Run } from './useRepeats';

/** Plain-word helpers for the Repeats section. */

export const PRESETS: Array<{ label: string; schedule: string }> = [
  { label: 'Hourly', schedule: 'hourly' },
  { label: 'Daily at 6am', schedule: 'daily at 6am' },
  { label: 'Weekdays at 6am', schedule: 'weekdays at 6am' },
  { label: 'Weekly, Monday at 6am', schedule: 'weekly on monday at 6am' },
];

export const HONEST =
  'Each run opens a new Claude session in this project on the Main account, so it uses your plan\'s usage. Token counts are an estimate from the run\'s transcript. ' +
  'It is skipped, never queued, while another run is open, while the Hard fuel stop (if you turned it on) is over its ceiling, or while the account\'s 5-hour or weekly window is at or above the level you set. ' +
  'A level is only checked when the account reports that window: the preview says when it does not. ' +
  'A run never changes your files unless you write that in the message and pick a mode that allows it.';

export const STATUS_WORD: Record<Run['status'], string> = {
  running: 'Running now', done: 'Done', skipped: 'Skipped', stopped: 'Stopped at its limit', missed: 'Missed', failed: 'Failed',
};

export const when = (ms: number): string => new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
// Rounded to thousands first, so 999,500 and up reads 1.0M, never 1000k.
export const tokensText = (n: number | undefined): string => (n === undefined ? '' : Math.round(n / 1000) >= 1000 ? `${(n / 1_000_000).toFixed(1)}M tokens` : n >= 1000 ? `${Math.round(n / 1000)}k tokens` : `${n} tokens`);

/** The job's last run as one line: what happened, when, why and what it cost. */
export function lastRunLine(j: Pick<Job, 'runs'>): string {
  const r = j.runs[j.runs.length - 1];
  if (!r) return 'Has not run yet.';
  if (r.status === 'running' && r.reportedAt) return `Reported back, ${when(r.at)}; closing${r.tokens ? ` · about ${tokensText(r.tokens)} so far` : ''}`;
  const cost = r.tokens ? ` · about ${tokensText(r.tokens)}` : '';
  return `${STATUS_WORD[r.status]}, ${when(r.at)}${r.why ? `: ${r.why}` : ''}${cost}`;
}

/** The next run as one line. */
export function nextLine(j: Pick<Job, 'paused' | 'pausedWhy' | 'next'>): string {
  if (j.paused) return j.pausedWhy ? `Paused. ${j.pausedWhy}` : 'Paused.';
  return j.next.length ? `Next: ${when(j.next[0])}` : 'It does not come due again.';
}
