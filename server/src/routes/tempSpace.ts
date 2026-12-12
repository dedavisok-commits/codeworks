import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { launchFolder } from '../services/bridgeCaller.js';
import { scanRootsOf } from '../services/projects.js';
import { projectFolderOf } from '../services/sessions.js';
import { tempSpace } from '../services/tempSpace.js';
import { sendTempCleanup, tempCleanupVeto, tempList } from '../services/tempList.js';
import { upNext } from '../services/upNext.js';
import { boxName } from '../lib/owner.js';

/**
 * Temp space (services/tempSpace.ts): the last reading of how full /tmp is, one session's share of it with its biggest
 * items (what the Conversation window's Temp cleanup puts in its message), and Refresh. Those only read. The list of every
 * session and its Clean up (services/tempList.ts) can line a request up for a session. Signed in like every other /api
 * route.
 */
export default async function tempSpaceRoutes(app: FastifyInstance, ctx: Ctx) {
  upNext(ctx).vetoTempCleanup = (v, job, now) => tempCleanupVeto(ctx, v, job, now);
  app.get('/api/temp-space', async () => tempSpace(ctx).state);
  app.get('/api/temp-space/session/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const v = ctx.sessions.get(id);
    if (!v) return reply.code(404).send({ error: "CodeWorks doesn't know this session." });
    if (v.host) return reply.code(409).send({ error: `Temp space is measured on ${boxName()} only: this session runs on ${v.host}.` });
    const launch = launchFolder(v);
    const project = launch ? projectFolderOf(launch, scanRootsOf(ctx.settings.get()))?.path ?? null : null;
    return tempSpace(ctx).detail(id, project);
  });
  app.get('/api/temp-space/list', async () => tempList(ctx));
  app.post('/api/temp-space/session/:id/cleanup', async (req) => {
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as { text?: unknown };
    return sendTempCleanup(ctx, (req.params as { id: string }).id, b.text);
  });
  app.post('/api/temp-space/refresh', async () => {
    const t = tempSpace(ctx);
    void t.walk();
    return { ok: true, walking: t.state.walking };
  });
}
