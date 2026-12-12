import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import type { Ctx } from '../ctx.js';
import { browsers, sameAddress, type WindowShot } from '../services/browser.js';
import { fileStamp, pngSize } from '../services/beforeAfter.js';
import { isPng, MAX_PICTURE_BYTES } from '../services/markup.js';
import { cleanNext, cleanNotes, cleanPlace, Freezes, GOTO_PAGE_JS, markupMessage, MAX_NOTES, NEXT_PAGE_JS, PAGE_PLACE_JS, PICTURES_READY_JS, type PagePlace } from '../services/pageMarkup.js';
import { uploadDirFor, uniqueDest } from './v2.js';

/**
 * Mark up a page (services/pageMarkup.ts), for the Browser window (the Preview window's Mark up opens its page there):
 *   POST /api/browser/markup/freeze { session, win }   a lossless picture of what the window shows, kept in memory.
 *        -> { token, width, height, url, title, place }
 *   GET  /api/browser/markup/picture?session&win&token  that picture (PNG, never cached).
 *   POST /api/browser/markup/next { session, win, url?, place?, at?, id? }  the tab moves on to the next page picture, or one
 *        screen down. url, place and at are the frozen page's address, page number and the server time it was taken: when
 *        the tab is blank or shows another address (the browser restarted), url is opened first (through the browser's
 *        request gate) and, with a place, that page picture is shown before moving on from it. With no tab yet (the browser
 *        is starting again) it answers 503 { code: 'starting' }; a page that can't be opened again, 409 { code: 'reopen' }.
 *        id: the window's id for this move; a repeat with the same id gets the first answer and moves nothing.
 *        -> { moved: 'picture' | 'screen' | 'last', reopened? } ('last': it was the last page picture, or one screen down
 *        changed nothing; reopened: the page had to be opened again and could not be put back where it was, so it is at
 *        its top)
 *   POST /api/browser/markup/send  multipart: fields session, win, token, sheet, notes (JSON [{ n, text }]), pens,
 *        highlights, id (the window's id for this send: a repeat gets the first answer and saves nothing), then the marked picture (a PNG the size of the frozen one) as `file`. It is saved in the session's
 *        uploads folder as markup-<time>-<sheet>.png. -> { text, path } (the window puts text in the message box).
 *        When the picture is no longer kept (CodeWorks restarted) it answers 409 { error, code: 'gone' }: the window puts
 *        its own copy of the picture back with refreeze and sends again.
 *   POST /api/browser/markup/refreeze  multipart: fields session, win, url, title, place (JSON or empty), then the frozen
 *        picture the window kept (a PNG) as `file`. It is kept again like a freeze. -> { token, width, height, url, title, place }
 */

export interface PageMarkupDeps {
  /** What a Browser window's tab shows now (BrowserHub.windowShot); null when it has nothing open. */
  shot(key: string): Promise<WindowShot | null>;
  /** Which page picture the tab shows (PAGE_PLACE_JS), when the page is made of them. */
  place(key: string): Promise<PagePlace | null>;
  /** Move the tab on (NEXT_PAGE_JS, else one screen down); null when the window has no tab. */
  next(key: string): Promise<'picture' | 'screen' | 'last' | null>;
  /** What the window's tab shows now ('' while blank) and when the tab was opened (ms); null when it has no tab. */
  tabInfo?(key: string): { url: string; created: number } | null;
  /** Open `url` again in the window's tab (through the browser's request gate) and wait for it to load (25 s at most). */
  reopen?(key: string, url: string): Promise<'opened' | 'refused' | 'failed' | null>;
  /** Bring page picture `n` to the top of the window (8 s at most); true when that page is the one shown now. */
  goToPage?(key: string, n: number): Promise<boolean>;
  freezes?: Freezes;
}

export { sameAddress };

/** A request id the window made (a repeated Send or Next page carries the one it had): letters, digits, - and _. */
const requestId = (v: unknown): string => (typeof v === 'string' && /^[\w-]{8,64}$/.test(v) ? v : '');

/** The answers to requests that carried an id, kept for a while so a repeat (a slow upload that did finish, a move whose answer was lost) gets the first answer instead of doing it again. */
class Memo<T> {
  private m = new Map<string, { at: number; v: T }>();
  constructor(private maxAge = 10 * 60_000, private max = 200) {}
  get(k: string): T | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (Date.now() - e.at > this.maxAge) { this.m.delete(k); return undefined; }
    return e.v;
  }
  set(k: string, v: T) {
    this.m.set(k, { at: Date.now(), v });
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
  delete(k: string) { this.m.delete(k); }
}

