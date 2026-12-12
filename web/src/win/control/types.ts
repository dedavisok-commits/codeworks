/**
 * Shapes of the Control tab's API (/api/control/*), as agreed with the server side. The server may send extra fields;
 * the page reads everything defensively (a missing list is an empty list), so a partly wired server never crashes it.
 */

export const API = {
  claude: '/api/control/claude',
  openclaw: '/api/control/openclaw',
  box: '/api/control/box',
} as const;

/* ---------- preview / apply (every change) ---------- */

/** What a preview route returns: what would run, in plain words, and a single-use token for exactly that. */
export interface Preview {
  token: string;
  command?: string;
  effect?: string;
  diff?: string;
  dryRunOutput?: string;
  /** OpenClaw's dry run: false means the patch was refused and cannot be applied. */
  ok?: boolean;
}
export interface ApplyResult {
  ok: boolean; output?: string; error?: string;
  /** Claude Code wants a person to accept a command first (a plugin that installs by running one): show it, and apply this token to run it. */
  confirm?: { token: string; command: string; effect: string; display?: string };
}

/* ---------- Claude Code ---------- */

export interface PluginProvides { skills: number; commands: number; agents: number; hooks: boolean; mcpServers: string[]; lspServers: string[] }
export interface Plugin {
  id: string; name: string; marketplace: string; version: string; enabled: boolean; description: string; path: string;
  provides: PluginProvides;
}
export interface PluginsResp { plugins: Plugin[]; marketplaces: Array<{ name: string; source: string }> }
export type PluginAction = 'enable' | 'disable' | 'install' | 'uninstall' | 'update';
export interface MarketItem { id: string; name: string; marketplace: string; description: string; installed: boolean }
export interface MarketResp { available: MarketItem[] }

export type McpScope = 'user' | 'local' | 'project';
export type McpType = 'stdio' | 'http' | 'sse';
export interface McpServer {
  name: string; scope: McpScope; type: McpType; command?: string; args?: string[]; url?: string;
  envNames: string[]; headerNames: string[];
  /** Project folder of a local/project-scoped server, when the server reports it. */
  project?: string;
}
export interface McpResp { servers: McpServer[] }
export interface McpPreviewBody {
  op: 'add' | 'remove'; name: string; scope: McpScope; type?: McpType; command?: string; args?: string[]; url?: string;
  env?: Record<string, string>; headers?: Record<string, string>; project?: string;
}

export type SkillSource = 'user' | 'project' | 'plugin' | 'claude.ai' | 'bundled';
export interface Skill { name: string; source: SkillSource; origin?: string; description?: string; path?: string; editable: boolean }
export interface SkillsResp { skills: Skill[] }
export type AgentSource = 'user' | 'project' | 'plugin' | 'built-in';
export interface Agent { name: string; source: AgentSource; origin?: string; description?: string; path?: string; editable: boolean }
export interface AgentsResp { agents: Agent[] }
export interface FileResp { path: string; content: string; hash?: string }

export interface ClaudeSettings {
  model?: string | null; effortLevel?: string | null;
  permissions: { defaultMode?: string; allow: string[]; deny: string[] };
  hooks: Array<{ event: string; count: number }>;
  envNames: string[];
  statusLine?: string | null;
}

/* ---------- OpenClaw ---------- */

export interface OcStatus {
  installed: boolean; version: string | null; pinnedVersion: string | null; live: boolean; status: string;
  uptime: string | number | null; fingerprint: string | null; pinMatches: boolean | null;
  /** true: checked against the full recorded fingerprint; false: only the 3+3 bytes the profile records. */
  pinFull?: boolean; pinRecordedAt?: number | null; pinned?: string | null;
  /** The phone's pin's first and last 3 bytes ("AA:BB:CC:…:DD:EE:FF") when this server checks one; null or absent: none. */
  pinHint?: string | null;
  /** Where applied patches are kept, said short; null or absent: they aren't saved. */
  patchesFolder?: string | null;
  controlUi: string; dashboards: Array<{ name: string; url: string }>; services: Array<{ unit: string; active: string }>;
}
export interface OcConfig { available: boolean; reason?: string; config?: unknown; secretPaths?: string[] }
export interface OcPairings { available: boolean; reason?: string; devices: Array<Record<string, unknown>>; nodes: Array<Record<string, unknown>> }
export interface OcLogs { available: boolean; reason?: string; lines: string[] }

/* ---------- This server ---------- */

export interface BoxDisk { mount: string; fs: string; size: number | string; used: number | string; pct: number }
export interface BoxSnapshot { name: string; size: number | string; pct: number; createdAt: string | number | null; vg?: string }
export interface BoxService { unit: string; description: string; active: string; sub: string; since: string | number | null; restartable: boolean; reloadable?: boolean }
export interface BoxPeer { name: string; ip: string; os: string; online: boolean; lastSeen: string | number | null }
export interface BoxCert { name: string; file: string; notAfter: string; daysLeft: number }
export interface BoxCron { source: string; schedule: string; command: string }
export interface BoxOverview {
  host: string; os: string; uptime: number | string; load: number[];
  cpu: { cores: number; model: string };
  mem: { total: number; used: number; avail: number };
  disks: BoxDisk[];
  snapshots: { available: boolean; items: BoxSnapshot[]; warning?: string; reason?: string };
  tailscale: { self: { name: string; ip: string } | null; peers: BoxPeer[]; available?: boolean };
  firewall: { available: boolean; active: boolean; summary: string };
  services: BoxService[];
  certs: BoxCert[];
  cron: BoxCron[];
}
