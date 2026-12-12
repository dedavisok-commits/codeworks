/** The cold-start check's words, one place (the Help topic says the same). */
export const HONEST = 'Passing means the file has the right parts, not that what it says is true; "tests pass" is not checked.';

export function heldLine(blocks: string[]): string {
  return `Handoff written, but not cleared yet: ${blocks.join('; ')}.`;
}

/** A fresh handoff is still waiting to be cleared (the buttons only mean something then): not failed, done or carried on, and inside the day CodeWorks watches. */
export const WATCH_MS = 24 * 3600_000;
