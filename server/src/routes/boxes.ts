import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { BOX_ID, BOXES_DIR, validateBoxes, type Box } from '../services/remote/boxes.js';
import { hostKeyFingerprint, knownHostsPath } from '../services/remote/keys.js';
import { isPrepared, preparedFile, readPrepared, targetOf } from '../services/remote/manager.js';
import { keyLineFor, listChangedStep, prepareBox, sessionsKeptNote, withoutKeptNote, type KeyLineDeps, type PrepareDeps, type PrepareResult, type PrepareStep } from '../services/remote/prepare.js';

/**
 * A box taken off the list is forgotten entirely: its whole folder DATA_DIR/boxes/<id> goes, prepared.json included, so a
 * new box later given the same id is never taken as already prepared (and never connected to by itself). The folder
 * also goes with any report token the build before the one-way revision (2026-10-14) left there as hook-token.
 */
function forgetBox(id: string, boxesDir: string): void {
  if (!BOX_ID.test(id) || id === 'local') return;
  fs.rmSync(path.join(boxesDir, id), { recursive: true, force: true });
}

/**
 * A run the box list changed under (the box taken off, or given another address, user or SSH port): it prepared nothing
 * and kept nothing, neither an earlier preparation (its steps lose KEPT_NOTE) nor a connection for the sessions running
 * there (sessionsKept goes, and so does the note it added to the failed steps), and a last step says why.
 */
function listChangedUnder(r: PrepareResult, removed: boolean): PrepareResult {
  const { sessionsKept, ...rest } = r;
  const note = sessionsKept ? ` ${sessionsKeptNote(sessionsKept, r.kept)}` : '';
  const steps = withoutKeptNote(r.steps).map((s) => (note && s.detail.includes(note) ? { ...s, detail: s.detail.replace(note, '').trim() } : s));
  return { ...rest, prepared: false, kept: false, steps: [...steps, listChangedStep(removed)] };
}

/** How many CodeWorks sessions run on this box: live sessions whose tmux name Sessions maps to it. */
function sessionsOn(ctx: Ctx, id: string): number {
  return ctx.sessions.list().filter((v) => v.tmux && ctx.sessions.hostOf(v.tmux) === id).length;
}

/** A box's connection as Settings shows it (GET /api/boxes/status). */
export interface BoxStatusView {
  id: string;
  /** Its held SSH connection is up. */
  connected: boolean;
  /** The last thing that went wrong reaching it (cleared when it connects). */
  lastError: string | null;
  /** Since when it has been connected or not (ms), or null before the first try. */
  since: number | null;
  /** Prepare box has set it up (DATA_DIR/boxes/<id>/prepared.json), so CodeWorks connects to it by itself. */
  prepared: boolean;
  /** The host key CodeWorks learned for it on its first connect ("ED25519 SHA256:..."), or null before that. */
  hostKey: string | null;
  /**
   * Prepare box's steps: while it runs, the steps so far; after a run in this CodeWorks, that run's (failed ones too);
   * otherwise the steps saved in prepared.json. Null when it never ran for the box as it is now.
   */
  prepare: PrepareView | null;
  /** The box was prepared at another address, user or SSH port (user@address:port) and has been edited since. */
  preparedTarget: string | null;
}

export interface PrepareView {
  running: boolean;
  /** The required steps passed (prepared.json written). False while running. */
  prepared: boolean;
  /** Not prepared by this run, but the box stays prepared from an earlier one (PrepareResult.kept). */
  kept: boolean;
  /** CodeWorks sessions running on the box kept its connection through a failed run (PrepareResult.sessionsKept). */
  sessionsKept?: number;
  /** When it finished (ms), or null while running. */
  at: number | null;
  steps: PrepareStep[];
}

/**
 * Settings › Other boxes: the list of other boxes on the LAN. Saving it syncs the
 * held connections (ctx.syncBoxes): a prepared box is connected, a removed one is forgotten and disconnected. Login and CSRF are enforced for every /api route by app.ts. `lookup` lets the tests
 * answer the off-limits check's name lookups without DNS.
 */
