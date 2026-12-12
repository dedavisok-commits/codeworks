import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import type { Ctx } from '../ctx.js';
import { MODS_DIR } from '../config.js';
import { Mods, modsService, shutdownModsService } from '../services/mods/index.js';
import type { CatalogueQuery, CheckState, SortKey } from '../services/mods/types.js';
import { accountEnv } from '../services/accounts.js';
import { transcriptFor } from '../services/transcripts.js';
import { runningTmux, TMUX_NAME } from '../services/sessionTmux.js';
import { sessionLocks } from '../services/sessionLocks.js';
import { dialogOpen, inputBoxEmpty } from '../services/submit.js';
import { backgroundRefusal } from '../services/sessions.js';
import { languageHelp } from '../services/mods/langPack.js';
import { FolderProbe, lockedSentence } from '../lib/folderSafety.js';
import { callingPaneOf } from '../services/callerProcess.js';
import { personRefusal } from '../lib/personCheck.js';
import { EVAL_HELD_WHY, evalHeld } from '../lib/evalHold.js';

/**
 * The Mods window: the catalogue, My mods, a project's mods, and the install, check and
 * turn-on flow (services/mods). Login and CSRF come from the app's gate; every `project` is a project folder under the
 * roots (resolveProjectDir), never a path taken as given.
 *
 * It also wires Sessions.modsForLaunch, so a project's sessions start with the mods on for it.
 */

export { EVAL_HELD, EVAL_HELD_WHY } from '../lib/evalHold.js';

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const SORTS: readonly SortKey[] = ['name', 'stars', 'installs', 'updated', 'reach', 'check'];
const CHECKS: readonly CheckState[] = ['passed', 'warnings', 'failed', 'unknown'];

/** A query value as a list: `?reach=1&reach=2` and `?reach=1,2` both work. */
const list = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).flatMap((x) => String(x).split(',')).map((x) => x.trim()).filter(Boolean).slice(0, 10);
const num = (v: unknown, d: number, max: number) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : d; };
const flag = (v: unknown) => v === '1' || v === 'true';

export function parseQuery(q: Record<string, unknown>): CatalogueQuery {
  const sort = SORTS.includes(q.sort as SortKey) ? (q.sort as SortKey) : undefined;
  return {
    text: typeof q.text === 'string' ? q.text.slice(0, 200) : undefined,
    sort,
    dir: q.dir === 'asc' || q.dir === 'desc' ? q.dir : undefined,
    reach: list(q.reach).filter((x) => /^(?:[0-3]|unknown)$/.test(x)),
    check: list(q.check).filter((x): x is CheckState => CHECKS.includes(x as CheckState)),
    source: q.source === 'community' || q.source === 'anthropic' ? q.source : 'all',
    installed: flag(q.installed),
    pane: flag(q.pane),
    offset: num(q.offset, 0, 1_000_000),
    limit: num(q.limit, 100, 200) || 100,
  };
}

