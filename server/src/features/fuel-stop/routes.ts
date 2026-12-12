import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { fuelFor } from './fuel.js';
import type { AccountId } from './state.js';

/**
 * The Hard fuel stop's routes. Window routes (`/api/fuel-stop...`, behind the login): the status, and the two changes a
 * session must never make for itself, setting a ceiling and raising one; both need the person's own browser
 * (lib/personCheck.ts: login, CSRF token, Apache's stamp, not from a Claude session's programs). Bridge route
 * (`POST /api/mod/fuel-stop/check`, the loader adds the hook-key and running-session checks): the mod asks at each prompt
 * and after tool calls, and is told ok, a note, a block or a stop.
 */
const body = (req: { body?: unknown }): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});
const account = (x: unknown): AccountId | null => (x === '1' || x === '2' ? x : null);
const percent = (x: unknown): number | null | undefined => (x === null ? null : typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 100 ? x : undefined);

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const fuel = () => fuelFor(ctx);

  app.get('/api/fuel-stop', async (req) => {
    const s = (req.query as { session?: unknown }).session;
    return fuel().status(typeof s === 'string' && s.length <= 64 ? s : undefined);
  });

  /** Set a ceiling: { scope: 'account', account, value } (1 to 100, or null for none) or { scope: 'session', sessionId, value }. */
  app.post('/api/fuel-stop/ceiling', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can change a ceiling, in CodeWorks. ${no}` });
    const b = body(req);
    const value = percent(b.value);
    if (value === undefined) return reply.code(400).send({ error: 'A ceiling is a whole number from 1 to 100, or null for none.' });
    if (b.scope === 'account') {
      const a = account(b.account);
      if (!a) return reply.code(400).send({ error: 'Name the account: "1" (Main) or "2".' });
      fuel().setAccountCeiling(a, value);
    } else if (b.scope === 'session') {
      const id = typeof b.sessionId === 'string' ? b.sessionId : '';
      if (!id || id.length > 64 || !ctx.sessions.get(id)) return reply.code(404).send({ error: "That session isn't running here." });
      fuel().setSessionCeiling(id, value);
    } else return reply.code(400).send({ error: 'The scope is "account" or "session".' });
    return fuel().status(typeof b.sessionId === 'string' ? b.sessionId : undefined);
  });

  /** Raise: { scope, account | sessionId, mode: 'step' (ten more points) | 'lift' (no stop until the window resets) }. */
  app.post('/api/fuel-stop/raise', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can raise a ceiling, in CodeWorks. ${no}` });
    const b = body(req);
    const mode = b.mode === 'lift' ? 'lift' : b.mode === 'step' ? 'step' : null;
    if (!mode) return reply.code(400).send({ error: 'The mode is "step" or "lift".' });
    let said: string;
    if (b.scope === 'account') {
      const a = account(b.account);
      if (!a) return reply.code(400).send({ error: 'Name the account: "1" (Main) or "2".' });
      said = fuel().raise('account', { account: a }, mode);
    } else if (b.scope === 'session') {
      const id = typeof b.sessionId === 'string' ? b.sessionId : '';
      if (!id || id.length > 64 || !ctx.sessions.get(id)) return reply.code(404).send({ error: "That session isn't running here." });
      said = fuel().raise('session', { sessionId: id }, mode);
    } else return reply.code(400).send({ error: 'The scope is "account" or "session".' });
    return { said, ...fuel().status(typeof b.sessionId === 'string' ? b.sessionId : undefined) };
  });

  /** The bridge mod's question: { sessionId, phase: 'prompt' | 'tool' | 'stop' } → { action: 'ok' } or { action: 'note' | 'block' | 'stop', text }. */
  app.post('/api/mod/fuel-stop/check', async (req) => {
    const b = body(req);
    const id = typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '';
    try { return fuel().check(id, b.phase === 'prompt' ? 'prompt' : b.phase === 'stop' ? 'stop' : 'tool'); } catch { return { action: 'ok' }; }
  });
}