export function pageMarkupPlugin(deps: PageMarkupDeps) {
  const freezes = deps.freezes ?? new Freezes();
  return async function pageMarkupRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
    const windowOf = (q: { session?: unknown; win?: unknown }) => {
      const session = typeof q.session === 'string' ? q.session : '';
      const win = typeof q.win === 'string' ? q.win : '';
      const key = `${session}:${win}`;
      // A console job's browser tab is the console helper's, not a Browser window to mark up.
      if (win.startsWith('console-')) return null;
      return /^[\w-]{1,64}:[\w-]{1,64}$/.test(key) ? { session, key } : null;
    };
    /** One picture or move at a time per window (a double click on Next page must not skip a page), and at most three at
     *  once in all: every window's pictures come from the one shared browser. */
    const busy = new Set<string>();
    const MAX_BUSY = 3;
    const once = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
      if (busy.has(key)) throw Object.assign(new Error('Still busy with the last page; wait a moment.'), { statusCode: 429 });
      if (busy.size >= MAX_BUSY) throw Object.assign(new Error('Other pictures are being taken right now; try again in a moment.'), { statusCode: 429 });
      busy.add(key);
      try { return await fn(); } finally { busy.delete(key); }
    };

    app.post('/api/browser/markup/freeze', async (req, reply) => {
      const w = windowOf((req.body ?? {}) as Record<string, unknown>);
      if (!w) return reply.code(400).send({ error: 'Bad window' });
      const view = ctx.sessions.get(w.session);
      if (!view?.cwd) return reply.code(404).send({ error: 'Unknown session' });
      uploadDirFor(ctx, view); // a session with nowhere to save the marked page says so now, before any marking
      return once(w.key, async () => {
        const shot = await deps.shot(w.key);
        if (!shot) return reply.code(409).send({ error: 'This browser window has nothing open yet.' });
        const place = await deps.place(w.key).catch(() => null);
        const f = freezes.put({ key: w.key, png: shot.png, url: shot.url, title: shot.title.slice(0, 300), place });
        return { token: f.token, width: f.width, height: f.height, url: f.url, title: f.title, place: f.place, at: f.at };
      });
    });

    app.get('/api/browser/markup/picture', async (req, reply) => {
      const q = req.query as Record<string, unknown>;
      const w = windowOf(q);
      if (!w) return reply.code(400).send({ error: 'Bad window' });
      const f = freezes.get(w.key, q.token);
      if (!f) return reply.code(404).send({ error: 'That picture is gone; press Mark up again.' });
      reply.header('Content-Type', 'image/png');
      reply.header('Cache-Control', 'no-store');
      return reply.send(f.png);
    });

    // Time for one Next page, worst case: opening the page again (25 s in all, waits included) + finding its page picture again
    // (8 s, then the try in progress, about 5 s more) + the move itself (about 27 s) is about 65 s: under the window's own limit
    // of 75 s. A retry that comes anyway (the window gave up early, or asked again after a lost answer) carries the move's id
    // and joins the move still running, or gets its answer; without an id it meets the 429 'busy' and waits.
    const moves = new Memo<Promise<{ code: number; body: unknown }>>();
    app.post('/api/browser/markup/next', async (req, reply) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const w = windowOf(body);
      if (!w) return reply.code(400).send({ error: 'Bad window' });
      if (!ctx.sessions.get(w.session)?.cwd) return reply.code(404).send({ error: 'Unknown session' });
      // The frozen page's address, page number and time: used when the tab no longer shows that page.
      const url = typeof body.url === 'string' && body.url.length <= 2048 && /^https?:\/\//i.test(body.url) ? body.url : '';
      const place = cleanPlace(body.place);
      const at = typeof body.at === 'number' && Number.isFinite(body.at) ? body.at : 0;
      const id = requestId(body.id);
      const run = (): Promise<{ code: number; body: unknown }> => once(w.key, async () => {
        let reopened = false;
        const info = url ? deps.tabInfo?.(w.key) ?? null : null;
        // No tab yet: the browser has just restarted and the window has not reconnected. Not an answer; the window waits and asks again.
        if (url && deps.tabInfo && !info) return { code: 503, body: { error: 'The browser is starting again; the page moves on as soon as it is ready.', code: 'starting' } };
        if (url && info && deps.reopen) {
          // Another address (or none): the browser restarted, or the page went somewhere else. Open the page again first.
          const away = !info.url || !sameAddress(info.url, url);
          // The same address in a tab opened after the picture was taken: it came back at the top of the page.
          const newer = !!at && info.created > at;
          if (away) {
            const r = await deps.reopen(w.key, url);
            if (r === 'refused' || r === 'failed') return { code: 409, body: { error: "The browser couldn't open that page again, so nothing moved. Your marks are kept: press Next page to try again, or open the page in the browser by hand.", code: 'reopen' } };
          }
          // Whenever the window says which page picture it was marking, that page is shown before moving on from it: the tab
          // may be on the one after (an earlier Next page of this window got there first) or back at the top (a restart).
          let placed = false;
          if (place && deps.goToPage) {
            const cur = away || newer ? null : await deps.place(w.key).catch(() => null);
            placed = cur?.n === place.n || await deps.goToPage(w.key, place.n).catch(() => false);
          }
          if (away || newer) reopened = !placed;
        }
        const moved = await deps.next(w.key);
        if (!moved) return { code: 409, body: { error: 'This browser window has nothing open yet.' } };
        return { code: 200, body: reopened ? { moved, reopened: true } : { moved } };
      });
      let p: Promise<{ code: number; body: unknown }>;
      if (id) {
        const k = `${w.key}:${id}`;
        const seen = moves.get(k);
        if (seen) p = seen;
        else {
          p = run(); moves.set(k, p);
          // Only a move that happened is remembered; anything else may be asked again with the same id.
          p.then((r) => { if (r.code !== 200) moves.delete(k); }, () => moves.delete(k));
        }
      } else p = run();
      const r = await p;
      return reply.code(r.code).send(r.body);
    });

    app.post('/api/browser/markup/refreeze', async (req, reply) => {
      const fields: Record<string, string> = {};
      let png: Buffer | null = null;
      for await (const part of req.parts({ limits: { fileSize: MAX_PICTURE_BYTES + 1, files: 1, fields: 10, fieldSize: 64 * 1024 } })) {
        if (part.type === 'field') { fields[part.fieldname] = String(part.value ?? ''); continue; }
        try { png = await part.toBuffer(); } catch { png = null; }
        if (!png || part.file.truncated) return reply.code(413).send({ error: 'The picture is larger than 50 MB; nothing was kept.' });
      }
      const w = windowOf(fields);
      if (!w) return reply.code(400).send({ error: 'Bad window' });
      if (!ctx.sessions.get(w.session)?.cwd) return reply.code(404).send({ error: 'Unknown session' });
      if (!png || !isPng(png) || !pngSize(png)) return reply.code(415).send({ error: 'The picture must be a PNG.' });
      const title = fields.title ?? '', url = fields.url ?? '';
      if (title.length > 300) return reply.code(400).send({ error: 'The page title is too long.' });
      // The same kind of address Next page opens again: http(s) only, on one line.
      if (!url || url.length > 2048 || !/^https?:\/\/[^\s\x00-\x1f\x7f]+$/i.test(url)) return reply.code(400).send({ error: 'The page address must be an http(s) address, on one line, of at most 2048 characters.' });
      const place = (() => { if (!fields.place) return null; try { return cleanPlace(JSON.parse(fields.place)); } catch { return null; } })();
      const f = freezes.put({ key: w.key, png, url, title: title.replace(/[\x00-\x1f\x7f]+/g, ' '), place });
      return { token: f.token, width: f.width, height: f.height, url: f.url, title: f.title, place: f.place };
    });

    const sends = new Memo<{ text: string; path: string }>();
    app.post('/api/browser/markup/send', async (req, reply) => {
      const fields: Record<string, string> = {};
      let png: Buffer | null = null;
      for await (const part of req.parts({ limits: { fileSize: MAX_PICTURE_BYTES + 1, files: 1, fields: 10, fieldSize: 8 * 1024 * 1024 } })) {
        if (part.type === 'field') { fields[part.fieldname] = String(part.value ?? ''); continue; }
        try { png = await part.toBuffer(); } catch { png = null; }
        if (!png || part.file.truncated) return reply.code(413).send({ error: 'The marked picture is larger than 50 MB; nothing was saved.' });
      }
      const w = windowOf(fields);
      if (!w) return reply.code(400).send({ error: 'Bad window' });
      const view = ctx.sessions.get(w.session);
      if (!view?.cwd) return reply.code(404).send({ error: 'Unknown session' });
      // A repeat of a send that did go (the upload finished but its answer was lost): the first answer, saved once.
      const id = requestId(fields.id);
      const again = id ? sends.get(`${w.key}:${id}`) : undefined;
      if (again) return again;
      const f = freezes.get(w.key, fields.token);
      // `code`: the window puts its own copy of the picture back (refreeze) and sends again; the words are for a window that can't.
      if (!f) return reply.code(409).send({ error: 'That page\'s picture is gone (CodeWorks restarted, or it was long ago). Press Mark up again.', code: 'gone' });
      if (!png || !isPng(png)) return reply.code(415).send({ error: 'The marked picture must be a PNG.' });
      // The marked picture is the frozen one with drawings on it: the same size, or it isn't what the owner marked.
      const head = pngSize(png);
      if (!head || head.width !== f.width || head.height !== f.height) return reply.code(400).send({ error: 'The marked picture is not the size of the page\'s picture.' });
      const notes = (() => { try { return cleanNotes(JSON.parse(fields.notes ?? '[]')); } catch { return null; } })();
      if (!notes) return reply.code(400).send({ error: `The notes couldn't be read (at most ${MAX_NOTES} notes on one page). Nothing was saved.` });
      const num = (v: string | undefined, max: number) => { const n = Number(v); return Number.isInteger(n) && n >= 0 && n <= max ? n : 0; };
      const sheet = Math.max(1, num(fields.sheet, 10_000));
      const dir = uploadDirFor(ctx, view);
      const dest = uniqueDest(dir, `markup-${fileStamp()}-${sheet}.png`);
      fs.writeFileSync(dest, png, { flag: 'wx', mode: 0o644 });
      freezes.drop(f.token);
      const text = markupMessage({ url: f.url, title: f.title, place: f.place, sheet, shot: dest, pens: num(fields.pens, 100_000), highlights: num(fields.highlights, 100_000) }, notes);
      const out = { text, path: dest };
      if (id) sends.set(`${w.key}:${id}`, out);
      return out;
    });
  };
}

