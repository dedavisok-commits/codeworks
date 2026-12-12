import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { looksSecret } from '../lib/secretish.js';
import { RETENTION_DEFAULTS, retention } from '../lib/retention.js';

/** Unpinned items kept by default; older ones drop off. The person may change it (Data and retention, lib/retention.ts). */
export const KEEP = RETENTION_DEFAULTS.clipboardKeep;
const keepNow = () => retention().clipboardKeep;
/** Pinned items allowed. */
export const MAX_PINS = 50;
/** Biggest copy that is kept (a whole log or file); larger copies are not saved rather than saved cut short. */
export const MAX_TEXT = 1024 * 1024;

interface Row { id: number; ts: number; text: string; source: string; pinned: number; secret: number }

/** What the list shows: a short preview, never the text of something that looks like a key or password. */
function listItem(r: Row) {
  return {
    id: r.id, ts: r.ts, source: r.source, pinned: !!r.pinned, secret: !!r.secret, length: r.text.length,
    preview: r.secret ? '' : r.text.slice(0, 400),
  };
}

const bad = (msg: string, statusCode = 400) => Object.assign(new Error(msg), { statusCode });

/** Clipboard history: everything copied inside CodeWorks, the last 50 plus pinned ones. */
export default async function clipboardRoutes(app: FastifyInstance, ctx: Ctx) {
  const db = ctx.db;
  const changed = () => ctx.bus.broadcast({ t: 'clipboard' }); // ids only travel by refetch; no text over the socket
  const idOf = (req: { params: unknown }) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id < 1) throw bad('Bad id');
    return id;
  };
  const row = (id: number) => {
    const r = db.prepare('SELECT * FROM clipboard WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw bad('That item is no longer in the clipboard history', 404);
    return r;
  };

  // Quiet log level: the search text is in this URL, and what the owner types to find a key must not reach the journal.
  app.get('/api/clipboard', { logLevel: 'warn' }, async (req) => {
    const q = String((req.query as { q?: string }).q ?? '').trim().slice(0, 200);
    const rows = db.prepare('SELECT * FROM clipboard ORDER BY pinned DESC, ts DESC').all() as Row[];
    // Hidden items match on where they were copied from, never on their text.
    const needle = q.toLowerCase();
    const hits = needle ? rows.filter((r) => (r.secret ? r.source : r.text).toLowerCase().includes(needle)) : rows;
    return { items: hits.map(listItem), keep: keepNow(), maxPins: MAX_PINS };
  });

  /** The full text: for pasting, and for "Show" on a hidden item. Never cached. */
  app.get('/api/clipboard/:id', async (req, reply) => {
    const r = row(idOf(req));
    reply.header('cache-control', 'no-store');
    return { id: r.id, text: r.text };
  });

  app.post('/api/clipboard', async (req) => {
    const b = (req.body ?? {}) as { text?: unknown; source?: unknown };
    if (typeof b.text !== 'string') throw bad('text is required');
    const source = typeof b.source === 'string' && /^[a-z-]{1,24}$/.test(b.source) ? b.source : 'other';
    if (!b.text.trim()) return { ok: true, saved: false };
    if (b.text.length > MAX_TEXT) return { ok: true, saved: false, reason: 'too large' };
    const hash = crypto.createHash('sha256').update(b.text).digest('hex');
    const now = Date.now();
    // Copying the same thing again moves it to the top instead of adding a second copy.
    const old = db.prepare('SELECT id FROM clipboard WHERE hash = ?').get(hash) as { id: number } | undefined;
    if (old) db.prepare('UPDATE clipboard SET ts = ?, source = ? WHERE id = ?').run(now, source, old.id);
    else db.prepare('INSERT INTO clipboard (ts, text, hash, source, secret) VALUES (?, ?, ?, ?, ?)').run(now, b.text, hash, source, looksSecret(b.text) ? 1 : 0);
    db.prepare(`DELETE FROM clipboard WHERE pinned = 0 AND id NOT IN (SELECT id FROM clipboard WHERE pinned = 0 ORDER BY ts DESC LIMIT ${keepNow()})`).run();
    changed();
    return { ok: true, saved: true };
  });

  app.put('/api/clipboard/:id', async (req) => {
    const id = idOf(req);
    const pinned = (req.body as { pinned?: unknown } | undefined)?.pinned;
    if (typeof pinned !== 'boolean') throw bad('pinned must be true or false');
    const r = row(id);
    if (pinned && !r.pinned) {
      const n = (db.prepare('SELECT COUNT(*) AS n FROM clipboard WHERE pinned = 1').get() as { n: number }).n;
      if (n >= MAX_PINS) throw bad(`You already have ${MAX_PINS} pinned items; unpin one first`, 409);
    }
    // An unpinned item counts as just used, so it stays (the oldest other item drops off instead).
    if (pinned) db.prepare('UPDATE clipboard SET pinned = 1 WHERE id = ?').run(id);
    else {
      const newest = (db.prepare('SELECT MAX(ts) AS t FROM clipboard').get() as { t: number | null }).t ?? 0;
      db.prepare('UPDATE clipboard SET pinned = 0, ts = ? WHERE id = ?').run(Math.max(Date.now(), newest + 1), id);
    }
    if (!pinned) db.prepare(`DELETE FROM clipboard WHERE pinned = 0 AND id NOT IN (SELECT id FROM clipboard WHERE pinned = 0 ORDER BY ts DESC LIMIT ${keepNow()})`).run();
    changed();
    return { ok: true };
  });

  app.delete('/api/clipboard/:id', async (req) => {
    db.prepare('DELETE FROM clipboard WHERE id = ?').run(idOf(req));
    changed();
    return { ok: true };
  });
}
