import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { browsers, type WindowShot } from '../services/browser.js';
import { capturePage, CaptureError } from '../services/pageCapture.js';
import { readRegularFile } from '../services/boardWatcher.js';
import { compares as sharedStore, previewAddress, previewTarget, saveShot, summary, type Compares, type PreviewTarget, type Snap } from '../services/beforeAfter.js';
import { uploadDirFor } from './v2.js';

/**
 * Before / after (services/beforeAfter.ts) for the Browser and Preview windows:
 *   POST /api/compare/before { session, win, kind: 'browser' | 'preview', port?, path?, width?, height? }
 *     "Snap before": a picture of the window now (a Browser window's tab as shown; a Preview window's page opened in
 *     CodeWorks' own browser at the window's size), saved in the session's uploads. -> { compare }
 *   POST /api/compare/after { session, win }   the same picture again (a Browser window's page is reloaded first). -> { compare }
 *   GET  /api/compare?session&win              the window's comparison, or null. -> { compare }
 *   GET  /api/compare/image?session&win&which=before|after   the picture itself (PNG).
 *   POST /api/compare/clear { session, win }   "Looks right": the comparison ends (its files stay in the uploads).
 * The Pick route (routes/v2.ts /api/browser/pick) starts a comparison too, with the window as it was when the picks went.
 */

export interface CompareDeps {
  /** What a Browser window's tab shows now (BrowserHub.windowShot). */
  windowShot(key: string): Promise<WindowShot | null>;
  /** That page again, reloaded and scrolled back (BrowserHub.afterShot). */
  afterShot(key: string, before: { url: string; scroll: { x: number; y: number } }): Promise<WindowShot | null>;
  /** A Preview window's page opened in CodeWorks' own browser, at this size: a PNG of what shows. */
  capture(url: string, size: { width: number; height: number }): Promise<{ png: Buffer; url: string; title: string }>;
  store?: Compares;
}

/** The page answered, but how it looks can't be read: say so in plain words (pageCapture's own messages are). */
const captureFailed = (e: unknown) => (e instanceof CaptureError ? e : new CaptureError(502, `The page couldn't be photographed: ${String((e as Error)?.message ?? e).split('\n')[0].slice(0, 200)}`));

