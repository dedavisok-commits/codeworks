import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import type { Page } from 'playwright-core';
import type { Ctx } from '../../ctx.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { browsers, isCodeWorksAddress } from '../../services/browser.js';
import { LocalSites, isLocalHost, type WebPort } from '../../services/localSites.js';
import { looksLikeAction } from '../../services/pageCapture.js';
import { scanRootsOf } from '../../services/projects.js';
import { projectFolderOf } from '../../services/sessions.js';
import { ownCopyAt } from '../own-copies/record.js';
import { redact } from '../../services/stepDetail.js';
import { A11yError, checkPage, type PageCheck } from './run.js';

/**
 * `POST /api/a11y-check { project, port, path }`, behind the login and the person's own press (personRefusal: a Claude
 * session's program can't start it). The page is one the project itself serves: a port Preview's Detected ports ties to this very
 * project (an Apache site of it or its dev server), on this server, never CodeWorks' own ports, never an address that looks like an
 * action. It is opened through CodeWorks' server browser (BrowserHub.withPage, reach "our sites"), two checks at a time, a few
 * waiting (a waiting one is dropped when its client goes away). Not strictly read-only: requests that send data are held back, but GETs happen
 * with the browser's logins and the page's scripts run. The answer is data for the person; it goes to a session only when the person presses Send to Claude.
 */

export interface A11yDeps {
  /** A fresh page in the shared browser, behind its request gate (BrowserHub.withPage). */
  withPage<T>(o: { reach: 'ours' | 'world'; width: number; height: number }, fn: (page: Page) => Promise<T>): Promise<T>;
  /** The web ports Preview lists for a project (LocalSites.webPorts). */
  ports(projectPath: string): Promise<WebPort[]>;
  /** Shorter waits (tests). */
  loadMs?: number;
  runMs?: number;
}

const MAX_RUNNING = 2;
const MAX_WAITING = 4;
const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const real = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };

/** The address to open, from the port and path the person picked: always http(s) on this server, at the port's own address. */
export async function pageUrl(port: unknown, pagePath: unknown, listed: WebPort | undefined): Promise<string> {
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) throw bad(400, 'port must be a number from 1024 to 65535');
  const p = pagePath === undefined || pagePath === '' ? '/' : pagePath;
  if (typeof p !== 'string' || p.length > 500 || !p.startsWith('/') || p.startsWith('//') || /[\u0000-\u001f\u007f\\]/.test(p) || p.includes('#')) {
    throw bad(400, 'path must start with a single / and be a plain page address (no # part, at most 500 characters)');
  }
  let origin = `http://127.0.0.1:${port}`;
  if (listed?.url) {
    try {
      const u = new URL(listed.url);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && (await isLocalHost(u.hostname))) origin = u.origin;
    } catch { /* keep the plain address */ }
  }
  const u = new URL(origin + p);
  if (u.origin !== origin) throw bad(400, 'path must stay on the same server');
  if (isCodeWorksAddress(u)) throw bad(403, `${u.host} is CodeWorks itself; its own browser can't open it.`);
  const action = looksLikeAction(u);
  if (action) throw bad(400, `That address looks like an action (${action}), not a page. The check only opens pages.`);
  return u.href;
}

