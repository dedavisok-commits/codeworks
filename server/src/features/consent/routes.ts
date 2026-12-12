import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { DATA_DIR } from '../../config.js';
import { readAccessConfig } from '../../lib/cfAccess.js';
import { readSetup } from '../../lib/setup.js';
import { dayOf } from '../../lib/ideasFile.js';
import { FACTS, addRecord, agreedTo, readRecord, readWording } from './store.js';

/** The consent step's routes (lib/setup.ts lets the setup login use them at the step; app.ts asks it). */
export const CONSENT_ROUTES = ['/api/consent', '/api/consent/agree'] as const;
export const RECORD_ROUTES = ['/api/consent/record'] as const;

/** The one email this server's Cloudflare Access lets in, or null (a private door has none). */
function accessEmail(dataDir: string): string | null {
  const c = readAccessConfig(dataDir);
  return 'config' in c ? c.config.email : null;
}

export async function consentRoutes(app: FastifyInstance, _ctx: Ctx, dataDir: () => string = () => DATA_DIR): Promise<void> {
  // The notice, the facts under it, and whether it has been agreed to. Signed in (the setup login at the consent step,
  // or anyone signed in after setup, to read it again); never before sign-in.
  app.get('/api/consent', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const w = readWording(dataDir());
    if (w === null) return reply.code(404).send({ error: 'This server has no notice to agree to.' });
    if ('error' in w) return reply.code(409).send({ error: `The notice on this server can't be shown: ${w.error}. Ask the person who set up this server.` });
    const { version, title, text, contact, sha256 } = w.wording;
    return { version, title, text, contact, sha256, facts: FACTS, agreed: agreedTo(dataDir(), sha256) };
  });

  // Agree to exactly the notice that was shown (its version and sha256 come back): only at the consent step of setup.
  app.post('/api/consent/agree', async (req, reply) => {
    const s = readSetup(dataDir());
    if (!s || s === 'broken' || s.stage !== 'consent') return reply.code(409).send({ error: 'There is nothing to agree to now. Reload the page.' });
    const w = readWording(dataDir());
    if (!w || 'error' in w) return reply.code(409).send({ error: 'The notice is gone or can\'t be read. Reload the page.' });
    const body = (req.body ?? {}) as { version?: unknown; sha256?: unknown };
    if (body.version !== w.wording.version || body.sha256 !== w.wording.sha256) return reply.code(409).send({ error: 'The notice changed while you were reading it. Reload the page and read it again.' });
    try {
      const entry = { version: w.wording.version, sha256: w.wording.sha256, agreedAt: new Date().toISOString(), email: accessEmail(dataDir()) };
      addRecord(dataDir(), entry);
      return { ok: true, entry };
    } catch (e) { return reply.code(500).send({ error: (e as Error).message }); }
  });

  // Your own record, as a file to keep or send to your teacher.
  app.get('/api/consent/record', async (_req, reply) => {
    const r = readRecord(dataDir());
    if ('error' in r) return reply.code(409).send({ error: r.error });
    const day = dayOf(new Date()); // the server's local day, not the UTC one
    return reply.header('Cache-Control', 'no-store').header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="consent-record-${day}.json"`)
      .send(JSON.stringify({ entries: r.entries }, null, 2) + '\n');
  });
}