export function comparePlugin(deps: CompareDeps) {
  const store = deps.store ?? sharedStore;
  return async function compareRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
    /** One picture at a time per window, and at most three at once (each one uses the shared browser). */
    const busy = new Set<string>();
    const MAX_BUSY = 3;

    const windowOf = (q: { session?: unknown; win?: unknown }) => {
      const session = typeof q.session === 'string' ? q.session : '';
      const key = `${session}:${typeof q.win === 'string' ? q.win : ''}`;
      return /^[\w-]{1,64}:[\w-]{1,64}$/.test(key) ? { session, key } : null;
    };

    /** A picture of the window: what a Browser window's tab shows, or a Preview window's page at its size. */
    const shoot = async (kind: 'browser' | 'preview', key: string, target: PreviewTarget | undefined, before?: Snap): Promise<WindowShot | null> => {
      if (kind === 'browser') return before ? deps.afterShot(key, before) : deps.windowShot(key);
      const t = target!;
      let got: { png: Buffer; url: string; title: string };
      try { got = await deps.capture(previewAddress(t), { width: t.width, height: t.height }); } catch (e) { throw captureFailed(e); }
      return { ...got, scroll: { x: 0, y: 0 }, width: t.width, height: t.height };
    };
    const snapOf = (file: string, s: WindowShot, at: number): Snap => ({ path: file, url: s.url, title: s.title.slice(0, 300), at, width: s.width, height: s.height, scroll: s.scroll });

    /** Run `fn` as this window's one picture in flight; 429 when one is already being taken. */
    const once = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
      if (busy.has(key)) throw Object.assign(new Error('A picture is already being taken for this window; wait a moment.'), { statusCode: 429 });
      if (busy.size >= MAX_BUSY) throw Object.assign(new Error('Other pictures are being taken right now; try again in a moment.'), { statusCode: 429 });
      busy.add(key);
      try { return await fn(); } finally { busy.delete(key); }
    };

    app.post('/api/compare/before', async (req, reply) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      const w = windowOf(b);
      if (!w) return reply.code(400).send({ error: 'Bad window' });
      const kind = b.kind === 'preview' ? 'preview' : 'browser';
      const view = ctx.sessions.get(w.session);
      if (!view?.cwd) return reply.code(404).send({ error: 'Unknown session' });
      const target = kind === 'preview' ? previewTarget(b) ?? undefined : undefined;
      if (kind === 'preview' && !target) return reply.code(400).send({ error: 'Open a page in the Preview first (on a port it can show: from 1024 up, not CodeWorks\' own or a blocked service).' });
      const dir = uploadDirFor(ctx, view); // a session with nowhere to save files: 409, before any picture is taken
      try {
        return await once(w.key, async () => {
          const shot = await shoot(kind, w.key, target);
          if (!shot) return reply.code(409).send({ error: 'This browser window has nothing open yet.' });
          const at = Date.now();
          const c = store.start({ key: w.key, sessionId: view.id, kind, from: 'snap', before: snapOf(saveShot(dir, 'before', shot.png, at), shot, at), ...(target ? { target } : {}) });
          return { compare: summary(c) };
        });
      } catch (e) {
        if (e instanceof CaptureError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    });

    app.post('/api/compare/after', async (req, reply) => {
      const w = windowOf((req.body ?? {}) as Record<string, unknown>);
      if (!w) return reply.code(400).send({ error: 'Bad window' });
      const c = store.get(w.key);
      if (!c) return reply.code(409).send({ error: 'This window has no before picture: press Snap before first.' });
      const view = ctx.sessions.get(w.session);
      if (!view?.cwd) return reply.code(404).send({ error: 'Unknown session' });
      const dir = uploadDirFor(ctx, view);
      try {
        return await once(w.key, async () => {
          const shot = await shoot(c.kind, w.key, c.target, c.before);
          if (!shot) return reply.code(409).send({ error: "This browser window's tab closed, so the after picture couldn't be taken. Open the page and press Snap before again." });
          const at = Date.now();
          const now = store.setAfter(w.key, snapOf(saveShot(dir, 'after', shot.png, at), shot, at));
          if (!now) return reply.code(409).send({ error: 'The comparison ended while the picture was being taken.' });
          return { compare: summary(now) };
        });
      } catch (e) {
        if (e instanceof CaptureError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
    });

    app.get('/api/compare', async (req, reply) => {
      const w = windowOf(req.query as Record<string, unknown>);
      if (!w) return reply.code(400).send({ error: 'Bad window' });
      return { compare: summary(store.get(w.key)) };
    });

    app.get('/api/compare/image', async (req, reply) => {
      const q = req.query as Record<string, unknown>;
      const w = windowOf(q);
      if (!w || (q.which !== 'before' && q.which !== 'after')) return reply.code(400).send({ error: 'Bad picture' });
      const snap = store.get(w.key)?.[q.which];
      // Only a picture this comparison saved, read without following a link put in its place.
      const png = snap ? readRegularFile(snap.path, 64 * 1024 * 1024) : null;
      if (!png) return reply.code(404).send({ error: 'That picture is gone.' });
      return reply.type('image/png').header('cache-control', 'no-store').send(png);
    });

    app.post('/api/compare/clear', async (req, reply) => {
      const w = windowOf((req.body ?? {}) as Record<string, unknown>);
      if (!w) return reply.code(400).send({ error: 'Bad window' });
      return { ok: store.clear(w.key) };
    });
  };
}

export default async function compareRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  await comparePlugin({
    windowShot: (key) => browsers.windowShot(key),
    afterShot: (key, before) => browsers.afterShot(key, before),
    // Read-only, as the Design board's Import page: only GETs, nothing that looks like an action, no popups.
    capture: async (url, size) => {
      const r = await browsers.withPage({ reach: 'ours', width: size.width, height: size.height }, (page) => capturePage(page, {
        url, viewport: size, fullPage: false, screenshot: true, reach: 'ours', isOurs: (h) => browsers.isOurs(h),
      }));
      if (!r.screenshot) throw new CaptureError(502, r.notes.find((n) => /screenshot/i.test(n)) ?? 'The page opened, but no picture of it could be taken.');
      return { png: Buffer.from(r.screenshot, 'base64'), url: r.finalUrl, title: r.title };
    },
  })(app, ctx);
}
