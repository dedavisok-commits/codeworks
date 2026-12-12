import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { EDITOR_TOKEN } from '../config.js';
import { safeEqual } from '../lib/auth.js';
import { isLocalSocket } from '../app.js';
import { guardIngest } from './hooks.js';
import { hearing } from '../services/hearing.js';
import { callerRefusal } from '../services/bridgeCaller.js';
import { boxOfView, notOnBoxesMessage } from '../services/remote/sessionBox.js';
import { boxName } from '../lib/owner.js';
import { typeable } from '../services/submit.js';
import { PARTS, askAboutSelection, editorState, parseReport, type Part } from '../services/editorState.js';
import { callerCheckOf } from '../services/callerProcess.js';

/**
 * The Code window's editor and Claude (services/editorState.ts). The CodeWorks editor
 * extension posts its window's state to POST /api/editor/report and "Ask Claude about this" to POST /api/editor/ask,
 * both with the editor key (config.ts EDITOR_TOKEN), from this box only. The bridge mod's read-only editor_state tool
 * reads it through POST /api/mod/editor/state with the session's own key (services/sessionKeys.ts, checked by
 * guardIngest), for its own project only, and only when the call also comes from the claimed session's own processes
 * (services/callerProcess.ts: every session runs as the same user, so a key file can be read by another session). No route here sends anything
 * to the editor, and no reply carries CORS headers, so a web page can't read one.
 */

export const REPORT_BODY_LIMIT = 256 * 1024;
export const ASK_BODY_LIMIT = 32 * 1024;

/** Why an editor call is refused, or null: as hooks.ts ingestRefusal does it for the hook key, against the editor key. */
export function editorRefusal(req: { socket: { remoteAddress?: string }; headers: Record<string, unknown> }): 'not-local' | 'no-key' | 'wrong-key' | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  if (!isLocalSocket(req as any)) return 'not-local';
  // Requests relayed by Apache also arrive from 127.0.0.1; they always carry X-Forwarded-For.
  if (req.headers['x-forwarded-for'] !== undefined || req.headers['x-forwarded-host'] !== undefined) return 'not-local';
  const auth = String(req.headers.authorization ?? '');
  if (!auth.startsWith('Bearer ') || auth.length === 7) return 'no-key';
  return safeEqual(auth.slice(7), EDITOR_TOKEN) ? null : 'wrong-key';
}

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
export const NOT_RUNNING = "CodeWorks didn't start this session, or it isn't running on this box now, so it can't tell which project's Code window is yours. Nothing was read.";

export default async function editorRoutes(app: FastifyInstance, ctx: Ctx) {
  const state = editorState(ctx);
  const bodyOf = (req: FastifyRequest) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
  const fail = (reply: FastifyReply, e: unknown) => {
    const code = (e as { statusCode?: number }).statusCode;
    if (!code) throw e;
    return reply.code(code).send({ error: typeable((e as Error).message) });
  };

  // ---- the editor extension (the editor key) ---------------------------------------------------------------------------

  app.post('/api/editor/report', { bodyLimit: REPORT_BODY_LIMIT }, async (req, reply) => {
    if (editorRefusal(req)) return reply.code(401).send({ error: 'unauthorized' });
    try {
      state.report(parseReport(bodyOf(req)));
      return { ok: true };
    } catch (e) { return fail(reply, e); }
  });

  app.post('/api/editor/ask', { bodyLimit: ASK_BODY_LIMIT }, async (req, reply) => {
    if (editorRefusal(req)) return reply.code(401).send({ error: 'unauthorized' });
    try {
      const r = askAboutSelection(ctx, state, bodyOf(req));
      if (r.status !== 200) return reply.code(r.status).send({ error: r.message });
      return { ok: true, message: r.message };
    } catch (e) { return fail(reply, e); }
  });

  // ---- the bridge mod's editor_state (the hook key) --------------------------------------------------------------------

  const sessionIdOf = (b: Record<string, unknown>) => (typeof b.sessionId === 'string' ? b.sessionId.slice(0, 64) : '');
  // The session's own key, from this box only (as routes/askClaude.ts); then only a session CodeWorks started that runs
  // now, and only a call from its own processes, is heard and served.
  const allowed = (req: FastifyRequest) => guardIngest(ctx, req, 'bridge', sessionIdOf(bodyOf(req)));

  app.post('/api/mod/editor/state', async (req, reply) => {
    if (!allowed(req)) return reply.code(401).send({ error: 'unauthorized' });
    try {
      const b = bodyOf(req);
      const sid = sessionIdOf(b);
      const v = sid ? ctx.sessions.get(sid) : undefined;
      if (!v) throw httpError(404, "CodeWorks doesn't know this session, so it can't tell which project's Code window is yours. Nothing was read.");
      const box = boxOfView(v);
      if (box) throw httpError(409, `${notOnBoxesMessage(box)} The Code window runs on ${boxName()} itself, so nothing was read.`);
      if (callerRefusal(v)) throw httpError(403, NOT_RUNNING);
      // The call must come from this session's own processes (its tmux pane's, on this box).
      const notMine = await callerCheckOf(ctx.sessions)(req.raw, v);
      if (notMine) throw httpError(403, notMine);
      // Only now is it known that the session itself called: its bridge mod is heard.
      hearing(ctx).noteHeard('bridge', sid);
      let parts: Part[] = [...PARTS];
      if (b.parts !== undefined && b.parts !== null) {
        if (!Array.isArray(b.parts) || b.parts.some((p) => !PARTS.includes(p as Part))) throw httpError(400, `parts must be a list of ${PARTS.join(', ')}; nothing was read.`);
        if (b.parts.length) parts = PARTS.filter((p) => (b.parts as unknown[]).includes(p));
      }
      const scope = state.scopeOf(v);
      if (!scope) throw httpError(409, "This session's folder can't be found, so CodeWorks can't tell which Code window is yours. Nothing was read.");
      return { events: ctx.events.count(), ok: true, text: state.stateText(scope, parts) };
    } catch (e) { return fail(reply, e); }
  });
}
