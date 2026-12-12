import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { isAccountId } from '../../services/accounts.js';
import { callingPaneOf } from '../../services/callerProcess.js';
import { buildDiff, gitFolderProblem, MAX_COMMITS, MAX_DIFF_BYTES, type DiffRange } from './diff.js';
import { diffRelFor, newRunId, reportRelFor, writeExplainFile } from './files.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

/**
 * Explain it back: start a session that asks the student about their own diff. The same gates as "Interview me" and the
 * folder routes: the login (behind /api), the project folder checked through Sessions.folderOf and startWhy (the locks), and
 * callingPaneOf to know when a Claude session opened it (it then shows as a helper). CodeWorks makes no AI call of its own.
 */
export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  /** How much will be read, so the button can say it before it starts. */
  app.get('/api/explain-it-back/limits', async () => ({ maxDiffKb: Math.round(MAX_DIFF_BYTES / 1024), maxCommits: MAX_COMMITS }));

  app.post('/api/explain-it-back/start', async (req, reply) => {
    const b = (req.body ?? {}) as { project?: unknown; range?: unknown; commits?: unknown; model?: unknown; effort?: unknown; account?: unknown };
    if (b.account !== undefined && b.account !== null && !isAccountId(b.account)) throw bad(400, 'account must be 1 or 2');
    const account = isAccountId(b.account) ? b.account : undefined;
    if (typeof b.project !== 'string' || !path.isAbsolute(b.project)) throw bad(400, 'project must be an absolute folder path');
    const at = ctx.sessions.folderOf(b.project);
    if (at.kind !== 'project') throw bad(400, 'Explain my work starts in a project folder.');
    const why = ctx.sessions.startWhy(at);
    if (why) throw bad(403, why);
    let range: DiffRange;
    if (b.range === 'commits') {
      const n = typeof b.commits === 'number' && Number.isInteger(b.commits) ? b.commits : 3;
      if (n < 1 || n > MAX_COMMITS) throw bad(400, `commits is from 1 to ${MAX_COMMITS}`);
      range = { kind: 'commits', n };
    } else if (b.range === undefined || b.range === 'uncommitted') range = { kind: 'uncommitted' };
    else throw bad(400, 'range must be uncommitted or commits');

    const problem = gitFolderProblem(at.real);
    if (problem) throw bad(400, problem);
    const starter = await callingPaneOf(ctx.sessions, req);
    // Stop reading the diff when the person who asked has gone (the request closed before the answer was sent).
    const gone = new AbortController();
    const onClose = () => { if (!reply.raw.writableFinished) gone.abort(); };
    reply.raw.once('close', onClose);
    let diff: Awaited<ReturnType<typeof buildDiff>>;
    try { diff = await buildDiff(at.real, range, undefined, { signal: gone.signal }); } finally { reply.raw.off('close', onClose); }
    if (!diff.ok) throw bad(400, diff.why);
    if (gone.signal.aborted) throw bad(499, 'Cancelled.');
    const id = newRunId();
    const diffRel = writeExplainFile(at.real, diffRelFor(id), diff.text);
    try {
      return await ctx.sessions.start({
        ...(starter ? { starter } : {}), project: at.real, permissionMode: 'acceptEdits', snapshot: false,
        model: typeof b.model === 'string' ? b.model : undefined, effort: typeof b.effort === 'string' ? b.effort : undefined, ...(account ? { account } : {}),
        name: `Explain: ${diff.summary.slice(0, 40)}`,
        interview: { idea: `Explain my work: ${diff.summary}`, explain: { report: path.join(at.real, reportRelFor(id)), diff: path.join(at.real, diffRel), summary: diff.summary } },
      });
    } catch (e) {
      try { fs.unlinkSync(path.join(at.real, diffRel)); } catch { /* it is gone already */ }
      throw bad(400, (e as Error).message);
    }
  });
}
