import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';
import type { Ctx } from '../../ctx.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { browsers } from '../../services/browser.js';
import { errorInbox } from '../../services/errorInbox.js';
import { LocalSites, isLocalHost, type WebPort } from '../../services/localSites.js';
import { addressRefusal } from '../proof-packet/recorder.js';
import { scanRootsOf } from '../../services/projects.js';
import { projectFolderOf } from '../../services/sessions.js';
import { redact } from '../../services/stepDetail.js';
import { pageUrl } from '../a11y-check/routes.js';
import { createHash } from 'node:crypto';
import { FLOW_EXT, FLOW_NAME, checksOf, parseFlow, serializeFlow, type Flow, type Step } from './format.js';
import { listFlows, readFlow, readSecrets, writeFlow } from './files.js';
import { FlowRecorder, cdpReader, type RecordingView } from './recorder.js';
import { runFlow, type RunResult } from './runner.js';
import { forgetResult, resultsOf, saveResult, shotOf } from './store.js';

/**
 * Flows. Routes, all behind the login; the ones that act (record, save, replay) need the person's own press
 * (personRefusal: not a Claude session's program). The project goes through resolveProjectDir, projectFolderOf, lockedWhy and
 * skippedWhy on its real path. Replay opens only a port that Preview's Detected ports ties to this very project.
 */

export interface FlowDeps {
  withPage<T>(o: { reach: 'ours' | 'world'; width: number; height: number }, fn: (page: Page) => Promise<T>): Promise<T>;
  ports(projectPath: string): Promise<WebPort[]>;
  /** Is this key a Browser window tab that exists (BrowserHub.hasTab)? */
  hasTab(key: string): boolean;
  /** Shorter waits (tests). */
  stepMs?: number;
  runMs?: number;
}

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const real = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };
const KEY = /^[\w-]{1,64}:[\w-]{1,64}$/;
/** The fingerprint of a flow file's text (the whole SHA-256): what the person was shown. */
export const shaOf = (text: string): string => createHash('sha256').update(text).digest('hex');
export const MAX_RECORDINGS = 8;
/** A recording nobody stopped is dropped after this long. */
export const RECORDING_MS = 30 * 60_000;

/** How long one input may wait for the ones before it (and its own page questions) before it is left out and counted. */
export const TAP_WAIT_MS = 1200;
const REFUSED_PAGE = 'input on pages that are not this server\'s own or that CodeWorks keeps out of recordings (developer consoles)';
const TOO_SLOW = 'inputs left out because the page was too slow to answer';

