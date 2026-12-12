import fs from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { HttpError } from '../../lib/fsafe.js';
import { personRefusal } from '../../lib/personCheck.js';
import { safeGitFor } from '../../lib/safeGit.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { scanRootsOf } from '../../services/projects.js';
import { restorePoints } from '../../services/restorePoints.js';
import { projectFolderOf } from '../../services/sessions.js';
import { exitedUnexpectedly } from '../../services/tmux.js';
import { handsOffOf, slugOf } from '../../services/tempSpace.js';
import { upNext } from '../../services/upNext.js';
import type { SessionView } from '../../lib/state.js';
import { checkProject } from './check.js';
import { projectGate } from './gate.js';
import { applyText, planText } from './text.js';
import { APPLYING_MS, projectState, rowKey, tokenOf, updateProject, type Row } from './store.js';

/**
 * The Dependency updates routes (`/api/dep-updates...`). Every one is the owner's only (personRefusal: the login and its token,
 * Apache's stamp or the clean door, not a Claude session's programs). CodeWorks never installs or fetches a package: a check reads
 * the lists and asks public registries by name, and an update is a job typed into a session the person chose.
 *  - plan: lines up a plan-only job in that session; plan-session: starts a new session in plan mode (Claude Code then can't edit).
 *  - apply: only for a row whose plan was lined up, only with the word go typed, only one package at a time per project, only for
 *    exactly the row that was shown (its token), only with the package lists committed (or, with no git, a restore point), and
 *    after a restore point where the project has them.
 */
