import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { readRegularFile } from './boardWatcher.js';
import { checkPin } from './control/pin.js';
import { OPENCLAW } from './control/openclaw.js';
import type { AccountId } from './accounts.js';
import { profile } from '../profile/index.js';

/**
 * What a session can use and what it has used: connectors (MCP servers: claude.ai, local, plugin), skills, plugins,
 * agents; plus read-only status of the agents/services running on this box (OpenClaw and the assistant project's services).
 *
 * Sources, all read-only and nothing started: the session's own transcript (Claude Code records the tools it has,
 * which connectors are still connecting or failed, and every tool call), ~/.claude.json and .mcp.json (connector
 * settings, with secrets left out), the installed plugins' manifests, and systemd/process state.
 */

export interface ServerInfo {
  name: string; // as Claude Code names it, e.g. claude_ai_Gmail, playwright, plugin_context7_context7
  label: string; // for people: "Gmail"
  kind: 'claude.ai' | 'local' | 'plugin';
  status: 'connected' | 'connecting' | 'failed' | 'configured';
  tools: string[]; // tool names without the mcp__<server>__ prefix
  calls: number; lastAt: number; toolCalls: Record<string, number>;
  settings?: { scope: string; type: string; command?: string; url?: string; envNames?: string[] };
  manage?: string; // where its settings live
}
export interface UseCount { name: string; calls: number; lastAt: number }
export interface ToolsReport {
  servers: ServerInfo[];
  skillsUsed: UseCount[];
  agentsUsed: UseCount[];
  workflows: number;
  builtinUsed: UseCount[]; // Read, Edit, Bash...
  transcriptFound: boolean;
}

interface FileScan {
  offset: number; partial: string;
  available: Set<string>; pending: Set<string>; failed: Set<string>; sawDelta: boolean;
  calls: Map<string, { calls: number; lastAt: number }>; // tool name → count
  skills: Map<string, { calls: number; lastAt: number }>;
  agents: Map<string, { calls: number; lastAt: number }>;
  workflows: number;
}
const newScan = (): FileScan => ({ offset: 0, partial: '', available: new Set(), pending: new Set(), failed: new Set(), sawDelta: false, calls: new Map(), skills: new Map(), agents: new Map(), workflows: 0 });
const bump = (m: Map<string, { calls: number; lastAt: number }>, k: string, ts: number) => { const c = m.get(k) ?? { calls: 0, lastAt: 0 }; c.calls++; if (ts > c.lastAt) c.lastAt = ts; m.set(k, c); };

/** Feed one transcript line into a scan (pure; exported for tests). */
export function feedLine(s: FileScan, line: string) {
  let d: Record<string, unknown> | undefined;
  if (line.includes('"deferred_tools_delta"')) {
    try { d = JSON.parse(line) as Record<string, unknown>; } catch { return; }
    const a = d.attachment as Record<string, unknown> | undefined;
    // Only the attachment line itself: a tool call (or a logged request) can carry the same words in its input.
    if (d.type === 'attachment' && a && typeof a === 'object' && a.type === 'deferred_tools_delta') {
      const list = (k: string) => (Array.isArray(a[k]) ? (a[k] as unknown[]).map((x) => (typeof x === 'string' ? x : String((x as { name?: unknown })?.name ?? ''))).filter(Boolean) : []);
      for (const n of [...list('addedNames'), ...list('readdedNames')]) s.available.add(n);
      for (const n of list('removedNames')) s.available.delete(n);
      // Connection state is reported as the current lists (not changes).
      s.pending = new Set(list('pendingMcpServers'));
      s.failed = new Set(list('failedMcpServers'));
      s.sawDelta = true;
      return;
    }
  }
  if (!line.includes('"tool_use"')) return;
  if (!d) { try { d = JSON.parse(line) as Record<string, unknown>; } catch { return; } }
  if (d.type !== 'assistant') return;
  const ts = Date.parse(String(d.timestamp ?? '')) || 0;
  const content = (d.message as { content?: unknown })?.content;
  if (!Array.isArray(content)) return;
  for (const b of content as Array<Record<string, unknown>>) {
    if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue;
    const input = (b.input ?? {}) as Record<string, unknown>;
    bump(s.calls, b.name, ts);
    if (b.name === 'Skill' && typeof input.skill === 'string') bump(s.skills, input.skill, ts);
    if ((b.name === 'Agent' || b.name === 'Task') && typeof input.subagent_type === 'string') bump(s.agents, input.subagent_type, ts);
    if (b.name === 'Workflow') s.workflows++;
  }
}