/** The windows being recorded now, with what each has caught so far (in memory only). */
export class Recordings {
  private map = new Map<string, { rec: FlowRecorder | null; started: number; begun: boolean; chain: Promise<void> }>();
  /** Set when the service starts: the address rules (proof-packet's addressRefusal) need CodeWorks' context. */
  ctx: Ctx | null = null;
  /** Tests shorten this. */
  waitMs = TAP_WAIT_MS;
  /** Is this page one that may be recorded? Replaced in tests. */
  allowPage: (ctx: Ctx | null, url: string) => Promise<string | null> = async (ctx, url) => {
    if (!/^https?:\/\//i.test(url)) return 'not a web page';
    const why = ctx ? addressRefusal(ctx, url) : null;
    if (why) return why;
    let host: string;
    try { host = new URL(url).hostname; } catch { return 'not a web page'; }
    return (await isLocalHost(host)) ? null : 'not a page on this server';
  };
  start(key: string, now = Date.now()): void {
    if (!this.map.has(key) && this.map.size >= MAX_RECORDINGS) throw bad(429, 'Too many windows are being recorded; stop one first.');
    this.map.set(key, { rec: null, started: now, begun: false, chain: Promise.resolve() });
  }
  has(key: string) { return this.map.has(key); }
  view(key: string): RecordingView | null {
    const e = this.map.get(key);
    return e ? (e.rec?.view() ?? { steps: [], typing: false, truncated: false, skipped: {} }) : null;
  }
  stop(key: string): RecordingView | null { const v = this.view(key); this.map.delete(key); return v; }
  sweep(now = Date.now()) { for (const [k, e] of this.map) if (now - e.started > RECORDING_MS) this.map.delete(k); }
  clear() { this.map.clear(); }
  /**
   * The Browser hub's tap (BrowserHub.addInputTap). Inputs of one window are worked through in the order they came; one that has waited
   * longer than TAP_WAIT_MS before it starts is left out and counted, never recorded out of order.
   */
  tap(tab: { key: string; page: Page; cdp: import('playwright-core').CDPSession }, m: Record<string, unknown>): Promise<void> {
    const e = this.map.get(tab.key);
    if (!e) return Promise.resolve();
    // The page the input was sent to, read now (when it arrives), not when its turn comes: the page may have moved on by then.
    let arrivedOn: string;
    try { arrivedOn = tab.page.url(); } catch { arrivedOn = ''; }
    let started = false, late = false;
    const work = e.chain.then(async () => {
      if (late) return; // gave up waiting: counted below
      started = true;
      const reader = cdpReader(tab.cdp);
      if (!e.rec) e.rec = new FlowRecorder(reader); else e.rec.reader = reader;
      const url = arrivedOn;
      const why = await this.allowPage(this.ctx, url);
      if (why) { e.rec.skipNote(REFUSED_PAGE); return; }
      if (m.t === 'go' && typeof m.url === 'string') {
        const target = /^[a-z][a-z0-9+.-]*:\/\//i.test(m.url) ? m.url : `http://${m.url}`;
        if (await this.allowPage(this.ctx, target)) { e.rec.skipNote(REFUSED_PAGE); return; }
      }
      e.rec.setWhere(url);
      if (!e.begun) {
        e.begun = true;
        if (m.t !== 'go') { try { await e.rec.begin(url); } catch { /* the first step is a nicety */ } }
      }
      await e.rec.onInput(m);
    }).catch(() => undefined);
    e.chain = work;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([work, new Promise<void>((r) => { timer = setTimeout(r, this.waitMs); })]).then(() => {
      clearTimeout(timer);
      if (!started && !late) { late = true; (e.rec ??= new FlowRecorder(cdpReader(tab.cdp))).skipNote(TOO_SLOW); }
    });
  }
}
export const recordings = new Recordings();

export function flowRoutes(deps: FlowDeps, rec: Recordings = recordings) {
  return async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
    let running = 0;
    const waiting: Array<() => void> = [];
    const acquire = async (gone: { once(ev: 'close', f: () => void): unknown; off(ev: 'close', f: () => void): unknown }): Promise<boolean> => {
      if (running < 1) { running++; return true; }
      if (waiting.length >= 2) return false;
      return new Promise<boolean>((resolve) => {
        const give = () => { gone.off('close', left); resolve(true); };
        const left = () => { const k = waiting.indexOf(give); if (k >= 0) { waiting.splice(k, 1); resolve(false); } };
        waiting.push(give);
        gone.once('close', left);
      });
    };
    const release = () => { const next = waiting.shift(); if (next) next(); else running--; };

    const folderOf = (project: unknown): string => {
      if (typeof project !== 'string' || !path.isAbsolute(project)) throw bad(400, 'project must be an absolute folder path');
      let dir: string;
      try { dir = ctx.sessions.resolveProjectDir(project); } catch (e) { throw bad(400, (e as Error).message); }
      const folder = projectFolderOf(dir, scanRootsOf(ctx.settings.get()));
      if (!folder) throw bad(400, "That folder isn't a project folder (it is a project root or isn't inside one).");
      const locked = lockedWhy(folder.path) ?? skippedWhy(folder.path);
      if (locked) throw bad(403, `CodeWorks doesn't read that folder: ${typeof locked === 'string' ? locked : 'it is locked'}.`);
      return folder.path;
    };
    const person = async (req: Parameters<typeof personRefusal>[1], what: string) => {
      const no = await personRefusal(ctx, req);
      if (no) throw bad(403, `${what} only from your own press in CodeWorks. ${no}`);
    };
    const keyOf = (b: { session?: unknown; win?: unknown }): string => {
      const key = `${typeof b.session === 'string' ? b.session : ''}:${typeof b.win === 'string' ? b.win : ''}`;
      if (!KEY.test(key)) throw bad(400, 'Bad window');
      const v = ctx.sessions.get(key.split(':')[0]);
      if (!v || (v as { host?: string }).host) throw bad(404, "That session isn't running here.");
      return key;
    };
    const body = (req: { body?: unknown }) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const wrap = (f: (req: never, reply: never) => Promise<unknown>) => async (req: never, reply: { code(n: number): { send(b: unknown): unknown } }) => {
      try { return await f(req, reply as never); } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (!code) throw e;
        return reply.code(code).send({ error: (e as Error).message });
      }
    };

    /**
     * The stored results that belong to the flow files as they are now: a result saved with the sha of a file since replaced
     * (a Replay of the old flow that ended after Replace the saved flow) is not shown, and neither is its picture.
     */
    const currentResults = (folder: string) => {
      const out: ReturnType<typeof resultsOf> = {};
      for (const [n, r] of Object.entries(resultsOf(ctx, folder))) {
        if (r.sha !== undefined) { try { if (shaOf(readFlow(folder, n).text) !== r.sha) continue; } catch { continue; } }
        out[n] = r;
      }
      return out;
    };

