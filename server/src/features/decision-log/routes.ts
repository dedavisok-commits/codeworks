import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { boxOfView, notOnBoxes } from '../../services/remote/sessionBox.js';
import fs from 'node:fs';
import { redact } from '../../services/stepDetail.js';
import { MAX_REPLACES, cleanInput, cleanQuestion, keepDecision, standingMatches } from './store.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * Decision log: the two routes behind the "Keep as decision" button. Each takes the session the answered question belongs
 * to, and works in that session's own PROJECT folder (docs/decisions there, even when the session runs in a folder inside it;
 * never a folder session, never a box). The same gates as the other project
 * routes: the login, Sessions.folderOf and startWhy (the folder locks). Nothing here sends or changes an answer.
 * Keeping a decision is the owner's own act (it records the owner's answer, and its timeline event says so), so /keep runs
 * lib/personCheck.ts personRefusal first: the login and its CSRF token, Apache's device stamp on a connection Apache owns, or
 * the Access pass on a clean server, and not a Claude session's programs. "Can't tell" is a 403 and nothing is written.
 * Honest limit (as for the Done gate): a session that can use sudo, or run code as www-data, can get past it, and a session
 * can still write a file in the project's docs/decisions itself (with no "Decision kept" event).
 */
export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const projectOf = (sessionId: unknown): { root: string; sessionName: string; project: string | null; id: string } => {
    if (typeof sessionId !== 'string') throw bad(400, 'sessionId is required');
    const v = ctx.sessions.get(sessionId);
    if (!v) throw bad(404, 'No such session');
    const box = boxOfView(v);
    if (box) throw notOnBoxes(box);
    const at = ctx.sessions.folderOf(v.cwd);
    if (at.kind !== 'project') throw bad(400, 'Decisions are kept in a project folder.');
    const why = ctx.sessions.startWhy(at);
    if (why) throw bad(403, why);
    // The project's own folder, not the folder the session happens to run in: the decisions of a project live in one place.
    const root = at.project ? fs.realpathSync(at.project.path) : at.real;
    return { root, sessionName: v.name || v.id.slice(0, 8), project: v.project ?? null, id: v.id };
  };

  /** Decisions still standing that answer the same question: for the "this replaces" check. */
  app.post('/api/decision-log/find', async (req) => {
    const b = (req.body ?? {}) as { sessionId?: unknown; question?: unknown };
    const p = projectOf(b.sessionId);
    // The same masking and cut as /keep, so a long question finds the decision saved from it.
    // At most MAX_REPLACES (the newest), the most one decision may replace, so "Replace it" never asks for more; `total` says how many stand.
    const all = standingMatches(p.root, cleanQuestion(b.question));
    return { matches: all.slice(0, MAX_REPLACES).map((m) => ({ file: m.file, date: m.date, decision: redact(m.decision) })), total: all.length };
  });

  /** Keep the answered question as a decision file. One press, never automatic. */
  app.post('/api/decision-log/keep', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can keep a decision, from your browser. ${no}` });
    const b = (req.body ?? {}) as { sessionId?: unknown };
    const p = projectOf(b.sessionId);
    const input = cleanInput(req.body);
    const kept = keepDecision(p.root, input, `${p.sessionName} (${p.id.slice(0, 8)})`);
    ctx.sessions.ingest({
      ts: Date.now(), session_id: p.id, project: p.project ?? '', agent: 'main', kind: 'cw_decision_kept',
      summary: `Decision kept: ${input.question.slice(0, 80)} → ${input.answer.slice(0, 60)}${kept.replaced ? ` (replaces ${kept.replaced.join(', ')})` : ''}`,
      payload: { file: kept.relPath, replaces: kept.replaced ?? null },
    });
    return kept;
  });
}
