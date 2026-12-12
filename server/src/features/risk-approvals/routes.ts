import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import type { FeatureHandle } from '../types.js';
import { CLASS_INFO, RISK_CLASSES, isHeld, type RiskSettings } from './classes.js';
import { holdsFor } from './holds.js';

/**
 * Risk-tiered approvals' routes. Window routes (behind the login): the held commands of a session (or all of them), and the
 * person's answer; both also need lib/personCheck.ts (the person's own browser through Apache or the clean edition's
 * door, never a Claude session's programs): a word typed into the session's own terminal, or a call its programs make,
 * can't approve anything.
 *
 * Bridge routes (the loader adds the hook-key and running-session check): `hold` before a command in a dangerous class,
 * and `wait`, held up to 25 s. They never let anything run on their own: only the person's answer does.
 */
export async function riskRoutes(app: FastifyInstance, ctx: Ctx, f: FeatureHandle<RiskSettings>): Promise<void> {
  const b = (req: { body: unknown }) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const person = async (req: FastifyRequest) => {
    const why = await personRefusal(ctx, req);
    if (why) throw Object.assign(new Error(`Only you can answer this, from your own browser: ${why}`), { statusCode: 403 });
  };

  /**
   * The held commands: `?session=<id>` for one session's card, none for every one. With the classes, for the window. Person-only,
   * like the answer: each hold carries the raw command (`shown`, unmasked so nothing can hide in a masked region), which goes
   * only to the person's own browser, never to a session's programs.
   */
  app.get('/api/risk-approvals', async (req) => {
    await person(req);
    const q = (req.query ?? {}) as Record<string, unknown>;
    const session = typeof q.session === 'string' && q.session ? q.session : undefined;
    return {
      holds: holdsFor(ctx).list(session),
      classes: RISK_CLASSES.map((c) => ({ ...CLASS_INFO[c], on: isHeld(c, f.settings()), switchable: c !== 'unreadable' })),
      waitMinutes: f.settings().waitMinutes,
    };
  });

  /** The person's answer: `{ id, answer: 'approve' | 'refuse', typed, hash }` (hash: the card's, for the command it showed). */
  app.post('/api/risk-approvals/answer', async (req, reply) => {
    await person(req);
    const { id, answer, typed, hash } = b(req);
    const r = holdsFor(ctx).answer(id, answer, typed, hash);
    if (!r.ok) return reply.code(r.status).send({ error: r.error });
    return { hold: r.hold };
  });

  app.post('/api/mod/risk-approvals/hold', async (req) => {
    const { sessionId, command, classes } = b(req);
    return holdsFor(ctx).hold(String(sessionId), command, classes, f.settings());
  });

  app.post('/api/mod/risk-approvals/wait', async (req) => {
    const { sessionId, holdId, command } = b(req);
    return { ...(await holdsFor(ctx).wait(sessionId, holdId, command)), holdId };
  });
}
