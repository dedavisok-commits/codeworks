import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { featureOn } from '../loader.js';
import { goNote, judge, judgeCommand, judgeRunning, land, laneAsk, LANE_MODELS, laneView, MAX_LANES, MAX_TASK, MIN_LANES, preview, start, takeToken, type LaneView } from './bakeoff.js';
import type { BakeOff } from './store.js';
import { byId, judgeOf, ofProject, put, rememberJudge } from './store.js';

/** Bake-offs whose lanes get their git numbers even after they landed: the newest few. */
const DETAILED = 3;
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const q = (req: FastifyRequest) => (req.query ?? {}) as Record<string, unknown>;
const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

/**
 * The Bake-off window's routes. Every folder goes through the gates a session start uses (Sessions.folderOf, then
 * startWhy: the locks), as own copies' routes do. Starting, running the judge, Land and Keep start sessions, run a
 * command or change the person's repository, so they are the person's own (personRefusal: no Claude session can press
 * them). Discard is own copies' Remove (the window calls it, with what Remove shows first).
 */
export default async function bakeOffRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const projectOf = (folder: unknown): string => {
    const at = ctx.sessions.folderOf(folder);
    if (at.kind !== 'project' || !at.project) throw bad(400, 'A bake-off is run in a project folder.');
    const why = ctx.sessions.startWhy({ real: at.project.path, kind: 'project', project: at.project });
    if (why) throw bad(403, why);
    return at.project.path;
  };
  const person = async (req: FastifyRequest, what: string) => {
    const refused = await personRefusal(ctx, req);
    if (refused) throw bad(403, `Only you can ${what}. ${refused}`);
  };
  const recordOf = (id: unknown) => {
    const b = byId(ctx.kv, id);
    if (!b) throw bad(404, 'No such bake-off.');
    projectOf(b.project);
    return b;
  };

  /** The project's bake-offs, each lane with its state, and the remembered judge command. */
  /**
   * The project's bake-offs. The lanes' git numbers are worked out for the ones not landed and the newest DETAILED only (one
   * bake-off at a time, its two or three lanes together); the rest show their record alone (`detailed: false`).
   */
  app.get('/api/bake-off', async (req) => {
    const project = projectOf(q(req).project);
    const all = ofProject(ctx.kv, project);
    const list: Array<BakeOff & { judging: boolean; detailed: boolean; lanes: Array<LaneView | BakeOff['lanes'][number]> }> = [];
    for (const [i, b] of all.entries()) {
      const detailed = i < DETAILED || !b.landed;
      list.push({ ...b, judging: judgeRunning(b.id), detailed, lanes: detailed ? await Promise.all(b.lanes.map((l) => laneView(ctx, b, l))) : b.lanes });
    }
    return { project, judge: judgeOf(ctx.kv, project), goNote: goNote(), models: LANE_MODELS, ownCopies: featureOn('own-copies'), bakeoffs: list };
  });

  /** What N lanes would draw from the account's windows, in plain words; Start sends its token back. */
  app.get('/api/bake-off/preview', async (req) => preview(ctx, projectOf(q(req).project), Number(q(req).lanes)));

  app.post('/api/bake-off/start', async (req) => {
    await person(req, 'start a bake-off');
    const b = body(req);
    const project = projectOf(b.project);
    const task = typeof b.task === 'string' ? b.task.trim() : '';
    if (!task || task.length > MAX_TASK) throw bad(400, `The task is 1 to ${MAX_TASK} characters.`);
    if (!Array.isArray(b.lanes) || b.lanes.length < MIN_LANES || b.lanes.length > MAX_LANES) throw bad(400, `A bake-off has ${MIN_LANES} or ${MAX_LANES} lanes.`);
    const lanes = b.lanes.map(laneAsk);
    const cmd = judgeCommand(b.judge);
    if (!featureOn('own-copies')) throw bad(409, 'A bake-off runs each lane in an own copy, and Own-copy sessions is turned off. Turn it on in Settings › Features first.');
    // Only after the person saw the cost for exactly this project, this many lanes and this account: its token, used once.
    const account = await ctx.sessions.preferredAccount();
    if (!takeToken(b.preview, { project, lanes: lanes.length, account })) throw bad(409, 'Look at the cost again, then Start: the cost shown is used once, for about 10 minutes, for exactly these lanes and this account.');
    rememberJudge(ctx.kv, project, cmd);
    const r = await start(ctx, project, { task, lanes, judge: cmd, account });
    ctx.bus.broadcast({ t: 'bake-off:changed', project });
    return r;
  });

  /** Run the judge command (as typed now: it is remembered for the project) in every lane's copy, one at a time. */
  app.post('/api/bake-off/judge', async (req) => {
    await person(req, 'run a command in the copies');
    const b = body(req);
    const rec = recordOf(b.id);
    const cmd = judgeCommand(b.command);
    if (!cmd) throw bad(400, 'Type the judge command first (for example npm test).');
    // A run going: nothing new is saved or started (the window says so).
    if (judgeRunning(rec.id)) return { started: false };
    rememberJudge(ctx.kv, rec.project, cmd);
    put(ctx.kv, { ...rec, judge: cmd });
    return judge(ctx, rec.id, cmd);
  });

  /** Land the copy picked: own copies' Merge into the project's checked-out branch. */
  app.post('/api/bake-off/land', async (req) => {
    await person(req, 'land a copy');
    const b = body(req);
    const rec = recordOf(b.id);
    const r = await land(ctx, rec.id, b.copy);
    ctx.bus.broadcast({ t: 'bake-off:changed', project: rec.project });
    ctx.bus.broadcast({ t: 'own-copies:changed', project: rec.project });
    return r;
  });

  /** Keep a lane's copy after the bake-off (a mark only: the copy stays, as every copy does until it is removed). */
  app.post('/api/bake-off/keep', async (req) => {
    await person(req, 'keep a copy');
    const b = body(req);
    const rec = recordOf(b.id);
    if (!rec.lanes.some((l) => l.copy === b.copy)) throw bad(404, "That copy isn't one of this bake-off's lanes.");
    put(ctx.kv, { ...rec, lanes: rec.lanes.map((l) => (l.copy === b.copy ? { ...l, kept: b.kept !== false } : l)) });
    return { ok: true };
  });
}
