import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import { handsOffOf } from '../../services/tempSpace.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import type { FeatureHandle } from '../types.js';
import { procStart } from '../../services/sessions.js';
import { readTree, type ProcNode } from './procs.js';
import { profile } from '../../profile/index.js';
import { sharedReason, stopProgram, type SharedRules } from './stop.js';
import { Watcher } from './watch.js';

/**
 * GET /api/session-programs?session=<id> (the programs under a session's terminal, behind the login) and
 * POST /api/session-programs/stop { session, pid, start, force?, confirmTool? } (the person's own click: personRefusal, which
 * refuses a call from a Claude session). Nothing is read in the background: the tree is read only when a view asks, so idle
 * sessions cost nothing. Sessions on other boxes answer "measured on this box only". A hands-off desk's programs are listed
 * with no Stop. Nothing here signals a program on its own; stuck detection stays a teller.
 */
const MAX_WATCHERS = 40;
/** A reading is reused this long. */
export const CACHE_MS = 2000;

/** Tests only: stands in for process.kill so a test never signals a real process; null puts the real one back. */
let signal: ((pid: number, sig: 'SIGTERM' | 'SIGKILL') => void) | null = null;
export function setSignalForTests(f: typeof signal): void { signal = f; }

export async function routes(app: FastifyInstance, ctx: Ctx, _f: FeatureHandle): Promise<void> {
  const watchers = new Map<string, Watcher>();
  const termSent = new Map<string, number>();
  const watcherOf = (id: string): Watcher => {
    let w = watchers.get(id);
    if (!w) {
      w = new Watcher();
      watchers.set(id, w);
      if (watchers.size > MAX_WATCHERS) watchers.delete(watchers.keys().next().value as string);
    }
    return w;
  };
  const rules = (): SharedRules => ({ self: [process.pid, process.ppid], deskPrefix: profile().automaticSessionPrefix || null, deskFolders: [...(profile().automaticFolders ?? [])] });
  /** One reading per session for a couple of seconds, shared by every viewer (several open cards cost one read). */
  const cache = new Map<string, { at: number; body: unknown }>();
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1;

  /** The session on this box and its terminal process, or the refusal. */
  const target = async (id: unknown): Promise<{ v: NonNullable<ReturnType<Ctx['sessions']['get']>>; pane: number } | { status: number; error: string }> => {
    if (typeof id !== 'string' || id.length > 80) return { status: 400, error: 'Give the session.' };
    const v = ctx.sessions.get(id);
    if (!v) return { status: 404, error: "That session isn't known." };
    if (boxOfView(v)) return { status: 409, error: 'Programs are measured on this box only; a session on another box has them there.' };
    const pane = await ctx.sessions.panePidOf(v);
    if (pane === undefined) return { status: 409, error: "CodeWorks couldn't find this session's terminal on this server, so it can't list its programs." };
    return { v, pane };
  };
  const handsOff = (v: NonNullable<ReturnType<Ctx['sessions']['get']>>) => handsOffOf(v, v.id, '', ctx.sessions) === 'desk';

  app.get('/api/session-programs', async (req, reply) => {
    const t = await target((req.query as { session?: unknown }).session);
    if ('error' in t) return reply.code(t.status).send({ error: t.error });
    const hit = cache.get(t.v.id);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.body;
    const nodes = readTree(t.pane);
    const seen = watcherOf(t.v.id).update(nodes, Date.now());
    const off = handsOff(t.v);
    const r = rules();
    const body = {
      at: Date.now(),
      handsOff: off,
      root: t.pane,
      programs: nodes.map((n: ProcNode) => {
        const w = seen.get(n.pid);
        const stoppable = !off && n.pid !== t.pane && n.uid === uid && sharedReason(n, r) === null;
        return { pid: n.pid, ppid: n.ppid, start: n.start, comm: n.comm, cmd: n.cmd, state: n.state, rssKb: n.rssKb, cpu: w?.cpu ?? null, elapsedSec: n.elapsedSec, kind: n.kind, stoppable, ...(w?.badge ? { badge: w.badge } : {}) };
      }),
    };
    cache.set(t.v.id, { at: Date.now(), body });
    if (cache.size > MAX_WATCHERS) cache.delete(cache.keys().next().value as string);
    return body;
  });

  app.post('/api/session-programs/stop', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can stop a program. ${no}` });
    const b = (req.body ?? {}) as { session?: unknown; pid?: unknown; start?: unknown; comm?: unknown; force?: unknown; confirmTool?: unknown };
    const t = await target(b.session);
    if ('error' in t) return reply.code(t.status).send({ error: t.error });
    if (handsOff(t.v)) return reply.code(403).send({ error: "That is an always-on session: its programs are listed, never stopped from here." });
    if (typeof b.pid !== 'number' || !Number.isInteger(b.pid) || b.pid <= 1 || typeof b.start !== 'string' || !/^\d{1,20}$/.test(b.start)) return reply.code(400).send({ error: 'Give the program (pid) and the start time the list showed.' });
    const r = stopProgram(
      { pid: b.pid, start: b.start, ...(typeof b.comm === 'string' ? { comm: b.comm.slice(0, 40) } : {}), force: b.force === true, confirmTool: b.confirmTool === true },
      { tree: () => readTree(t.pane), uid, startNow: (pid) => procStart(pid), kill: (pid, sig) => (signal ?? process.kill.bind(process))(pid, sig), termSent, now: Date.now, rules: rules() },
    );
    cache.delete(t.v.id); // the next reading is fresh, whatever happened to the program
    if (!r.ok) return reply.code(r.status).send({ error: r.error, ...(r.needsConfirm ? { needsConfirm: true, code: 'confirm-tool' } : {}) });
    // On the Activity log, as Up next logs its own: the name of the program only, never its command line.
    ctx.sessions.ingest({ ts: Date.now(), session_id: t.v.id, project: t.v.project, agent: 'main', kind: 'cw_program_stop', summary: `${r.signal === 'SIGKILL' ? 'Force stopped' : 'Stopped'} the program ${r.node.comm} (pid ${r.node.pid}) under this session`, payload: { pid: r.node.pid, signal: r.signal } });
    return { stopped: true, signal: r.signal };
  });
}
