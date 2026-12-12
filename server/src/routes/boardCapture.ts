import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import type { Page } from 'playwright-core';
import type { Ctx } from '../ctx.js';
import { browsers, isCodeWorksAddress } from '../services/browser.js';
import { LocalSites, discoverServers, isLocalHost, ourServerFor, readApache, type OurServer } from '../services/localSites.js';
import { CaptureError, capturePage, captureShownPage, looksLikeAction, parseCaptureRequest, sourceFor, type CaptureResult, type PathKind, type SourceDeps } from '../services/pageCapture.js';
import { boxName } from '../lib/owner.js';

/**
 * Design board "Import page". POST /api/boards/capture opens a page in the server-side browser (the Browser window's,
 * so it is logged in wherever the owner logged in there), reads its layout, takes a screenshot and names the file that
 * serves it; the board draws it as editable shapes. Read-only, see services/pageCapture.ts.
 */

export interface CaptureRouteDeps {
  /** A fresh page in the shared browser, behind its request gate (BrowserHub.withPage). */
  withPage<T>(o: { reach: 'ours' | 'world'; width: number; height: number }, fn: (page: Page) => Promise<T>): Promise<T>;
  /** This server or one of our servers? (BrowserHub.isOurs) */
  isOurs(host: string): Promise<boolean>;
  /** What a Browser window shows right now, or null when it has nothing open (BrowserHub.withTab). */
  withTab?<T>(key: string, fn: (page: Page) => Promise<T>): Promise<T | null>;
  /** Replacements for how the page's source file is looked up (tests). */
  source?: Partial<SourceDeps>;
}

const MAX_RUNNING = 2;
const MAX_WAITING = 4;

const pathKind = (p: string): PathKind => {
  try { const st = fs.statSync(p); return st.isFile() ? 'file' : st.isDirectory() ? 'dir' : null; } catch { return null; }
};

export function boardCapturePlugin(deps: CaptureRouteDeps) {
  return async function boardCaptureRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
    // Each import opens a page in the one shared browser: two at a time, a few more waiting.
    let running = 0;
    const waiting: Array<() => void> = [];
    const acquire = async (): Promise<boolean> => {
      if (running < MAX_RUNNING) { running++; return true; }
      if (waiting.length >= MAX_WAITING) return false;
      await new Promise<void>((resolve) => waiting.push(resolve)); // the slot is handed over by release()
      return true;
    };
    const release = () => { const next = waiting.shift(); if (next) next(); else running--; };

    const projects = () => (ctx.snapshot.projects ?? []) as Array<{ path: string; name: string }>;
    const sites = new LocalSites({ labels: () => ctx.kv.get<Record<string, string>>('portLabels', {}), projects });
    const sourceDeps = async (): Promise<SourceDeps> => {
      const servers = ctx.kv.get<OurServer[] | null>('ourServers', null) ?? (await discoverServers(projects()).catch(() => []));
      return {
        vhosts: readApache(),
        projects: projects(),
        isLocal: isLocalHost,
        ourServer: (host) => ourServerFor(host, servers),
        kind: pathKind,
        devServer: async (port) => {
          const p = (await sites.ports()).find((x) => x.port === port && x.kind === 'dev');
          return p ? { label: p.label, cwd: p.cwd, detail: p.detail } : null;
        },
        ...deps.source,
      };
    };

    /**
     * POST /api/boards/capture { project, url, viewport: { width, height }, fullPage?, reach?, screenshot? }
     *   -> CaptureResult + source. 400 bad input or an address that does something (logout, delete...), 403 blocked
     *   by reach or a CodeWorks port, 429 busy, 502 the page failed to load (with the reason), 504 too slow.
     */
    app.post('/api/boards/capture', async (req, reply) => {
      let r: ReturnType<typeof parseCaptureRequest>;
      try { r = parseCaptureRequest(req.body); } catch (e) {
        if (e instanceof CaptureError) return reply.code(e.status).send({ error: e.message });
        throw e;
      }
      try { ctx.sessions.resolveProjectDir(r.project); } catch (e) { return reply.code(400).send({ error: (e as Error).message }); }
      const target = new URL(r.url);
      if (isCodeWorksAddress(target)) return reply.code(403).send({ error: `${target.host} is CodeWorks itself; its own browser can't open it.` });
      const action = looksLikeAction(target);
      if (action) return reply.code(400).send({ error: `That address looks like an action (${action}), not a page. An import only opens pages; use a Browser window if you really mean to open it.` });
      if (r.reach === 'ours' && !(await deps.isOurs(target.hostname))) {
        return reply.code(403).send({ error: `"Our sites" is on, so ${target.hostname} (not ${boxName()} or one of our servers) can't be imported. Switch to "Open to the world" to import it.` });
      }
      if (!(await acquire())) return reply.code(429).send({ error: 'Other page imports are still running; try again in a moment.' });
      let result: CaptureResult;
      try {
        result = await deps.withPage({ reach: r.reach, width: r.viewport.width, height: r.viewport.height }, (page) => capturePage(page, {
          url: r.url, viewport: r.viewport, fullPage: r.fullPage, screenshot: r.screenshot, reach: r.reach, isOurs: (h) => deps.isOurs(h),
        }));
      } catch (e) {
        if (e instanceof CaptureError) return reply.code(e.status).send({ error: e.message });
        throw e;
      } finally { release(); }
      try { result.source = await sourceFor(result.finalUrl, await sourceDeps()); } catch (e) { req.log.warn({ err: e }, 'board capture: could not work out the source file'); }
      return result;
    });

    /**
     * POST /api/browser/capture { session, win, fullPage? (default true), screenshot? (default true) } -> CaptureResult
     *   + source: the Browser window's "To Design board". Reads that window's page as shown (no reload: logged in,
     *   scrolled, dialogs open). 409 when the window has nothing open.
     */
    app.post('/api/browser/capture', async (req, reply) => {
      const b = (req.body ?? {}) as { session?: unknown; win?: unknown; fullPage?: unknown; screenshot?: unknown };
      const key = `${typeof b.session === 'string' ? b.session : ''}:${typeof b.win === 'string' ? b.win : ''}`;
      if (!/^[\w-]{1,64}:[\w-]{1,64}$/.test(key) || !deps.withTab) return reply.code(400).send({ error: 'Bad window' });
      if (!(await acquire())) return reply.code(429).send({ error: 'Other page imports are still running; try again in a moment.' });
      let result: CaptureResult | null;
      try {
        result = await deps.withTab(key, (page) => captureShownPage(page, { fullPage: b.fullPage !== false, screenshot: b.screenshot !== false }));
      } catch (e) {
        if (e instanceof CaptureError) return reply.code(e.status).send({ error: e.message });
        throw e;
      } finally { release(); }
      if (!result) return reply.code(409).send({ error: 'This browser window has nothing open yet.' });
      try { result.source = await sourceFor(result.finalUrl, await sourceDeps()); } catch (e) { req.log.warn({ err: e }, 'browser capture: could not work out the source file'); }
      return result;
    });
  };
}

export default async function boardCaptureRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  await boardCapturePlugin({ withPage: (o, fn) => browsers.withPage(o, fn), isOurs: (host) => browsers.isOurs(host), withTab: (key, fn) => browsers.withTab(key, fn) })(app, ctx);
}