    /** GET /api/flows?project= -> the project's flows and their last results. */
    app.get('/api/flows', wrap(async (req: { query: { project?: unknown } }) => {
      const folder = folderOf(req.query.project);
      const ports = (await deps.ports(folder)).filter((p) => p.port >= 1024 && !!p.projectPath && real(p.projectPath) === real(folder)).map((p) => ({ port: p.port, title: p.title.slice(0, 120) }));
      return { project: folder, flows: listFlows(folder), results: currentResults(folder), ports };
    }) as never);

    /** GET /api/flows/file?project=&name= -> the flow and its text. */
    app.get('/api/flows/file', wrap(async (req: { query: { project?: unknown; name?: unknown } }) => {
      const folder = folderOf(req.query.project);
      const r = readFlow(folder, String(req.query.name ?? ''));
      return { ...r, sha: shaOf(r.text) };
    }) as never);

    /** GET /api/flows/shot?project=&name= -> the picture of the last failure (PNG). */
    app.get('/api/flows/shot', wrap(async (req: { query: { project?: unknown; name?: unknown } }, reply: { code(n: number): { send(b: unknown): unknown }; header(k: string, v: string): unknown; type(t: string): { send(b: unknown): unknown } }) => {
      const folder = folderOf(req.query.project);
      const name = String(req.query.name ?? '');
      if (!FLOW_NAME.test(name)) throw bad(400, 'Bad name');
      // Only the picture of the stored result: a file left from a dropped result is not served.
      const png = currentResults(folder)[name]?.shot ? shotOf(folder, name) : null;
      if (!png) throw bad(404, 'No picture.');
      reply.header('cache-control', 'no-store');
      return reply.type('image/png').send(png);
    }) as never);

    /** GET /api/flows/record?session=&win= -> what the recording has caught so far, or { on: false }. */
    app.get('/api/flows/record', wrap(async (req: { query: { session?: unknown; win?: unknown } } & Parameters<typeof personRefusal>[1]) => {
      // What was typed is in here: only the person's own CodeWorks may read it, never a session's program.
      await person(req, 'A recording is read');
      const key = keyOf(req.query);
      const v = rec.view(key);
      return v ? { on: true, ...v } : { on: false };
    }) as never);

    /** POST /api/flows/record { session, win, on } -> starts or stops; stopping answers the steps caught. */
    app.post('/api/flows/record', wrap(async (req: { body?: unknown } & Parameters<typeof personRefusal>[1]) => {
      await person(req, 'Recording starts and stops');
      const b = body(req);
      const key = keyOf(b);
      if (b.on === true) {
        if (!deps.hasTab(key)) throw bad(404, "That Browser window isn't open on a page yet: open it first, then record.");
        rec.start(key);
        return { on: true, steps: [], typing: false, truncated: false, skipped: {} }; }
      const v = rec.stop(key);
      return { on: false, ...(v ?? { steps: [], typing: false, truncated: false, skipped: {} }) };
    }) as never);

    /** POST /api/flows/save { project, name, description?, steps, overwrite? } -> writes flows/<name>.flow.json after the person pressed Save. */
    app.post('/api/flows/save', wrap(async (req: { body?: unknown } & Parameters<typeof personRefusal>[1]) => {
      await person(req, 'A flow is saved');
      const b = body(req);
      const folder = folderOf(b.project);
      const name = typeof b.name === 'string' ? b.name : '';
      let flow: Flow;
      try { flow = parseFlow({ version: 1, name, description: b.description, recordedAt: new Date().toISOString(), steps: b.steps }, name); } catch (e) { throw bad(400, (e as Error).message); }
      // Nothing the secret masker would change goes into the project's file (typed text, a target, the description).
      // Each string on its own (a whole step as JSON reads as key=value pairs to the masker).
      const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
      // Which part tripped it is named (never the text itself): typed text, an address, an expected text, or the element.
      const masked = (x: unknown) => typeof x === 'string' && redact(x) !== x;
      const partOf = (st: Step): string | null => {
        if ('value' in st && masked(st.value)) return 'its typed text';
        if ('path' in st && masked(st.path)) return 'its address';
        if ('text' in st && masked(st.text)) return 'its expected text';
        if ('target' in st && strings(st.target).some(masked)) return 'its element (a test id, role, name, label, placeholder, text or selector)';
        return strings(st).some(masked) ? 'its text' : null;
      };
      for (let i = 0; i < flow.steps.length; i++) {
        const part = partOf(flow.steps[i]);
        if (part) throw bad(400, `Step ${i + 1} holds text that looks like a password, key or token, in ${part}. Make typed text a secret (a name in capitals such as PASSWORD, with the value in .secrets.env), or change or remove the step.`);
      }
      if (flow.description && redact(flow.description) !== flow.description) throw bad(400, 'The description holds text that looks like a password, key or token. Remove it.');
      const file = writeFlow(folder, name, serializeFlow(flow), b.overwrite === true);
      // A replaced flow is not the one that was replayed: its old pass or failure (and picture) must not show under it.
      forgetResult(ctx, folder, name);
      return { saved: path.relative(folder, file), steps: flow.steps.length, checks: checksOf(flow).length, sha: shaOf(serializeFlow(flow)) };
    }) as never);

