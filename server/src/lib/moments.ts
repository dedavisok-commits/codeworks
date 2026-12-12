/**
 * Which message was in force at a moment: the one match that Rewind, Replay and Blame all need ("what was Claude asked to
 * do when this file changed, this commit was made, this restore point was taken?"). One answer, so the three agree.
 *
 * The messages are a session's messages as the transcript gives them (oldest first, each with `ts` in milliseconds and a
 * `role`). Only the owner's own messages count as moments: Claude's replies and notices never start one. When a message
 * has no `role`, it counts.
 */
export interface MomentMessage {
  ts: number;
  role?: string;
}

export interface MomentOptions {
  /**
   * A moment recorded just before the message it belongs to (a restore point is taken as the prompt is sent, and the log
   * writes the prompt a moment later) still matches that message when it is no more than this many milliseconds early.
   * Default 0: exact.
   */
  skewMs?: number;
}

/**
 * The index (in `messages`) of the owner's latest message sent at or before `at` (milliseconds), or -1 when there is none
 * (the moment is before the first message, or `at` is not a time). Messages are not assumed to be in order; of two sent at
 * the same time the later one in the list wins.
 */
export function momentFor(messages: ReadonlyArray<MomentMessage>, at: number, opts: MomentOptions = {}): number {
  if (!Number.isFinite(at)) return -1;
  const limit = at + Math.max(0, opts.skewMs ?? 0);
  let best = -1;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== undefined && m.role !== 'user') continue;
    if (!Number.isFinite(m.ts) || m.ts > limit) continue;
    if (best < 0 || m.ts >= messages[best].ts) best = i;
  }
  return best;
}