/** `p`, or `fallback` once `ms` have passed: a page that never answers (its own scripts can stall an evaluate) holds nothing up. */
export function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.catch(() => fallback), new Promise<T>((res) => { timer = setTimeout(() => res(fallback), ms); })]).finally(() => clearTimeout(timer));
}

/** The tab's own page, by what it runs: the page scripts, and one screen down for a page without page pictures. */
export default async function pageMarkupRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const PAGE_MS = 3000;
  await pageMarkupPlugin({
    shot: async (key) => {
      // A page still loading (the Preview window's Mark up opens its page first) is photographed once it has loaded.
      await browsers.withTab(key, (page) => page.waitForLoadState('load', { timeout: 8000 })).catch(() => undefined);
      return browsers.windowShot(key);
    },
    tabInfo: (key) => browsers.tabInfo(key),
    reopen: (key, url) => browsers.reopen(key, url),
    goToPage: (key, n) => gotoPage(key, n, 8000),
    place: async (key) => cleanPlace(await browsers.withTab(key, (page) => within(page.evaluate(PAGE_PLACE_JS), PAGE_MS, null)).catch(() => null)),
    next: (key) => browsers.withTab(key, async (page) => {
      const r = cleanNext(await within(page.evaluate(NEXT_PAGE_JS), PAGE_MS, 'none'));
      if (r === 'last') return 'last' as const;
      if (r === 'none') {
        // Not a document of page pictures (a PDF in Chrome's own viewer, a long page): one screen down, under the mouse
        // in the middle of the window, so the part that scrolls (the viewer, a scrolling box) is the one that moves. When
        // the window looks just the same afterwards, the end has been reached.
        const size = await within(page.evaluate('({ w: window.innerWidth, h: window.innerHeight })'), PAGE_MS, null) as { w?: number; h?: number } | null;
        const w = Number(size?.w) || 1280, h = Number(size?.h) || 800;
        const before = await page.screenshot({ type: 'png', timeout: 10_000 }).catch(() => null);
        await page.mouse.move(Math.round(w / 2), Math.round(h / 2));
        await page.mouse.wheel(0, Math.round(h * 0.85));
        await new Promise((res) => setTimeout(res, 450));
        const after = await page.screenshot({ type: 'png', timeout: 10_000 }).catch(() => null);
        if (before && after && before.equals(after)) return 'last' as const;
        return 'screen' as const;
      }
      // The page draws where it moved to (a page picture loaded as it scrolls in) before the next picture: up to 2 s.
      for (let i = 0; i < 8; i++) {
        await new Promise((res) => setTimeout(res, 250));
        if (await within(page.evaluate(PICTURES_READY_JS), 1000, true)) break;
      }
      return 'picture' as const;
    }),
  })(app, ctx);
}

/** Page picture `n` of a document shown as page pictures, brought to the top (tried until `budgetMs` has passed: a page that has just loaded lays its pages out late). True when it is the page shown. */
async function gotoPage(key: string, n: number, budgetMs: number): Promise<boolean> {
  const until = Date.now() + budgetMs;
  do {
    const r = await browsers.withTab(key, async (page) => {
      await within(page.evaluate(GOTO_PAGE_JS(n)), 2000, 'none');
      await new Promise((res) => setTimeout(res, 250));
      return cleanPlace(await within(page.evaluate(PAGE_PLACE_JS), 2000, null));
    }).catch(() => null);
    if (r?.n === n) return true;
    await new Promise((res) => setTimeout(res, 500));
  } while (Date.now() < until);
  return false;
}