    /** POST /api/flows/run { project, name, port, session? } -> replays the flow against that port of the project. */
    app.post('/api/flows/run', wrap(async (req: { body?: unknown; raw: { socket?: { destroyed: boolean } } } & Parameters<typeof personRefusal>[1], reply: { raw: { once(ev: 'close', f: () => void): unknown; off(ev: 'close', f: () => void): unknown } }) => {
      await person(req, 'A flow is replayed');
      const b = body(req);
      const folder = folderOf(b.project);
      const name = typeof b.name === 'string' ? b.name : '';
      const { flow, text } = readFlow(folder, name);
      // The person must have read these very steps: the file may have changed (Claude can write it) since they were shown.
      if (typeof b.sha !== 'string' || b.sha !== shaOf(text)) throw bad(409, 'The flow file changed since you last read its steps (or you have not read them). Read the steps again, then replay.');
      const listed = (await deps.ports(folder)).find((p) => p.port === b.port && !!p.projectPath && real(p.projectPath) === real(folder));
      if (!listed) throw bad(403, `Port ${typeof b.port === 'number' ? b.port : '?'} isn't a web server of this project that CodeWorks can see (Preview's Detected ports lists the ones it can).`);
      const origin = new URL(await pageUrl(b.port, '/', listed)).origin;
      const secrets = readSecrets(folder);
      // Node closes the request stream as soon as its body is read, so the client leaving is watched on the response
      // (its 'close' before an answer means the connection went) and on the socket, never on req.raw.
      if (!(await acquire(reply.raw))) {
        if (req.raw.socket?.destroyed) return reply;
        throw bad(429, 'Another flow is replaying; they run one at a time. Try again in a moment.');
      }
      let result: RunResult;
      try {
        // The runner ends itself (every step has its own limit and the run has a deadline), so one replay never overlaps the next.
        result = await deps.withPage({ reach: 'ours', width: 1280, height: 800 }, (page) => runFlow(page, flow, { origin, secrets, stepMs: deps.stepMs, runMs: deps.runMs }));
      } finally { release(); }
      const sum = saveResult(ctx, folder, result, shaOf(text));
      const label = `${path.basename(folder)}: flow ${flow.name}`;
      const sessionId = typeof b.session === 'string' ? b.session : '';
      const sv = sessionId ? ctx.sessions.get(sessionId) : undefined;
      const summary = result.ok
        ? `${label} passed: ${result.ran} step${result.ran === 1 ? '' : 's'}, ${result.checks.length} check${result.checks.length === 1 ? '' : 's'} held. A pass means every step and check ran, not that the work is right.`
        : `${label} failed at step ${result.failed!.index + 1} (${result.failed!.step}): ${result.failed!.message}`;
      if (!result.ok) {
        try { errorInbox(ctx).record({ source: 'test', project: path.basename(folder), level: 'error', message: `Flow ${flow.name} failed at step ${result.failed!.index + 1}: ${result.failed!.message}`, file: `flows/${flow.name}${FLOW_EXT}`, sample: redact(summary) }); } catch { /* the inbox is a nicety */ }
      }
      if (sv) {
        try { ctx.sessions.ingest({ ts: Date.now(), session_id: sv.id, project: sv.project, agent: 'main', kind: 'cw_flow_run', summary: redact(summary).slice(0, 600), payload: { flow: flow.name, ok: result.ok } }); } catch { /* the timeline is a nicety */ }
      }
      return { result: sum, summary, ...(result.screenshot ? { screenshot: result.screenshot } : {}) };
    }) as never);
  };
}

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  const projects = () => (ctx.snapshot.projects ?? []) as Array<{ path: string; name: string }>;
  const sites = new LocalSites({ labels: () => ctx.kv.get<Record<string, string>>('portLabels', {}), projects });
  await flowRoutes({
    withPage: (o, fn) => browsers.withPage(o, fn),
    ports: async (projectPath) => (await sites.webPorts(projectPath)).ports,
    hasTab: (key) => browsers.hasTab(key),
  })(app, ctx);
}