const fail = (code: number, msg: string) => new HttpError(code, msg);
/** The key of the row being updated now (lined up less than APPLYING_MS ago), or null. */
const applyingKey = (rows: Row[]): string | null => { const r = rows.find((x) => x.state === 'applying' && x.at !== undefined && Date.now() - x.at < APPLYING_MS); return r ? rowKey(r) : null; };
const PACKAGE_FILES = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'composer.json', 'composer.lock'];

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const applyingNow = new Set<string>();
  const route = (method: 'get' | 'post', url: string, handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    app[method](url, async (req, reply) => {
      const no = await personRefusal(ctx, req);
      if (no) return reply.code(403).send({ error: `Only you can use dependency updates, from your browser. ${no}` });
      try { return await handler(req, reply); } catch (e) {
        if (e instanceof HttpError) return reply.code(e.statusCode).send({ error: e.message });
        throw e;
      }
    });
  const body = (req: FastifyRequest): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});

  /** Running sessions in this project that a job may go to (not ended, not another box's, not a machine's). */
  const sessionsOf = (project: string): SessionView[] => {
    const roots = scanRootsOf(ctx.settings.get());
    return ctx.sessions.list().filter((v) => {
      if (v.host || v.status === 'done' || !v.tmux) return false;
      const f = launchFolder(v);
      if (!f || projectFolderOf(f, roots)?.path !== project) return false;
      return !handsOffOf(v, v.id, slugOf(f), ctx.sessions);
    });
  };
  const sessionFor = (project: string, id: unknown): SessionView => {
    const v = typeof id === 'string' && id.length <= 64 ? sessionsOf(project).find((x) => x.id === id) : undefined;
    if (!v) throw fail(409, "That session isn't running in this project, so nothing was sent.");
    return v;
  };
  const rowFor = (project: string, b: Record<string, unknown>): Row => {
    const r = projectState(ctx, project).rows.find((x) => typeof b.key === 'string' && rowKey(x) === b.key);
    if (!r) throw fail(404, 'That package is not in the list any more. Check again.');
    if (b.token !== tokenOf(project, r)) throw fail(409, 'The row changed since you looked at it (a new check ran). Look at it again.');
    return r;
  };
  const view = (project: string) => {
    const s = projectState(ctx, project);
    return {
      project, watched: s.watched, checkedAt: s.checkedAt, notes: s.notes, unchecked: s.unchecked,
      rows: s.rows.map((r) => ({ ...r, key: rowKey(r), token: tokenOf(project, r) })),
      applying: applyingKey(s.rows),
      sessions: sessionsOf(project).map((v) => ({ id: v.id, name: v.name || v.tmux })),
    };
  };
  /** Sets a row's state. Given the row that was shown, it changes only that very row (same versions): a check that ran during a wait may
   *  have put a newer release in its place, which nobody planned. Answers whether a row was changed. */
  const mark = (project: string, which: string | Row, state: Row['state'], sessionId?: string): boolean => {
    let done = false;
    updateProject(ctx, project, (p) => {
      const r = p.rows.find((x) => (typeof which === 'string' ? rowKey(x) === which : rowKey(x) === rowKey(which) && tokenOf(project, x) === tokenOf(project, which)));
      if (r) { r.state = state; r.at = Date.now(); if (sessionId) r.sessionId = sessionId; done = true; }
    });
    return done;
  };

  route('get', '/api/dep-updates', async (req) => {
    const project = projectGate(ctx, (req.query as { project?: unknown }).project);
    return view(project);
  });

  /** Check now. The project is watched from then on (the weekly check looks at watched projects only). */
  route('post', '/api/dep-updates/check', async (req) => {
    const project = projectGate(ctx, body(req).project);
    await checkProject(ctx, project, { watch: true });
    return view(project);
  });

  route('post', '/api/dep-updates/plan', async (req) => {
    const b = body(req);
    const project = projectGate(ctx, b.project);
    const r = rowFor(project, b);
    const v = sessionFor(project, b.sessionId);
    const job = upNext(ctx).add(v, { text: planText(r) }, { byPerson: true });
    mark(project, r, 'planned', v.id);
    return { ...view(project), job: job.id };
  });

  route('post', '/api/dep-updates/plan-session', async (req) => {
    const b = body(req);
    const project = projectGate(ctx, b.project);
    const r = rowFor(project, b);
    // A session of the person's own (no starter), in plan mode: Claude Code stops file edits there.
    let s: { tmux: string; sessionId: string };
    try {
      s = await ctx.sessions.start({ project, permissionMode: 'plan', prompt: planText(r), name: `plan ${r.name}`.slice(0, 60), snapshot: false, allowBypass: false });
    } catch (err) {
      // As POST /api/sessions answers: tmux stuck is 503 with the Fix tmux hint, 404 and 409 stay, anything else is 400.
      if (exitedUnexpectedly(err)) throw fail(503, `tmux, the program CodeWorks runs sessions in, refused the start: it says "server exited unexpectedly", which means it is stuck shutting down. Open New session on Home and press Start session to see the Fix tmux button. (${(err as Error).message.trim().slice(0, 300)})`);
      const code = (err as { statusCode?: number }).statusCode;
      throw fail(code === 404 || code === 409 ? code : 400, (err as Error).message);
    }
    if (!mark(project, r, 'planned', s.sessionId)) throw fail(409, `A check found a newer release of ${r.name} while the planning session started (${s.tmux}), so its plan is for ${r.current} to ${r.latest}, which is no longer the row shown. The row was not marked planned. Look at it again.`);
    return { ...view(project), tmux: s.tmux };
  });

  route('post', '/api/dep-updates/apply', async (req) => {
    const b = body(req);
    const project = projectGate(ctx, b.project);
    // One apply per project at a time: the lock is taken before the first wait and let go in finally.
    if (applyingNow.has(project)) throw fail(409, 'An update for this project is being lined up right now. Wait a moment and look again.');
    applyingNow.add(project);
    try { return await applyOne(project, b); } finally { applyingNow.delete(project); }
  });

  const applyOne = async (project: string, b: Record<string, unknown>) => {
    if (typeof b.go !== 'string' || !/^go$/i.test(b.go.trim())) throw fail(400, 'Type the word go in the box to line up the update.');
    const r = rowFor(project, b);
    const st = projectState(ctx, project);
    const other = st.rows.find((x) => x.state === 'applying' && rowKey(x) !== rowKey(r) && x.at !== undefined && Date.now() - x.at < APPLYING_MS);
    if (other) throw fail(409, `${other.name} is still being updated. One package at a time: finish that one first (or press Finished on it).`);
    if (r.state !== 'planned') throw fail(409, 'Line up the plan for this package first, and read it, before an update.');
    const v = sessionFor(project, b.sessionId);
    // The package lists must be committed, so git is the way back; with no git, a restore point has to be possible.
    const g = await safeGitFor(project);
    // Git counts only when the project folder is the top of its own repository.
    const top = g ? await g(['rev-parse', '--show-toplevel']) : null;
    let git: typeof g;
    try { git = g && top && top.code === 0 && fs.realpathSync(top.stdout.trim()) === project ? g : null; } catch { git = null; }
    let point = '';
    if (git) {
      const dirty = await git(['status', '--porcelain', '--', ...PACKAGE_FILES]);
      if (dirty.code !== 0) throw fail(409, "Could not read the project's git status, so no update was lined up.");
      if (dirty.stdout.trim()) throw fail(409, 'The package files have changes that are not committed. Commit or put them back first, so git can undo the update.');
    }
    const rp = restorePoints(ctx);
    if (!rp.refusedWhy(project) && rp.isEnabled(project)) {
      const t = await rp.take(project, { reason: 'manual', text: `Before updating ${r.name} ${r.current} to ${r.latest}`, sessionId: v.id });
      if ('id' in t) point = t.id;
      else if (!git) throw fail(409, `No restore point could be taken (${t.skipped}) and the project has no git, so no update was lined up.`);
    } else if (!git) throw fail(409, 'This project has neither git nor restore points, so there would be no way back. No update was lined up.');
    // A check may have finished during the waits above: line up only the very row that was planned and shown, still planned.
    const still = projectState(ctx, project).rows.find((x) => rowKey(x) === rowKey(r));
    if (!still || tokenOf(project, still) !== tokenOf(project, r) || still.state !== 'planned') throw fail(409, `${r.name} changed while the update was being lined up (a new check ran). Nothing was lined up. Look at it again.`);
    const job = upNext(ctx).add(v, { text: applyText(r) }, { byPerson: true });
    mark(project, r, 'applying', v.id);
    return { ...view(project), job: job.id, point: point || null };
  };

  /** The person says an update is finished (or abandoned): the next one may go. */
  route('post', '/api/dep-updates/finish', async (req) => {
    const b = body(req);
    const project = projectGate(ctx, b.project);
    if (typeof b.key !== 'string') throw fail(400, 'Name the package.');
    mark(project, b.key, 'new');
    return view(project);
  });
}
