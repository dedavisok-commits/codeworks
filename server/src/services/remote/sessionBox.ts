import { BOX_ID } from './boxes.js';

/**
 * Which box a session runs on, for the code that would otherwise open a path from that session on this server's own disk
 * A box session's folder, its checklist, the files Claude sent and every path in its log are
 * paths on the box: opening the same path here would show (or overwrite) whatever this server happens to have there, often
 * an unrelated project with the same folder name. Until the file layer for boxes exists (second pass, step 2a), those
 * readers refuse box sessions with NOT_ON_BOXES_YET instead.
 */

/** The session's box id, or undefined for a session on this server. SessionView.host is optional (absent: this server). */
export function boxOfView(v: unknown): string | undefined {
  const h = v && typeof v === 'object' ? (v as { host?: unknown }).host : undefined;
  return typeof h === 'string' && h !== '' ? h : undefined;
}

/** The words every refusal uses, so the windows can say the same thing everywhere. */
export function notOnBoxesMessage(box?: string): string {
  // The id is checked before it goes into text a window shows (it came from Settings, but this is cheap).
  const where = box && BOX_ID.test(box) ? ` (this session runs on ${box})` : '';
  return `Not available for sessions on other boxes yet${where}.`;
}

export const NOT_ON_BOXES_YET = notOnBoxesMessage();

/** A 409 error with that message, for routes that throw (Fastify sends statusCode and message). */
export function notOnBoxes(box?: string): Error & { statusCode: number } {
  return Object.assign(new Error(notOnBoxesMessage(box)), { statusCode: 409 });
}