/** "claude_ai_Google_Calendar" → "Google Calendar"; "plugin_context7_context7" → "context7"; "playwright" → "playwright". */
export function serverLabel(name: string): { label: string; kind: ServerInfo['kind'] } {
  if (name.startsWith('claude_ai_')) return { label: name.slice('claude_ai_'.length).replace(/_/g, ' '), kind: 'claude.ai' };
  const m = /^plugin_([^_]+)_(.+)$/.exec(name);
  if (m) return { label: m[2] === m[1] ? m[1] : `${m[1]} · ${m[2]}`, kind: 'plugin' };
  return { label: name, kind: 'local' };
}

/** Connector settings people may see: type, command name (not its arguments), URL without credentials, env NAMES. */
export function safeSettings(scope: string, cfg: Record<string, unknown>): NonNullable<ServerInfo['settings']> {
  const type = typeof cfg.type === 'string' ? cfg.type : cfg.url ? 'http' : 'stdio';
  const out: NonNullable<ServerInfo['settings']> = { scope, type };
  if (typeof cfg.command === 'string') out.command = path.basename(cfg.command); // arguments can hold keys: never shown
  if (typeof cfg.url === 'string') { try { const u = new URL(cfg.url); out.url = `${u.protocol}//${u.host}${u.pathname}`; } catch { out.url = '(invalid URL)'; } }
  if (cfg.env && typeof cfg.env === 'object') out.envNames = Object.keys(cfg.env as object).sort();
  return out;
}

export class SessionTools {
  private scans = new Map<string, { size: number; scan: FileScan }>();

  constructor(private home = os.homedir()) {}

