import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import type { LaunchInfo } from '../../services/sessions.js';
import { inboundOf } from './launch.js';
import { mailOf } from './mail.js';

/**
 * Session mail routes.
 *
 * POST /api/session-mail/list   { session } → { inbound, automatic, messages }: the session's mail, sent and received,
 *                               newest first, and the inbound choice it was started with ('default' when none was set).
 *
 * Person-only (lib/personCheck.ts personRefusal, which also refuses a Claude session's own programs): a message's first
 * line is one session's text for another, so no session reads another's mail through CodeWorks. A POST, so never without
 * the login's CSRF token. Nothing here sends, approves or refuses a message.
 */

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;

export default async function sessionMailRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const person = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const no = await personRefusal(ctx, req);
    if (!no) return true;
    await reply.code(403).send({ error: `Only you can read session mail, from its strip or the Status & helpers window. ${no}` });
    return false;
  };

  app.post('/api/session-mail/list', async (req, reply) => {
    if (!(await person(req, reply))) return reply;
    const sid = bodyOf(req).session;
    const v = typeof sid === 'string' ? ctx.sessions.get(sid.slice(0, 64)) : undefined;
    if (!v) throw httpError(404, 'CodeWorks does not know that session.');
    const carry = (v as typeof v & { launch?: LaunchInfo }).launch?.parts?.['session-mail']?.carry;
    return {
      inbound: inboundOf(carry) ?? 'default',
      automatic: !!(carry && typeof carry === 'object' && (carry as { automatic?: unknown }).automatic === true),
      messages: mailOf(ctx, v.id),
    };
  });
}
