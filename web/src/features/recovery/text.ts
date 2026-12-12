/** Recovery's words, one place (the Help topic says the same). */
export const WAS_TEXT: Record<string, string> = {
  working: 'was working', needs_input: 'was waiting for your answer', idle: 'was idle', failed: 'had a failed turn', unknown: 'unknown (not kept)',
};
export const wasText = (was: string): string => WAS_TEXT[was] ?? WAS_TEXT.unknown;

export function sizeText(bytes: number | null): string {
  if (bytes === null) return 'unknown';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
export const tokensText = (n: number | null): string => (n === null ? 'unknown' : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** The Conversation cell: "1.8 MB, about 90k tokens"; either half that the file does not say reads "unknown" on its own. */
export function conversationText(bytes: number | null, tokens: number | null): string {
  if (bytes === null && tokens === null) return 'size unknown';
  return `${bytes === null ? 'size unknown' : sizeText(bytes)}, ${tokens === null ? 'tokens unknown' : `about ${tokensText(tokens)} tokens`}`;
}

export function agoText(from: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - from) / 60_000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}

export const CAUSE_TEXT = { reboot: 'The server restarted, and these sessions were running in tmux (the program that keeps them alive) when it did.', tmux: 'tmux stopped listing these sessions. That is not always a crash: tmux itself may have been stopped by hand.' };
export const COST_NOTE = 'The total counts what each conversation would send again in its first request, taken from its last reply. The cache is probably cold after this long, so all of it is re-read once. It does not count the work Claude then does, and it is not turned into a percent of your plan, because nothing says how many tokens a plan holds.';

/** The most sessions one Resume starts (the server's recovery batch.ts MAX_BATCH refuses more). */
export const MAX_RESUME = 50;

/** What pressing Resume will do, said before it does it; `left` sessions stay on the list for the next Resume. */
export function willDo(names: string[], gapSeconds: number, left = 0): string {
  return `${names.length} session${names.length === 1 ? '' : 's'} will start, one after another${names.length > 1 ? `, about ${gapSeconds} seconds apart` : ''}: ${names.join(', ')}. Each is started again with the model, mode, folder and account it was launched with, and re-reads its whole conversation once, which uses some of your Claude usage. Press Stop at any time to end the rest.${left > 0 ? ` ${left} more stay${left === 1 ? 's' : ''} on the list: at most ${MAX_RESUME} start at a time, so press Resume again for ${left === 1 ? 'it' : 'them'} afterwards.` : ''}`;
}

/** "Main 40% (5-hour), claude2 12% (weekly)": each account's name as the owner set it; no reading says so. */
export function usageLine(usage: Array<{ name: string; window: '5-hour' | 'weekly' | null; percent: number | null }>): string {
  if (!usage.length) return 'no reading yet';
  return usage.map((u) => (u.percent === null || !u.window ? `${u.name} no reading yet` : `${u.name} ${u.percent}% (${u.window})`)).join(', ');
}