  private files(mainFile: string): string[] {
    const out = [mainFile];
    const dir = path.join(path.dirname(mainFile), path.basename(mainFile, '.jsonl'));
    const walk = (d: string, depth: number) => {
      if (depth > 5) return;
      let es: fs.Dirent[];
      try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        const p = path.join(d, e.name);
        if (e.isDirectory() && !e.isSymbolicLink()) walk(p, depth + 1);
        else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
      }
    };
    walk(dir, 0);
    return out;
  }

  private scanFile(file: string): FileScan {
    let st: fs.Stats;
    try { st = fs.statSync(file); } catch { return newScan(); }
    let c = this.scans.get(file);
    if (!c || st.size < c.scan.offset) { c = { size: 0, scan: newScan() }; this.scans.set(file, c); }
    if (st.size > c.scan.offset) {
      const fd = fs.openSync(file, 'r');
      try {
        while (c.scan.offset < st.size) {
          const len = Math.min(4 * 1024 * 1024, st.size - c.scan.offset);
          const buf = Buffer.alloc(len);
          const n = fs.readSync(fd, buf, 0, len, c.scan.offset);
          if (!n) break;
          c.scan.offset += n;
          const lines = (c.scan.partial + buf.subarray(0, n).toString('utf8')).split('\n');
          c.scan.partial = lines.pop() ?? '';
          for (const l of lines) feedLine(c.scan, l);
        }
      } finally { fs.closeSync(fd); }
      c.size = st.size;
    }
    return c.scan;
  }

  /**
   * Connector settings from the session's account's .claude.json (user and per-project; Main's ~/.claude.json, or
   * ~/.claude2/.claude.json for a session on claude2) and the project's .mcp.json.
   */
  private mcpConfig(projectDir: string, account: AccountId = '1'): Map<string, NonNullable<ServerInfo['settings']>> {
    const out = new Map<string, NonNullable<ServerInfo['settings']>>();
    try {
      const file = account === '2' ? path.join(this.home, '.claude2', '.claude.json') : path.join(this.home, '.claude.json');
      const d = JSON.parse(fs.readFileSync(file, 'utf8')) as { mcpServers?: Record<string, Record<string, unknown>>; projects?: Record<string, { mcpServers?: Record<string, Record<string, unknown>> }> };
      for (const [n, cfg] of Object.entries(d.mcpServers ?? {})) out.set(n, safeSettings('user (~/.claude.json)', cfg));
      for (const [n, cfg] of Object.entries(d.projects?.[projectDir]?.mcpServers ?? {})) out.set(n, safeSettings('local (this project, ~/.claude.json)', cfg));
    } catch { /* none */ }
    try {
      const raw = readRegularFile(path.join(projectDir, '.mcp.json'), 1024 * 1024); // no symlinks, at most 1 MB
      if (!raw) throw new Error('none');
      const d = JSON.parse(raw.toString('utf8')) as { mcpServers?: Record<string, Record<string, unknown>> };
      for (const [n, cfg] of Object.entries(d.mcpServers ?? {})) out.set(n, safeSettings('project (.mcp.json)', cfg));
    } catch { /* none */ }
    return out;
  }

  /**
   * projectDir null: no connector settings at all (a session on another box: this server's settings aren't its).
   * `account`: the Claude account the session runs on ('2' = claude2; absent = Main), whose connector settings are shown.
   */
  report(transcript: string | null, projectDir: string | null, account?: AccountId): ToolsReport {
    const scans = transcript ? this.files(transcript).map((f) => this.scanFile(f)) : [];
    const main = scans[0];
    const merged = newScan();
    for (const s of scans) {
      for (const [k, v] of s.calls) { const c = merged.calls.get(k) ?? { calls: 0, lastAt: 0 }; c.calls += v.calls; c.lastAt = Math.max(c.lastAt, v.lastAt); merged.calls.set(k, c); }
      for (const [k, v] of s.skills) { const c = merged.skills.get(k) ?? { calls: 0, lastAt: 0 }; c.calls += v.calls; c.lastAt = Math.max(c.lastAt, v.lastAt); merged.skills.set(k, c); }
      for (const [k, v] of s.agents) { const c = merged.agents.get(k) ?? { calls: 0, lastAt: 0 }; c.calls += v.calls; c.lastAt = Math.max(c.lastAt, v.lastAt); merged.agents.set(k, c); }
      merged.workflows += s.workflows;
    }
    // Servers: from the tools the session has, plus configured ones that never showed up (pending/failed/off).
    const byServer = new Map<string, ServerInfo>();
    const ensure = (name: string): ServerInfo => {
      let s = byServer.get(name);
      if (!s) {
        const { label, kind } = serverLabel(name);
        s = { name, label, kind, status: 'connected', tools: [], calls: 0, lastAt: 0, toolCalls: {} };
        if (kind === 'claude.ai') s.manage = 'https://claude.ai/settings/connectors';
        byServer.set(name, s);
      }
      return s;
    };
    for (const t of main?.available ?? []) {
      const m = /^mcp__(.+?)__(.+)$/.exec(t);
      if (m) ensure(m[1]).tools.push(m[2]);
    }
    for (const [t, c] of merged.calls) {
      const m = /^mcp__(.+?)__(.+)$/.exec(t);
      if (!m) continue;
      const s = ensure(m[1]);
      s.calls += c.calls; s.lastAt = Math.max(s.lastAt, c.lastAt); s.toolCalls[m[2]] = c.calls;
      if (!s.tools.includes(m[2])) s.tools.push(m[2]);
    }
    for (const n of main?.pending ?? []) ensure(n).status = 'connecting';
    for (const n of main?.failed ?? []) ensure(n).status = 'failed';
    const cfg = projectDir === null ? new Map<string, NonNullable<ServerInfo['settings']>>() : this.mcpConfig(projectDir, account);
    for (const [n, settings] of cfg) {
      const s = byServer.get(n) ?? ensure(n);
      s.settings = settings;
      if (!s.tools.length && s.status === 'connected') s.status = 'configured'; // configured, but this session never got its tools
    }
    const servers = [...byServer.values()].map((s) => ({ ...s, tools: [...new Set(s.tools)].sort() }))
      .sort((a, b) => b.calls - a.calls || (a.kind === b.kind ? a.label.localeCompare(b.label) : a.kind.localeCompare(b.kind)));
    const toList = (m: Map<string, { calls: number; lastAt: number }>) => [...m].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.calls - a.calls);
    return {
      servers,
      skillsUsed: toList(merged.skills),
      agentsUsed: toList(merged.agents),
      workflows: merged.workflows,
      builtinUsed: toList(new Map([...merged.calls].filter(([k]) => !k.startsWith('mcp__')))),
      transcriptFound: !!transcript,
    };
  }
}

