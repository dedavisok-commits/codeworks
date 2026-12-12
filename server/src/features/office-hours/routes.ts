import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { isUuid } from '../../services/transcripts.js';
import { gatherPieces, sessionProblem } from './gather.js';
import { PARTS, PART_TITLES, buildPage, partCounts, type Part } from './page.js';

/**
 * The office-hours packet's one route (behind the login; a POST, so the CSRF token too). It only reads: nothing is stored and
 * nothing is sent anywhere; the browser copies or downloads the page itself.
 *
 * POST /api/office-hours { session, words?, parts?, tz? }  ->  { text, cut, counts, titles }   (tz: the browser's time zone)
 *
 * For a session CodeWorks knows, in a project folder the work journal's gate accepts.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
/** A time zone name the browser sent (Intl's), when this server knows it. */
const validZone = (tz: string) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };

export default async function officeHoursRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  app.post('/api/office-hours', async (req) => {
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    if (typeof b.session !== 'string' || !isUuid(b.session)) throw bad(400, 'session must be a session id');
    const v = ctx.sessions.get(b.session);
    if (!v) throw bad(404, 'No packet for that session');
    const why = sessionProblem(ctx, v);
    if (why) throw bad(400, why);
    if (b.words !== undefined && typeof b.words !== 'string') throw bad(400, 'words must be text');
    // The page's own masking does the only cut (redactThenCut).
    // At most about 20,000 characters are looked at (cut at a line's end: the page shows far less after masking).
    // (One line longer than that is cut plainly: masking hides any line over 1,000 characters whole.)
    const cutAt = typeof b.words === 'string' && b.words.length > 20_000 ? b.words.lastIndexOf('\n', 20_000) : -1;
    const words = typeof b.words === 'string' ? (b.words.length > 20_000 ? b.words.slice(0, cutAt > 0 ? cutAt : 20_000) : b.words) : '';
    const tz = typeof b.tz === 'string' && b.tz.length <= 64 && validZone(b.tz) ? b.tz : undefined;
    let parts: Part[] = [...PARTS];
    if (b.parts !== undefined) {
      if (!Array.isArray(b.parts) || b.parts.some((x) => !(PARTS as readonly unknown[]).includes(x))) throw bad(400, `parts can only name ${PARTS.join(', ')}`);
      parts = PARTS.filter((x) => (b.parts as unknown[]).includes(x));
    }
    const pieces = await gatherPieces(ctx, v);
    const page = buildPage(pieces, words, parts, tz);
    return { ...page, counts: partCounts(pieces, words), titles: PART_TITLES };
  });
}
