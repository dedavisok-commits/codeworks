import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { personRefusal } from '../../lib/personCheck.js';
import { isUuid, transcriptFor } from '../../services/transcripts.js';
import { replayFolder, sessionCwd } from '../replay/replay.js';
import { journalProject } from '../work-journal/service.js';
import { INCLUDE_ALL, makePacket, packetBeingMade, preview, type Include } from './packet.js';
import { recordingOf, setRecording, takePictures } from './recorder.js';
import { readRuns } from './runs.js';
import { startHeadOf } from './starts.js';
import { PACKET_FILES, PACKET_MAX, isPacketId, listPackets, packetDir, readOwn, removeDir, type PacketFile } from './store.js';

/**
 * The Proof packet's routes (behind the login). Reading needs the login; everything that records, takes a picture, makes or
 * deletes a packet is the person's only (lib/personCheck.ts personRefusal: never a Claude session's call).
 *
 * GET    /api/proof-packet?session                     what a packet would hold now, and the session's saved packets
 * POST   /api/proof-packet/record { session, on }      record the session's Browser windows, or stop (409 to start while a packet is being made)
 * POST   /api/proof-packet/picture { session }         keep the latest frame of each open Browser window of the session (409 while one is being made)
 * POST   /api/proof-packet { session, include }        make and save a packet
 * GET    /api/proof-packet/files/:id/:name             one file of a packet (only the names a packet holds)
 * DELETE /api/proof-packet/:id                         delete a packet
 *
 * A session on another box and one not in a project folder the work journal's gate accepts get the same 404 as one CodeWorks doesn't know.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const TYPES: Record<PacketFile, string> = {
  'summary.json': 'application/json; charset=utf-8', 'index.html': 'text/html; charset=utf-8', 'diff.patch': 'text/plain; charset=utf-8',
  'tests.txt': 'text/plain; charset=utf-8', 'video.mp4': 'video/mp4',
};

export default async function proofRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const making = new Set<string>();
  /** The session and its project folder, or the one 404. */
  const sessionOf = (v: unknown): { s: SessionView; project: string } => {
    const no = () => bad(404, 'No proof packet for that session');
    if (typeof v !== 'string' || !isUuid(v)) throw bad(400, 'session must be a session id');
    const s = ctx.sessions.get(v);
    if (!s || s.host) throw no();
    const folder = replayFolder(ctx, sessionCwd(ctx, s.id));
    if (!folder || journalProject(ctx, folder) !== folder) throw no();
    return { s, project: folder };
  };
  const person = async (req: Parameters<typeof personRefusal>[1]) => {
    const no = await personRefusal(ctx, req);
    if (no) throw bad(403, `Only you can do this, from the Proof packet window. ${no}`);
  };
  /** While a packet is being made its end empties the gathered folder, so nothing new may be gathered for that session meanwhile. */
  const notWhileMaking = (session: string) => {
    if (making.has(session) || packetBeingMade(session)) throw bad(409, 'A packet for this session is being made from what was gathered; wait until it is done, then try again.');
  };
  const body = (req: { body?: unknown }) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

  app.get('/api/proof-packet', async (req, reply) => {
    const { s, project } = sessionOf((req.query as { session?: unknown }).session);
    reply.header('Cache-Control', 'no-store');
    return { preview: await preview(s.id, project, s.startedAt, await readRuns(transcriptFor(ctx, s.id)), startHeadOf(ctx, s.id)), packets: listPackets(s.id) };
  });

  app.post('/api/proof-packet/record', async (req) => {
    await person(req);
    const b = body(req);
    const { s, project } = sessionOf(b.session);
    if (typeof b.on !== 'boolean') throw bad(400, 'on must be true or false');
    if (b.on) notWhileMaking(s.id);
    return setRecording(s.id, b.on, project);
  });

  app.post('/api/proof-packet/picture', async (req) => {
    await person(req);
    const { s, project } = sessionOf(body(req).session);
    notWhileMaking(s.id);
    const r = await takePictures(ctx, s.id, project);
    if (!r.taken) throw bad(409, r.refused.length ? `No picture was taken: ${[...new Set(r.refused)].join('; ')}.` : "There's no Browser window of this session showing a page now (open one, then try again).");
    return { ...r, recording: recordingOf(s.id) };
  });

  app.post('/api/proof-packet', async (req) => {
    await person(req);
    const b = body(req);
    const { s, project } = sessionOf(b.session);
    const inc: Include = { ...INCLUDE_ALL };
    if (b.include !== undefined) {
      if (!b.include || typeof b.include !== 'object') throw bad(400, 'include must say which parts go in');
      for (const k of Object.keys(INCLUDE_ALL) as Array<keyof Include>) {
        const v = (b.include as Record<string, unknown>)[k];
        if (v !== undefined && typeof v !== 'boolean') throw bad(400, `include.${k} must be true or false`);
        if (typeof v === 'boolean') inc[k] = v;
      }
    }
    if (making.has(s.id)) throw bad(429, 'A packet for this session is being made; wait a moment.');
    making.add(s.id);
    try { return await makePacket({ session: s.id, project, startedAt: s.startedAt, runs: await readRuns(transcriptFor(ctx, s.id)), include: inc, startHead: startHeadOf(ctx, s.id) }); } finally { making.delete(s.id); }
  });

  app.get('/api/proof-packet/files/:id/:name', async (req, reply) => {
    const { id, name } = req.params as { id: string; name: string };
    if (!isPacketId(id) || !(PACKET_FILES as readonly string[]).includes(name)) throw bad(404, 'No such file');
    const data = readOwn(path.join(packetDir(id), name), PACKET_MAX);
    if (!data) throw bad(404, 'No such file');
    reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff').header('Content-Type', TYPES[name as PacketFile]);
    // The page runs nothing and loads nothing but its own pictures and the packet's video.
    if (name === 'index.html') reply.header('Content-Security-Policy', "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    return reply.send(data);
  });

  app.delete('/api/proof-packet/:id', async (req) => {
    await person(req);
    const { id } = req.params as { id: string };
    if (!isPacketId(id) || !listPackets().some((p) => p.id === id)) throw bad(404, 'No such packet');
    removeDir(packetDir(id));
    return { deleted: id };
  });
}