/* ---------- On this box: OpenClaw's gateway and the assistant project's services, read-only ---------- */

export interface BoxStatus {
  openclaw: { live: boolean; status: string; fingerprint?: string; pinMatches?: boolean | null; uptime?: string; controlUi: string; dashboards: Array<{ name: string; url: string }> } | null;
  services: Array<{ unit: string; active: string; since?: string }>;
  checkedAt: number;
}

const sh = (cmd: string, args: string[]) => new Promise<string>((resolve) => execFile(cmd, args, { timeout: 4000 }, (_e, out) => resolve(String(out ?? ''))));

/**
 * OpenClaw's gateway health on this machine. Its TLS certificate is self-signed on purpose (a phone pins its
 * SHA-256 fingerprint), so a CA check can't pass; instead the fingerprint is read and shown, to compare with the pin.
 * The probe goes only to the fixed loopback address and sends nothing secret.
 */
function openclawHealth(): Promise<{ live: boolean; status: string; fingerprint?: string }> {
  return new Promise((resolve) => {
    let fingerprint: string | undefined;
    // agent:false = a fresh TLS handshake every time; a resumed (cached) TLS session sends no certificate to read.
    const req = https.get({ ...OPENCLAW.health, agent: false, rejectUnauthorized: false, timeout: 3000 }, (res) => {
      fingerprint = (res.socket as import('node:tls').TLSSocket).getPeerCertificate?.()?.fingerprint256 || undefined;
      let body = '';
      res.on('data', (d: Buffer) => { if (body.length < 2000) body += d.toString('utf8'); });
      res.on('end', () => {
        try { const j = JSON.parse(body) as { ok?: boolean; status?: string }; resolve({ live: j.ok === true, status: String(j.status ?? (j.ok ? 'live' : 'unknown')), fingerprint }); }
        catch { resolve({ live: res.statusCode === 200, status: `HTTP ${res.statusCode}`, fingerprint }); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ live: false, status: 'no answer' }); });
    req.on('error', (e) => resolve({ live: false, status: (e as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? 'not running' : 'unreachable' }));
  });
}

export async function boxStatus(): Promise<BoxStatus> {
  // OpenClaw only while its switch is on (features/openclaw); the edition's own services (none in the clean edition) always.
  // Asked when called (not imported at load): the feature loader's own imports reach this module.
  const oc = (await import('../features/loader.js')).featureOn('openclaw');
  const globs = [...profile().extraUnitGlobs, ...(oc ? ['openclaw*'] : [])];
  const [health, ps, units] = await Promise.all([
    oc ? openclawHealth() : Promise.resolve({ live: false, status: 'off' } as { live: boolean; status: string; fingerprint?: string }),
    oc ? sh('ps', ['-u', OPENCLAW.user, '-o', 'etime=,args=']) : Promise.resolve(''),
    globs.length ? sh('systemctl', ['list-units', '--type=service', '--all', '--no-legend', '--plain', ...globs]) : Promise.resolve(''),
  ]);
  const gw = ps.split('\n').map((l) => l.trim()).find((l) => /openclaw\/dist\/index\.js gateway/.test(l));
  const services = units.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [unit, , active, sub] = l.split(/\s+/); return { unit, active: `${active}${sub ? ` (${sub})` : ''}` }; });
  const isOpenclaw = oc && (health.live || !!gw);
  return {
    openclaw: isOpenclaw ? {
      ...health,
      pinMatches: checkPin(health.fingerprint).matches,
      uptime: gw?.split(/\s+/)[0],
      controlUi: profile().openclawControlUrl,
      dashboards: profile().assistantDashboards,
    } : null,
    services,
    checkedAt: Date.now(),
  };
}

export const sessionTools = new SessionTools();