export function a11yRoutes(deps: A11yDeps) {
  return async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
    let running = 0;
    const waiting: Array<() => void> = [];
    /**
     * A place to run: 'run' when taken, 'full' when the line is full, 'gone' when the client went away while waiting (then nothing
     * is taken). The client is watched through the response, not the request: Node closes a request stream as soon as its body
     * has been read, so the request's own 'close' and `destroyed` say nothing about the connection.
     */
    const acquire = async (res: ServerResponse): Promise<'run' | 'full' | 'gone'> => {
      if (running < MAX_RUNNING) { running++; return 'run'; }
      if (waiting.length >= MAX_WAITING) return 'full';
      if (res.writableEnded || res.destroyed || res.socket?.destroyed) return 'gone';
      return new Promise<'run' | 'gone'>((resolve) => {
        const give = () => { res.off('close', left); resolve('run'); }; // the place is handed over by release()
        const left = () => { const k = waiting.indexOf(give); if (k >= 0) { waiting.splice(k, 1); resolve('gone'); } };
        waiting.push(give);
        res.once('close', left);
      });
    };
    const release = () => { const next = waiting.shift(); if (next) next(); else running--; };

    app.post('/api/a11y-check', async (req, reply) => {
      try {
        const no = await personRefusal(ctx, req);
        if (no) throw bad(403, `The Accessibility check starts only from your own press in CodeWorks. ${no}`);
        const b = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as { project?: unknown; port?: unknown; path?: unknown };
        if (typeof b.project !== 'string' || !path.isAbsolute(b.project)) throw bad(400, 'project must be an absolute folder path');
        let dir: string;
        try { dir = ctx.sessions.resolveProjectDir(b.project); } catch (e) { throw bad(400, (e as Error).message); }
        // An own copy (outside every project root, checked by resolveProjectDir) belongs to its project, as Sessions.folderOf has it.
        const copy = ownCopyAt(dir);
        const folder = projectFolderOf(copy ? copy.project : dir, scanRootsOf(ctx.settings.get()));
        if (!folder) throw bad(400, "That folder isn't a project folder (it is a project root or isn't inside one).");
        const locked = lockedWhy(folder.path) ?? skippedWhy(folder.path);
        if (locked) throw bad(403, `CodeWorks doesn't read that folder: ${typeof locked === 'string' ? locked : 'it is locked'}.`);
        // The port must be one Preview ties to this very project: its dev server, or an Apache site whose folder is in it
        // (in an own-copy session, also the copy's own dev server, which Preview ties to the copy's folder).
        const mine = new Set([real(folder.path), ...(copy ? [real(copy.path)] : [])]);
        const listed = (await deps.ports(folder.path)).find((p) => p.port === b.port && !!p.projectPath && mine.has(real(p.projectPath)));
        if (!listed) throw bad(403, `Port ${typeof b.port === 'number' ? b.port : '?'} isn't a web server of this project that CodeWorks can see (Preview's Detected ports lists the ones it can). Only a page the project itself serves is checked.`);
        const url = await pageUrl(b.port, b.path, listed);
        const start = new URL(url);
        const place = await acquire(reply.raw);
        if (place === 'gone') return reply; // the client went away while queued: nothing is run
        if (place === 'full') throw bad(429, 'Other accessibility checks are still running; try again in a moment.');
        let result: PageCheck;
        try {
          result = await deps.withPage({ reach: 'ours', width: 1280, height: 900 }, (page) => checkPage(page, {
            url,
            // Where it ended up must still be this page's own server: no redirect or script moves the check somewhere else.
            allowFinal: async (fu) => (fu.origin === start.origin ? null : `The page went on to ${fu.host}, which is not this project's server, so it was not checked.`),
            loadMs: deps.loadMs, runMs: deps.runMs,
          }));
        } finally { release(); }
        // Masked once more on the way out: the title is the page's own text.
        return { project: folder.path, ...result, title: redact(result.title).replace(/\s+/g, ' ').trim().slice(0, 200) };
      } catch (e) {
        const code = e instanceof A11yError ? e.status : (e as { statusCode?: number }).statusCode;
        if (!code) throw e;
        return reply.code(code).send({ error: (e as Error).message });
      }
    });
  };
}

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const projects = () => (ctx.snapshot.projects ?? []) as Array<{ path: string; name: string }>;
  const sites = new LocalSites({ labels: () => ctx.kv.get<Record<string, string>>('portLabels', {}), projects });
  await a11yRoutes({
    withPage: (o, fn) => browsers.withPage(o, fn),
    ports: async (projectPath) => (await sites.webPorts(projectPath)).ports,
  })(app, ctx);
}
