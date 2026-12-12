import type { FastifyInstance } from 'fastify';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { personRefusal } from '../../lib/personCheck.js';
import { isClean } from '../../profile/index.js';
import { LocalSites, isLocalAddress, type OurServer } from '../../services/localSites.js';
import { scanRootsOf } from '../../services/projects.js';
import { projectFolderOf } from '../../services/sessions.js';
import { parseRequest, serializeRequest, varsOf } from './format.js';
import { ensureIgnored, listRequests, readRequest, readValues, secretsTracked, shaOf, writeRequest } from './files.js';
import { readApachePorts } from './apache.js';
import type { Policy } from './gate.js';
import { RunError, sendRequest } from './run.js';


/**
 * API client routes, behind the login; Save and Run need the person's own press (personRefusal: a Claude session's program
 * can't make the server call out). The project goes through resolveProjectDir, projectFolderOf, lockedWhy and skippedWhy on its real
 * path. Results are not stored: the answer goes back to the person's window, masked.
 */

const bad = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const MAX_RUNNING = 3;

/** How long a "confirm once" stays good for the request it was asked about. */
export const CONFIRM_MS = 10 * 60_000;

export function requestRoutes(policyFor: (ctx: Ctx, project: string) => Policy, timeouts: { timeoutMs?: number; maxRead?: number } = {}) {
  return async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
    let running = 0;
    // The confirmations asked for: (project, request, file fingerprint) -> the fingerprint of the filled-in request that was shown. Kept
    // here, never in the browser; one use each.
    const asked = new Map<string, { fp: string; at: number }>();
    const askKey = (folder: string, name: string, sha: string) => `${folder}\0${name}\0${sha}`;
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
    const body = (req: { body?: unknown }) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>;
    const wrap = (f: (req: never, reply: never) => Promise<unknown>) => async (req: never, reply: { code(n: number): { send(b: unknown): unknown } }) => {
      try { return await f(req, reply as never); } catch (e) {
        const code = e instanceof RunError ? e.status : (e as { statusCode?: number }).statusCode;
        if (!code) throw e;
        const extra = e instanceof RunError ? e.extra : (e as { extra?: Record<string, unknown> }).extra;
        const why = extra?.needsConfirm ? 'needsConfirm' : extra?.changed ? 'changed' : undefined;
        return reply.code(code).send({ error: (e as Error).message, ...(extra ?? {}), ...(why ? { code: why } : {}) });
      }
    };
    const person = async (req: Parameters<typeof personRefusal>[1], what: string) => {
      const no = await personRefusal(ctx, req);
      if (no) throw bad(403, `${what} only from your own press in CodeWorks. ${no}`);
    };

    /** GET /api/api-client?project= -> the project's requests and which values are set (names only, never values). */
    app.get('/api/api-client', wrap(async (req: { query: { project?: unknown } }) => {
      const folder = folderOf(req.query.project);
      return { project: folder, requests: listRequests(folder), valueNames: Object.keys(readValues(folder)) };
    }) as never);

    /** GET /api/api-client/file?project=&name= -> the request file. */
    app.get('/api/api-client/file', wrap(async (req: { query: { project?: unknown; name?: unknown } }) => {
      const folder = folderOf(req.query.project);
      const r = readRequest(folder, String(req.query.name ?? ''));
      return { request: r.request, text: r.text, vars: varsOf(r.request), sha: shaOf(r.text) };
    }) as never);

    /** POST /api/api-client/save { project, name, request, overwrite? } -> writes requests/<name>.request.json on the person's press. */
    app.post('/api/api-client/save', wrap(async (req: { body?: unknown } & Parameters<typeof personRefusal>[1]) => {
      await person(req, 'A request is saved');
      const b = body(req);
      const folder = folderOf(b.project);
      const name = typeof b.name === 'string' ? b.name : '';
      let r;
      try { r = parseRequest({ ...(b.request && typeof b.request === 'object' ? b.request : {}), version: 1, name }, name); } catch (e) { throw bad(400, (e as Error).message); }
      const file = writeRequest(folder, name, serializeRequest(r), b.overwrite === true);
      const vars = varsOf(r);
      const ignored = vars.length ? ensureIgnored(folder) : null;
      return { saved: path.relative(folder, file), vars, ignored, sha: shaOf(serializeRequest(r)) };
    }) as never);

    /** POST /api/api-client/run { project, name, confirm? } -> sends the saved request and answers what came back (masked). */
    app.post('/api/api-client/run', wrap(async (req: { body?: unknown } & Parameters<typeof personRefusal>[1]) => {
      await person(req, 'A request is run');
      const b = body(req);
      const folder = folderOf(b.project);
      const { request, text } = readRequest(folder, typeof b.name === 'string' ? b.name : '');
      // What runs is what the person saw: the file's fingerprint travels with the press (and so does a confirmation: it is the same fingerprint).
      const sha = shaOf(text);
      if (typeof b.sha !== 'string' || b.sha !== sha) throw Object.assign(bad(409, 'The request file changed since you last saw it (or you have not seen it). Reload the list, look at it, then run.'), { extra: { changed: true } });
      if (running >= MAX_RUNNING) throw bad(429, 'Other requests are still running; try again in a moment.');
      // Counted before any await (the git check below), so presses that arrive together can't all pass the limit.
      running++;
      try {
        const warnings: string[] = [];
        if (varsOf(request).length) {
          if (ensureIgnored(folder) === 'added') warnings.push('requests/.secrets.env was added to .gitignore.');
          if (await secretsTracked(folder)) warnings.push('requests/.secrets.env is tracked by git, so its values are in the project\'s history: remove it from git (git rm --cached) and change the values.');
        }
        // A confirmation is the press on the question asked for this very file; it counts for the filled-in request that question was about.
        const key = askKey(folder, typeof b.name === 'string' ? b.name : '', sha);
        for (const [k, v] of asked) if (Date.now() - v.at > CONFIRM_MS) asked.delete(k);
        const was = b.confirm === sha ? asked.get(key) : undefined;
        if (was) asked.delete(key);
        try {
          const result = await sendRequest(request, { values: readValues(folder), policy: policyFor(ctx, folder), ...(was ? { confirm: was.fp } : {}), ...timeouts });
          return { ...result, notes: [...warnings, ...result.notes].slice(0, 12) };
        } catch (e) {
          if (e instanceof RunError && e.extra.needsConfirm) {
            const { fingerprint, ...rest } = e.extra;
            if (typeof fingerprint === 'string') { if (asked.size >= 200) asked.delete(asked.keys().next().value as string); asked.set(key, { fp: fingerprint, at: Date.now() }); }
            throw new RunError(e.status, e.message, { ...rest, sha });
          }
          throw e;
        }
      } finally { running--; }
    }) as never);
  };
}

