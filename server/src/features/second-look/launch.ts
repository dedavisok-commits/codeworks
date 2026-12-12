import type { LaunchInput, LaunchPiece } from '../types.js';
import { DENY, isReviewId, reviewNote, REVIEW_ENV } from './notes.js';
import { readRecord, reviewDir } from './store.js';

/**
 * Its part of a launch. `parts` reaches a launch from POST /api/sessions too, so the value alone proves nothing: a piece is given
 * only when this review's private record (made by this feature's own start route) names exactly this session id as the reviewer.
 * A session that starts "its own reviewer" with a made-up value gets nothing (and a different id, so its report is refused as well).
 * The reviewer gets: deny rules on the edit tools, Bash and ExitPlanMode in every mode (a feature may narrow with permissions.deny),
 * read access to its one review folder, the note, and the environment mark the bridge looks for.
 */
export function launch(input: LaunchInput): LaunchPiece | null {
  const o = input.options as { review?: unknown } | undefined;
  if (!o || typeof o !== 'object' || !isReviewId(o.review)) return null;
  const rec = readRecord(o.review);
  if (!rec || rec.reviewerSession !== input.sessionId) return null;
  const dir = reviewDir(rec.id);
  return { settings: { permissions: { deny: DENY } }, promptNote: reviewNote(rec.id, dir), dirs: [{ path: dir, access: 'read' }], env: { [REVIEW_ENV]: rec.id } };
}
