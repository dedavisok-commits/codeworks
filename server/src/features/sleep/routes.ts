import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../ctx.js';
import { personRefusal } from '../../lib/personCheck.js';
import type { FeatureHandle } from '../types.js';
import { sleeperFor } from './sleeper.js';
import type { SleepSettings } from './settings.js';
import { WAKE_COST, willDoText } from './words.js';

/**
 * Sleep's routes (`/api/sleep...`, behind the login). Reading is open to any signed-in call. Putting a session to sleep, waking
 * one (a wake costs usage) and pinning change what runs, so they need the person's own browser (lib/personCheck.ts), as the
 * Done gate's approve does: a Claude session never sleeps or wakes sessions, itself included.
 */
const body = (req: { body?: unknown }): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {});
const sid = (x: unknown): string => (typeof x === 'string' && x.length > 0 && x.length <= 64 ? x : '');

export async function routes(app: FastifyInstance, ctx: Ctx, f: FeatureHandle<SleepSettings>): Promise<void> {
  const sleeper = () => sleeperFor(ctx, f);
  const labelOf = (id: string) => ctx.sessions.nameOf(id) ?? ctx.sessions.get(id)?.tmux ?? id.slice(0, 8);

  /** The sleeping sessions, the pins, and (with ?id=) what Sleep now would do for one session, said before it does it. */
  app.get('/api/sleep', async (req) => {
    const id = sid((req.query as { id?: unknown }).id);
    const asleep = ctx.sessions.sleepingIds().flatMap((x) => {
      const rec = ctx.sessions.sleeperOf(x);
      return rec ? [{ id: x, label: labelOf(x), at: rec.at, auto: rec.auto === true }] : [];
    });
    const base = { settings: f.settings(), asleep, pinned: Object.keys(sleeper().pins()), waitingToWake: sleeper().waiting(), wakeCost: WAKE_COST };
    if (!id) return base;
    const v = await sleeper().verdict(id, 0);
    return { ...base, session: { id, label: labelOf(id), canSleep: v.ok, ...(v.ok ? { text: willDoText(labelOf(id)) } : { why: v.why, text: `Not now: ${v.text}.` }) } };
  });

  app.post('/api/sleep/now', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can put a session to sleep, in CodeWorks. ${no}` });
    const id = sid(body(req).id);
    if (!id) return reply.code(400).send({ error: 'Name the session (its id).' });
    try {
      const r = await sleeper().sleep(id);
      if (!r.ok) return reply.code(409).send({ error: `It was left awake: ${r.text}.`, why: r.why });
      return { ok: true };
    } catch (e) { return reply.code((e as { statusCode?: number }).statusCode ?? 500).send({ error: (e as Error).message }); }
  });

  app.post('/api/sleep/wake', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can wake a session, in CodeWorks. ${no}` });
    const b = body(req);
    const id = sid(b.id);
    if (!id) return reply.code(400).send({ error: 'Name the session (its id).' });
    const text = typeof b.text === 'string' && b.text.trim() ? b.text : undefined;
    if (text && text.length > 20_000) return reply.code(400).send({ error: 'That message is too long (over 20,000 characters).' });
    try { return { ok: true, ...(await sleeper().wake(id, text)) }; }
    catch (e) { return reply.code((e as { statusCode?: number }).statusCode ?? 500).send({ error: (e as Error).message }); }
  });

  app.post('/api/sleep/pin', async (req, reply) => {
    const no = await personRefusal(ctx, req);
    if (no) return reply.code(403).send({ error: `Only you can pin a session, in CodeWorks. ${no}` });
    const b = body(req);
    const id = sid(b.id);
    if (!id || !ctx.sessions.get(id)) return reply.code(404).send({ error: "That session isn't known." });
    if (typeof b.pinned !== 'boolean') return reply.code(400).send({ error: 'pinned is true or false.' });
    sleeper().setPin(id, b.pinned);
    return { ok: true, pinned: Object.keys(sleeper().pins()) };
  });
}