const addrCache = new Map<string, { at: number; ips: string[] }>();
/** The addresses of the servers CodeWorks lists as ours (their hosts, resolved; a minute's cache). Never any on a clean server. */
async function ourAddresses(ctx: Ctx): Promise<Set<string>> {
  if (isClean()) return new Set();
  const out = new Set<string>();
  for (const s of (ctx.kv.get<OurServer[] | null>('ourServers', null) ?? []).slice(0, 50)) {
    for (const h of s.hosts.slice(0, 10)) {
      if (net.isIP(h)) { out.add(h); continue; }
      let c = addrCache.get(h);
      if (!c || Date.now() - c.at > 60_000) {
        const ips = await dns.promises.lookup(h, { all: true }).then((l) => l.map((a) => a.address), () => [] as string[]);
        c = { at: Date.now(), ips };
        addrCache.set(h, c);
      }
      for (const ip of c.ips) out.add(ip);
    }
  }
  return out;
}
let apacheCache: { at: number; ports: number[] } | null = null;

/**
 * The real policy: private network addresses only for the listed our-servers at home (by resolved address); on this machine only a dev or
 * preview server CodeWorks recognises as run from inside `project` (by its real path), never Apache's ports.
 */
export const livePolicy = (ctx: Ctx, project: string): Policy => {
  const real = (p: string): string => { try { return fs.realpathSync(p); } catch { return ''; } };
  const projectReal = real(project);
  const inProject = (p: string | undefined): boolean => { const r = p ? real(p) : ''; return !!r && !!projectReal && (r === projectReal || r.startsWith(projectReal + path.sep)); };
  const projects = () => (ctx.snapshot.projects ?? []) as Array<{ path: string; name: string }>;
  const sites = new LocalSites({ labels: () => ctx.kv.get<Record<string, string>>('portLabels', {}), projects });
  return {
    isOwnAddress: (ip) => isLocalAddress(ip),
    isOurServerAddress: async (ip) => (await ourAddresses(ctx)).has(ip),
    apacheInfo: () => {
      if (apacheCache && Date.now() - apacheCache.at < 30_000) return { ports: apacheCache.ports, ok: true };
      const info = readApachePorts();
      if (info.ok) apacheCache = { at: Date.now(), ports: info.ports }; // a failed read is never kept as good: the next call reads again
      return info;
    },
    isDevServer: async (port) => { try { return (await sites.ports()).some((p) => p.port === port && p.kind === 'dev' && (inProject(p.projectPath) || inProject(p.cwd))); } catch { return false; } },
  };
};

export async function routes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  await requestRoutes(livePolicy)(app, ctx);
}
