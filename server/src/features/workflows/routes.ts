import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import type { FeatureHandle } from '../types.js';
import { personRefusal } from '../../lib/personCheck.js';
import { answerFor, handsOff } from './service.js';

/**
 * GET /api/workflows?session=<id>  (behind the login) a session's running workflows (from the Stop events' list of background
 * work), the goal set with /goal (from the session's log), and the saved workflows of its project and account. It only reads:
 * nothing is paused, stopped or started, and no saved workflow is ever run.
 */
export async function routes(app: FastifyInstance, ctx: Ctx, _f: FeatureHandle): Promise<void> {
  app.get('/api/workflows', async (req, reply) => {
    // Person-only, and a "can't tell" is a refusal (lib/personCheck.ts): what this lists (a goal's text, a workflow's description,
    // a folder's saved workflows) goes to the person's browser, never to a Claude session's call, even one holding a valid login.
    const refused = await personRefusal(ctx, req);
    if (refused) return reply.code(403).send({ error: `Only you can see this. ${refused}` });
    const q = req.query as { session?: unknown };
    if (typeof q.session !== 'string' || !q.session || q.session.length > 80) return reply.code(400).send({ error: 'session must be a session id' });
    // The automatic desks and CodeWorks' own test sessions are refused before anything is read.
    const hands = handsOff(ctx, q.session);
    if (hands === 'desk') return reply.code(403).send({ error: 'That session is one of the automatic desks, which only their own project looks after.' });
    if (hands) return reply.code(403).send({ error: "That is one of CodeWorks' own test sessions, which are left out." });
    return await answerFor(ctx, q.session);
  });
}