export default async function modsRoutes(app: FastifyInstance, ctx: Ctx, make?: () => Mods) {
  const mods = () => modsService(make ?? (() => new Mods({
    dir: MODS_DIR,
    reviewEnv: async () => accountEnv(await ctx.sessions.preferredAccount()),
    sessions: () => ctx.sessions.liveMods(),
    restart: async (tmux, o) => await restartChecked(tmux, o?.force === true),
  })));
  // The project's sessions start with its mods (Sessions.start). Made lazily: a server that never opens the window still
  // loads what was turned on before.
  // No mods folder yet: nothing was ever installed, so nothing to load (and no folder is made just by starting a session).
  ctx.sessions.modsForLaunch = (project) => (make || fs.existsSync(MODS_DIR) ? mods().forLaunch(project) : { dirs: [], keys: [] });

  /**
   * The project a request names, as the launch looks mods up (Sessions.start: the project folder its session's folder is
   * in): a subfolder means its project, and a folder in no project is refused, so nothing is turned on where it would
   * never load.
   */
  const projectOf = (p: unknown): string => {
    if (typeof p !== 'string' || !p.startsWith('/')) throw bad(400, 'project must be an absolute folder path');
    let real: string;
    try { real = ctx.sessions.resolveProjectDir(p); } catch (e) { throw bad(400, (e as Error).message); }
    const at = ctx.sessions.folderOf(real);
    if (at.kind !== 'project' || !at.project) throw bad(400, "That folder isn't in a project, so mods can't be turned on for it.");
    return at.project.path;
  };
  const body = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>;
  const str = (v: unknown, what: string, max = 600): string => {
    if (typeof v !== 'string' || !v || v.length > max) throw bad(400, `${what} is missing`);
    return v;
  };

  /**
   * Restart a session keeping its conversation, with the same checks as Restart with Bypass (routes/sessions.ts): not
   * while Claude works, asks something, has unsent text or has background work that would die with it. Emergency off
   * (`force`) skips those: a bad mod can keep a session busy forever, and stopping it is the point.
   */
  async function restartChecked(tmux: string, force = false): Promise<{ tmux: string; sessionId: string }> {
    if (!TMUX_NAME.test(tmux)) throw bad(400, 'That is not a session');
    if (ctx.sessions.hostOf(tmux)) throw bad(400, 'That session runs on another box, which loads no mods.');
    const t = await runningTmux(ctx, tmux);
    if (!t) throw bad(404, 'That session is not running');
    const v = ctx.sessions.get(tmux);
    if (!v) throw bad(404, 'Unknown session');
    if (force) {
      const r = await ctx.sessions.restart(tmux, (sid) => !!transcriptFor(ctx, sid), { force: true });
      return { tmux: r.tmux, sessionId: r.sessionId };
    }
    if (v.status === 'working') throw bad(409, 'Claude is working. Restart it when it is idle (or press Stop first).');
    const busy = ctx.sessions.backgroundWork(v.id);
    if (busy.length) throw bad(409, backgroundRefusal(busy));
    if (sessionLocks.has(tmux)) throw bad(409, 'CodeWorks is busy typing in this session; try again in a moment.');
    sessionLocks.add(tmux);
    try {
      const screen = await t.screen(tmux);
      if (dialogOpen(screen)) throw bad(409, 'Claude is asking you something: answer it first, then restart.');
      const box = inputBoxEmpty(screen);
      if (box !== true) throw bad(409, box === false ? "There's unsent text in Claude's input line (Terminal window). Send or clear it first." : "Couldn't find Claude's input line; nothing was restarted.");
      const r = await ctx.sessions.restart(tmux, (sid) => !!transcriptFor(ctx, sid));
      return { tmux: r.tmux, sessionId: r.sessionId };
    } finally { sessionLocks.delete(tmux); }
  }

  app.get('/api/mods/catalogue', async (req) => await mods().page(parseQuery(req.query as Record<string, unknown>)));
  app.post('/api/mods/catalogue/refresh', async () => await mods().refresh());
  app.get('/api/mods/shelf', async () => mods().shelf());
  // Language help: reads the project's file names and the PATH, runs nothing, installs nothing.
  app.get('/api/mods/languages', async (req) => {
    const q = req.query as Record<string, unknown>;
    const real = projectOf(q.project); // already the project's real path
    const locked = new FolderProbe().lockedWhy(real);
    if (locked) throw bad(400, lockedSentence(locked));
    return await languageHelp(real, { fresh: q.fresh === '1' });
  });
  app.addHook('onClose', async () => { await shutdownModsService(); });
  // Behaviour tests. The person's own press only: a session may not start, stop or read one. The shared fail-closed
  // check (lib/personCheck.ts: login, CSRF, the call came through Apache from one of the person's devices or through the door,
  // and not from a Claude session's programs); "can't tell" is a refusal.
  const personOnly = async (req: FastifyRequest) => {
    const no = await personRefusal(ctx, req);
    if (no) throw bad(403, `A test is started, stopped and read by a person in the Mods window, not by a session or another program. ${no}`);
  };
  app.get('/api/mods/eval', async (req) => { await personOnly(req); return mods().evalStatus(str((req.query as Record<string, unknown>).key, 'key', 80)); });
  app.post('/api/mods/eval/plan', async (req) => { await personOnly(req); const b = body(req); return mods().evalPlan(str(b.key, 'key', 80), b.cases, b.runs); });
  // Held (a security review's finding, pending a decision): a tested mod's code runs in the sandbox with this
  // account's Claude login readable and the network open (this server's loopback and local network included). Until that is
  // decided, nothing runs; Show what it will use and the last result still work. The sandbox code stays (services/mods/evalSandbox.ts).
  app.post('/api/mods/eval/run', async (req) => {
    await personOnly(req);
    if (evalHeld()) throw bad(409, EVAL_HELD_WHY);
    const b = body(req);
    return mods().evalStart(str(b.key, 'key', 80), b.cases, b.runs, b.confirmRuns);
  });
  app.post('/api/mods/eval/cancel', async (req) => { await personOnly(req); return mods().evalCancel(str(body(req).key, 'key', 80)); });
  app.get('/api/mods/mine', async () => mods().mine());
  app.get('/api/mods/project', async (req) => mods().project(projectOf((req.query as Record<string, unknown>).project)));
  app.get('/api/mods/check', async (req) => mods().check(str((req.query as Record<string, unknown>).key, 'key', 80)));
  app.post('/api/mods/install', async (req) => { const b = body(req); return await mods().install(str(b.rowId, 'rowId'), projectOf(b.project)); });
  app.post('/api/mods/jobs/cancel', async (req) => mods().cancel(str(body(req).id, 'id', 64)));
  app.post('/api/mods/approve', async (req) => { const b = body(req); return mods().approve(str(b.jobId, 'jobId', 64), projectOf(b.project)); });
  app.post('/api/mods/decline', async (req) => mods().decline(str(body(req).jobId, 'jobId', 64)));
  app.post('/api/mods/on', async (req) => { const b = body(req); return mods().turnOn(projectOf(b.project), str(b.key, 'key', 80)); });
  app.post('/api/mods/off', async (req) => { const b = body(req); return await mods().turnOff(projectOf(b.project), str(b.key, 'key', 80), b.emergency === true); });
  app.post('/api/mods/restart', async (req) => {
    const tmux = str(body(req).tmux, 'tmux', 64);
    const s = ctx.sessions.liveMods().find((x) => x.tmux === tmux);
    if (!s) throw bad(404, 'That session is not running in CodeWorks');
    if (!s.project) throw bad(400, "That session isn't in a project, so it loads no mods.");
    const byClaude = await callingPaneOf(ctx.sessions, req); // before the restart, which may end the caller's connection
    const r = await mods().restartSession(tmux, s.project);
    if (!byClaude) ctx.sessions.keepHelper(r.sessionId, 'restarted'); // he restarted it: a helper becomes his (services/helperEnd.ts)
    return r;
  });
  app.post('/api/mods/updates', async (req) => { const b = body(req); return await mods().updates(str(b.key, 'key', 80), projectOf(b.project)); });
  app.post('/api/mods/remove', async (req) => mods().remove(str(body(req).key, 'key', 80)));
}