export function boxRoutesFor(o: {
  lookup?: (host: string) => Promise<string[]>;
  knownHosts?: string;
  boxesDir?: string;
  /** Prepare box's stand-ins for the tests (this server's CLAUDE.md, the host key, the clock). */
  prepare?: Partial<Omit<PrepareDeps, 'ssh' | 'onStep' | 'boxesDir'>>;
  /** The key line's stand-ins for the tests (CodeWorks' public key, the route toward the box). */
  keyLine?: KeyLineDeps;
  /** Reads a box's host key from known_hosts (keys.ts hostKeyFingerprint); the tests count the calls. */
  hostKeyOf?: typeof hostKeyFingerprint;
} = {}) {
  const boxesDir = o.boxesDir ?? BOXES_DIR;
  /** Prepare box runs one at a time per box: the steps so far of each run under way. */
  const running = new Map<string, PrepareStep[]>();
  /** Each box's last finished run in this CodeWorks, with the target it ran against (a failed run leaves no file). */
  const last = new Map<string, PrepareView & { target: string }>();
  const knownHosts = o.knownHosts ?? knownHostsPath();
  const hostKeyOf = o.hostKeyOf ?? hostKeyFingerprint;
  /**
   * Each box's host key by address:port, read again only when known_hosts changes (its mtime or size): Settings asks for
   * the status every 10 s (every second while Prepare box runs), and each read runs ssh-keygen twice.
   */
  const hostKeys = new Map<string, { stamp: string; fp: Promise<string | null> }>();
  const fingerprint = async (b: { address: string; sshPort?: number }): Promise<string | null> => {
    let stamp: string;
    try {
      const st = await fs.promises.stat(knownHosts);
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch { return null; } // no known_hosts yet: no key learned
    const key = `${b.address}:${b.sshPort ?? 22}`;
    const hit = hostKeys.get(key);
    if (hit && hit.stamp === stamp) return await hit.fp;
    if (hostKeys.size >= 64) hostKeys.clear(); // addresses edited many times over: start afresh
    const fp = hostKeyOf(b, knownHosts);
    hostKeys.set(key, { stamp, fp });
    fp.catch(() => { if (hostKeys.get(key)?.fp === fp) hostKeys.delete(key); });
    return await fp;
  };
  const findBox = (ctx: Ctx, id: string): Box | undefined => (BOX_ID.test(id) ? ctx.settings.get().boxes.find((b) => b.id === id) : undefined);

  /** What Settings shows of Prepare box for this box as it is now. */
  const prepareView = (b: Box): { prepare: PrepareView | null; preparedTarget: string | null } => {
    const steps = running.get(b.id);
    if (steps) return { prepare: { running: true, prepared: false, kept: false, at: null, steps }, preparedTarget: null };
    const rec = readPrepared(b.id, boxesDir);
    const stale = rec && rec.target !== targetOf(b) ? rec.target : null;
    const mine = last.get(b.id);
    if (mine && mine.target === targetOf(b)) {
      const { target: _t, ...view } = mine;
      return { prepare: view, preparedTarget: stale };
    }
    if (rec && !stale) return { prepare: { running: false, prepared: true, kept: false, at: rec.at, steps: rec.steps as PrepareStep[] }, preparedTarget: null };
    return { prepare: null, preparedTarget: stale };
  };

  return async function boxRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
    app.get('/api/boxes', async () => ({ boxes: ctx.settings.get().boxes }));

    /**
     * Each listed box's connection: up or not, the last error, since when, whether it was prepared, and the host key
     * learned for it. Reads only what CodeWorks already knows (no connection is made to answer it).
     */
    app.get('/api/boxes/status', async (): Promise<{ boxes: BoxStatusView[] }> => ({
      boxes: await Promise.all(ctx.settings.get().boxes.map(async (b) => {
        const st = ctx.boxes?.status(b.id) ?? { connected: false, lastError: null, since: null };
        const hostKey = await fingerprint(b).catch(() => null);
        return { id: b.id, connected: st.connected, lastError: st.lastError, since: st.since, prepared: isPrepared(b, boxesDir), hostKey, ...prepareView(b) };
      })),
    }));

    /**
     * Prepare box (remote/prepare.ts): checks the box step by step, copies the owner's standing rules to it, and when the
     * required steps pass marks it prepared, so CodeWorks connects to it by itself from then on. One run at a time per
     * box; GET /api/boxes/status shows the steps while it runs.
     */
    app.post('/api/boxes/:id/prepare', async (req, reply) => {
      const { id } = req.params as { id: string };
      const box = findBox(ctx, id);
      if (!box) return reply.code(404).send({ error: 'That box isn\'t on the saved list: save the list first' });
      if (running.has(id)) return reply.code(409).send({ error: 'Prepare box is already running for this box' });
      const ssh = ctx.boxes?.get(id);
      if (!ssh) {
        const why = ctx.boxes?.status(id)?.lastError;
        return reply.code(409).send({ error: `CodeWorks can't reach this box yet${why ? `: ${why}` : ' (save the list first)'}` });
      }
      // The registry follows the saved list in the background (ctx.syncBoxes after a save): until it has caught up, its
      // connection for this id may still point at the box's old address, user or SSH port, and must not be checked
      // and marked prepared as the new one.
      if (targetOf(ssh.box) !== targetOf(box)) {
        return reply.code(409).send({ error: 'Saving the box list is still under way; try again in a moment' });
      }
      running.set(id, []);
      try {
        let r: PrepareResult = await prepareBox(box, {
          ...o.prepare,
          fingerprint: o.prepare?.fingerprint ?? fingerprint,
          ssh,
          boxesDir,
          sessionsOnBox: o.prepare?.sessionsOnBox ?? (() => sessionsOn(ctx, id)),
          onStep: (steps) => { running.set(id, steps); },
        });
        // The list may have changed while it ran: a box taken off, or given another address, user or SSH port, isn't
        // prepared by this run, nor kept prepared from an earlier one, nor kept connected for its sessions
        // (listChangedUnder), and the answer and the stored last run say so.
        const now = findBox(ctx, id);
        if (!now) {
          forgetBox(id, boxesDir); // the run may have written prepared.json after Save boxes forgot the box
          last.delete(id);
          return listChangedUnder(r, true);
        }
        if (targetOf(now) !== r.target) {
          if (r.prepared) fs.rmSync(preparedFile(id, boxesDir), { force: true });
          r = listChangedUnder(r, false);
        }
        last.set(id, { running: false, prepared: r.prepared, kept: r.kept, ...(r.sessionsKept ? { sessionsKept: r.sessionsKept } : {}), at: r.at, steps: r.steps, target: r.target });
        // A prepared box is now connected by the manager (and retried while down); the list itself didn't change.
        if (r.prepared) void ctx.syncBoxes?.().catch(() => undefined);
        return r;
      } finally {
        running.delete(id);
      }
    });

    /** The line the owner puts in the box user's ~/.ssh/authorized_keys (remote/prepare.ts keyLineFor). Nothing is sent to the box. */
    app.get('/api/boxes/:id/key-line', async (req, reply) => {
      const { id } = req.params as { id: string };
      const box = findBox(ctx, id);
      if (!box) return reply.code(404).send({ error: 'That box isn\'t on the saved list: save the list first' });
      try {
        return await keyLineFor(box, { lookup: o.lookup, ...o.keyLine });
      } catch (e) {
        return reply.code(500).send({ error: `CodeWorks couldn't read its own SSH key: ${(e as Error).message}` });
      }
    });

    /** { boxes: Box[] } replaces the whole list. Nothing is saved when any box is refused. */
    app.put('/api/boxes', async (req, reply) => {
      const body = (req.body ?? {}) as { boxes?: unknown };
      const r = await validateBoxes(body.boxes, { lookup: o.lookup });
      if (!r.ok) return reply.code(400).send({ error: r.error });
      const before = ctx.settings.get().boxes.map((b) => b.id);
      ctx.settings.update({ boxes: r.boxes });
      const keep = new Set(r.boxes.map((b) => b.id));
      for (const id of before) if (!keep.has(id)) { forgetBox(id, boxesDir); last.delete(id); }
      // Connections follow the new list in the background: ending a removed box's connection can take a few seconds.
      void ctx.syncBoxes?.().catch((e) => { ctx.health.lastError = { message: `Other boxes: ${(e as Error).message}`.slice(0, 300), at: Date.now() }; });
      ctx.bus.broadcast({ t: 'settings' });
      return { boxes: r.boxes };
    });
  };
}

export default async function boxRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  await boxRoutesFor()(app, ctx);
}
