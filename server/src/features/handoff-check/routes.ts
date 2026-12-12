import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { sessionLocks } from '../../services/sessionLocks.js';
import { runningTmux } from '../../services/sessionTmux.js';
import { dialogOpen, inputBoxEmpty, sendText } from '../../services/submit.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import type { HandoffCheck, SessionView } from '../../lib/state.js';
import { checkOf, pendingFresh } from './hold.js';
import { fixMessage, MAX_FIXES } from './words.js';

/**
 * The cold-start check's routes (`/api/handoff-check...`, behind the login). Reading is open to any signed-in call. Clear anyway and
 * Ask Claude to fix it change what happens to a session, so they need the person's own browser (lib/personCheck.ts): a Claude
 * session cannot lift the hold on its own clear or send itself the fix prompt. Both name the file version the person saw (`mtime`
 * and `size`): if the file changed meanwhile the answer is 409 "the file changed, look again". Both are refused (409, with the
 * reason) once the handoff is no longer waiting to be cleared (failed, done, carried on, older than a day).
 */
const idOf = (x: unknown): string => (typeof x === 'string' && x.length > 0 && x.length <= 64 ? x : '');
const body = (req: { body?: unknown }): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  /** The session and its current check, or the refusal to send. */
  const target = (b: Record<string, unknown>): { error: number; text: string } | { v: SessionView; c: HandoffCheck } => {
    const v = ctx.sessions.get(idOf(b.session));
    const c = v ? checkOf(ctx, v) : null;
    if (!v?.handoff || !c) return { error: 404, text: 'There is no checked handoff in that session.' };
    if (!pendingFresh(v)) return { error: 409, text: 'That handoff is no longer waiting to be cleared (it was cleared, carried on, failed, or is more than a day old), so there is nothing to change.' };
    if (b.mtime !== c.mtime || b.size !== c.size) return { error: 409, text: 'The file changed since you looked at it. Look at what the check found now, then choose again.' };
    return { v, c };
  };

  app.get('/api/handoff-check', async (req, reply) => {
    const v = ctx.sessions.get(idOf((req.query as { session?: unknown }).session));
    if (!v?.handoff) return reply.code(404).send({ error: 'No handoff was asked for in that session.' });
    return { check: checkOf(ctx, v) };
  });

  app.post('/api/handoff-check/override', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can clear a held handoff, in CodeWorks. ${no}` });
    const t = target(body(req));
    if ('error' in t) return reply.code(t.error).send({ error: t.text });
    ctx.sessions.setHandoff(t.v.id, { ...t.v.handoff!, check: { ...t.c, override: true } });
    return { ok: true };
  });

  /**
   * Ask Claude to fix it: records the moment (so the fresh clear knows this prompt, and the turn it starts, are CodeWorks' own and not
   * the person carrying on) and types the message, built here from what the check found. Costs one turn.
   */
  app.post('/api/handoff-check/fix', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can ask for the fix, in CodeWorks. ${no}` });
    const t = target(body(req));
    if ('error' in t) return reply.code(t.error).send({ error: t.text });
    const { v, c } = t;
    if (boxOfView(v) || !v.tmux || c.blocks.length === 0) return reply.code(409).send({ error: 'There is nothing to ask this session to fix.' });
    const name = v.tmux;
    const term = await runningTmux(ctx, name);
    if (!term) return reply.code(409).send({ error: 'That session is not running in CodeWorks.' });
    if (v.status !== 'idle') return reply.code(409).send({ error: 'Claude is not idle right now (it is working or asking something). Try again when it has stopped.' });
    if (sessionLocks.has(name)) return reply.code(409).send({ error: 'CodeWorks is busy typing in this session. Try again in a moment.' });
    sessionLocks.add(name);
    // The screen first, as the fresh clear does: the owner's unsent words never go along with this message.
    let screen = '';
    try { screen = await term.screen(name); } catch { /* read below */ }
    if (dialogOpen(screen)) { sessionLocks.delete(name); return reply.code(409).send({ error: 'Claude has a question open in this session. Answer it first, then ask again.' }); }
    if (inputBoxEmpty(screen) !== true) { sessionLocks.delete(name); return reply.code(409).send({ error: "There are unsent words in Claude's input line (or it can't be seen). Send or clear them first, then ask again." }); }
    const at = Date.now();
    const fixAts = [...(c.fixAts ?? []), at].slice(-MAX_FIXES);
    ctx.sessions.setHandoff(v.id, { ...v.handoff!, check: { ...c, fixAts } });
    // Take back only this press, from the record as it is now (the file may have been checked again meanwhile).
    const undo = () => {
      const cur = ctx.sessions.get(v.id)?.handoff;
      if (cur?.check) ctx.sessions.setHandoff(v.id, { ...cur, check: { ...cur.check, fixAts: (cur.check.fixAts ?? []).filter((x) => x !== at) } });
    };
    try {
      const sent = await sendText(term, name, fixMessage(v.handoff!.file, c.blocks, c.warns), { submit: true, dismiss: false });
      if (!sent.ok || !sent.sent) {
        undo();
        return reply.code(409).send({ error: sent.ok ? "The message is in Claude's input line but didn't send. Look at the Terminal window." : sent.error });
      }
      return { ok: true };
    } catch (e) {
      undo();
      return reply.code(500).send({ error: (e as Error).message });
    } finally { sessionLocks.delete(name); }
  });
}
