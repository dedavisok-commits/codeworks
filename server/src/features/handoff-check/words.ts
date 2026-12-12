/**
 * The opening words of the message "Ask Claude to fix it" types (routes.ts /api/handoff-check/fix). One constant, so the fresh clear
 * (services/handoffFresh.ts carriedOn) can tell this very prompt from the person carrying on: only a prompt that starts with these
 * words and arrives within FIX_WINDOW_MS after a press is excused, and the one Stop that ends its turn.
 */
export const FIX_START = 'CodeWorks check of your handoff file:';
/** How long after a press a prompt with those words counts as that press's. */
export const FIX_WINDOW_MS = 5 * 60_000;
/** The most presses remembered on a record. */
export const MAX_FIXES = 5;

/** The message typed into the session: what the check found, and a plain request to fix the file in place. */
export function fixMessage(file: string, blocks: string[], warns: string[]): string {
  const f = file.replace(/[\u0000-\u001f\u007f-\u009f`]/g, '');
  return [
    `${FIX_START} \`${f}\` is not ready for a fresh start. It found:`,
    ...blocks.map((b) => `- ${b}`),
    ...warns.map((w) => `- (worth a look) ${w}`),
    '',
    'Please fix the file in place so a session that remembers nothing could carry on from it: the goal, what is done and in progress, and the next steps as a checklist. Then stop: do not clear this session.',
  ].join('\n');
}
