import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { listProjectDirs, scanRootsOf } from '../services/projects.js';
import { ClaudeConfig, type ClaudeConfigDeps } from '../services/control/claudeConfig.js';

/**
 * Control tab, Claude Code column (/api/control/claude/*): plugins and marketplaces, MCP servers, skills, subagents
 * and user settings. Reads are read-only. Every change is previewed first (exact command or diff + a single-use token
 * bound to this login, 10 minutes) and only the apply route acts, running exactly what was previewed.
 */
const P = '/api/control/claude';

export default async function controlClaudeRoutes(app: FastifyInstance, ctx: Ctx): Promise<void> {
  await registerControlClaude(app, ctx);
}

/** Tests pass deps (temp HOME, fake CLI runner, fake inventory). */
export async function registerControlClaude(app: FastifyInstance, ctx: Ctx, deps: Partial<ClaudeConfigDeps> = {}): Promise<void> {
  const projects = () => {
    const snap = (ctx.snapshot.projects ?? []) as Array<{ path: string }>;
    return (snap.length ? snap : listProjectDirs(scanRootsOf(ctx.settings.get()))).map((p) => p.path);
  };
  const svc = new ClaudeConfig({ projects, ...deps });
  const sid = (req: FastifyRequest) => req.cwSession?.id ?? '';
  const token = (req: FastifyRequest) => ((req.body ?? {}) as { token?: unknown }).token;

  app.get(`${P}/plugins`, async () => svc.listPlugins());
  app.get(`${P}/marketplace`, async (req) => {
    const { q, limit } = req.query as { q?: string; limit?: string };
    return svc.catalog(typeof q === 'string' ? q : '', Number(limit) || 100);
  });
  app.post(`${P}/plugins/preview`, async (req) => svc.previewPlugin(req.body, sid(req)));
  app.post(`${P}/plugins/apply`, async (req) => svc.applyCommand('claude-plugin', token(req), sid(req)));

  app.get(`${P}/mcp`, async () => svc.listMcp());
  app.post(`${P}/mcp/preview`, async (req) => svc.previewMcp(req.body, sid(req)));
  app.post(`${P}/mcp/apply`, async (req) => svc.applyCommand('claude-mcp', token(req), sid(req)));

  app.get(`${P}/skills`, async () => svc.listSkills());
  app.get(`${P}/agents`, async () => svc.listAgents());
  app.get(`${P}/file`, async (req) => {
    const { kind, path } = req.query as { kind?: string; path?: string };
    return svc.readFile(kind, path);
  });
  app.put(`${P}/file`, async (req) => svc.writeFile(req.body));

  app.get(`${P}/settings`, async () => svc.settings());
  app.post(`${P}/settings/preview`, async (req) => svc.previewSettings(req.body, sid(req)));
  app.post(`${P}/settings/apply`, async (req) => svc.applySettings(token(req), sid(req)));
}
