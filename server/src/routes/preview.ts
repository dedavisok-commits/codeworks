import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { previewPort } from '../services/previewProxy.js';
import { LocalSites, discoverServers, probe, type OurServer } from '../services/localSites.js';
import { listProjectDirs, scanRootsOf } from '../services/projects.js';
import { browsers } from '../services/browser.js';
import { sessionProject } from './v2.js';

export default async function previewRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/api/preview/config', async () => ({ previewPort: previewPort() }));
  const sites = new LocalSites({
    labels: () => ctx.kv.get<Record<string, string>>('portLabels', {}),
    // CodeWorks' projects as the project scanner finds them, listed afresh (the scanner's copy can be 30 s old).
    projects: () => listProjectDirs(scanRootsOf(ctx.settings.get())),
  });
  /** The project folder of a session named in the query, or null (no session, an unknown one, or a folder session). */
  const ownProject = (session: string | undefined) => {
    const v = session ? ctx.sessions.get(session) : undefined;
    return v?.cwd ? sessionProject(ctx, v) : null;
  };
  /**
   * The Preview window's Detected ports (LocalSites.webPorts): Apache's sites, the owner's own programs that CodeWorks
   * recognises as web servers from their command line, and the ports he named, named by project ("8000 · shop ·
   * web app (uvicorn)"), the session's project first, each saying why it is listed (WebPort.listedAs) and with its socket
   * (WebPort.socket: the window reopens a page it showed only on a recognised web server while that same socket holds
   * the port, never an Apache site or a port listed only because he named it). Read from `ss`, /proc and Apache's config:
   * nothing is sent to any port. `others` names the listening ports not listed, only for the ports Claude mentions;
   * `listening` holds every port anything listens on. `project` and `projectPath` name the session's project (null for
   * none): the window keeps the last page opened for each project under its folder, and fills a new window's boxes with it.
   */
  app.get('/api/preview/ports', async (req) => {
    const proj = ownProject((req.query as { session?: string }).session);
    return { project: proj?.name ?? null, projectPath: proj?.path ?? null, ...(await sites.webPorts(proj?.path)) };
  });
  /** Every port this server is listening on, with what it is (Apache site, dev server + project) and the owner's own name. */
  app.get('/api/local/ports', async () => ({ ports: await sites.ports() }));
  app.put('/api/local/ports/:port/label', async (req, reply) => {
    const port = Number((req.params as { port: string }).port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return reply.code(400).send({ error: 'Bad port' });
    const label = String((req.body as { label?: string } | undefined)?.label ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80);
    const all = ctx.kv.get<Record<string, string>>('portLabels', {});
    if (label) all[String(port)] = label; else delete all[String(port)];
    ctx.kv.set('portLabels', all);
    return { ok: true };
  });
  /** Servers we manage elsewhere (e.g. a shop's production server). Seeded from SSH config + project notes. */
  const servers = async (): Promise<OurServer[]> => {
    const have = ctx.kv.get<OurServer[] | null>('ourServers', null);
    if (have) return have;
    const projects = (ctx.snapshot.projects ?? []) as Array<{ path: string; name: string }>;
    const found = await discoverServers(projects);
    if (projects.length) ctx.kv.set('ourServers', found); // only keep it once projects are known (they tie servers to projects)
    return found;
  };
  let lastFound: OurServer[] = [];
  browsers.setOurServers(() => ctx.kv.get<OurServer[] | null>('ourServers', null) ?? lastFound);
  const warm = () => void servers().then((l) => { lastFound = l; }).catch(() => undefined);
  warm();
  setTimeout(warm, 30_000).unref(); // projects are scanned shortly after start
  app.get('/api/our-servers', async () => ({ servers: await servers() }));
  app.post('/api/our-servers/rediscover', async () => {
    const cur = await servers();
    const found = await discoverServers((ctx.snapshot.projects ?? []) as Array<{ path: string; name: string }>);
    // Candidates only: nothing is saved until the owner presses Save in the dialog (PUT).
    const fresh = found.filter((f) => !cur.some((c) => c.name === f.name));
    return { servers: fresh, added: fresh.length };
  });
  app.put('/api/our-servers', async (req, reply) => {
    const list = (req.body as { servers?: unknown } | undefined)?.servers;
    if (!Array.isArray(list) || list.length > 50) return reply.code(400).send({ error: 'servers must be a list' });
    const clean: OurServer[] = [];
    for (const x of list as Array<Record<string, unknown>>) {
      const name = String(x.name ?? '').trim().slice(0, 60);
      const hosts = (Array.isArray(x.hosts) ? x.hosts : String(x.hosts ?? '').split(/[\s,]+/)).map((h) => String(h).trim().toLowerCase()).filter((h) => /^[a-z0-9.:[\]-]{1,253}$/.test(h)).slice(0, 10);
      if (!name || !hosts.length) continue;
      let url: string | undefined;
      try { const u = new URL(String(x.url ?? '')); if (u.protocol === 'http:' || u.protocol === 'https:') url = u.href; } catch { /* none */ }
      clean.push({ name, hosts, project: x.project ? String(x.project).slice(0, 80) : undefined, url, production: x.production === true });
    }
    ctx.kv.set('ourServers', clean);
    return { servers: clean };
  });

  /**
   * The session's project: its dev servers, the Apache sites serving it, and its page files with their URLs. A session
   * with no project (a folder session) gets project null and empty lists: its folder is never walked.
   * Everything else this server serves comes from /api/local/sites, grouped by project (the Browser window's Project pages
   * and the Design board's Import dialog both take it from there); the flat list of every listening port this answer
   * used to carry is gone.
   */
  app.get('/api/local/pages', async (req, reply) => {
    const { session } = req.query as { session?: string };
    const v = session ? ctx.sessions.get(session) : undefined;
    if (!v?.cwd) return reply.code(404).send({ error: 'Unknown session' });
    const proj = sessionProject(ctx, v);
    if (!proj) return { project: null, servers: [], sites: [], pages: [], remote: [] };
    const remote = await Promise.all((await servers()).filter((s) => s.project && s.project === proj.name && s.url)
      .map(async (s) => ({ title: `${s.name}${s.production ? ' · PRODUCTION' : ''}`, url: s.url!, detail: `${s.hosts.join(', ')}: ${await probe(s.url!)}` })));
    return { project: proj.path, ...(await sites.projectPages(proj.path)), remote };
  });

  /**
   * The Browser window's site list: every site Apache serves on this box that the Browser window may open, and the ports
   * Preview lists, grouped by project with the session's own project first (LocalSites.siteGroups). Apache's sites are
   * read again on every request, so the list is current whenever the menu opens; nothing is sent to any of them.
   */
  app.get('/api/local/sites', async (req) => {
    const proj = ownProject((req.query as { session?: string }).session);
    return { project: proj ? { name: proj.name, path: proj.path } : null, groups: await sites.siteGroups(proj?.path) };
  });
}
