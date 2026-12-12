import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extraPlugins } from './extraPlugins.js';

export type CommandSource = 'builtin' | 'user' | 'project' | 'skill' | 'plugin';
export interface CommandInfo { name: string; description: string; source: CommandSource }

/** Common built-in slash commands (names only; descriptions are ours). Not an exhaustive list. */
export const BUILTIN_COMMANDS: CommandInfo[] = ([
  ['/help', 'Show help and the available commands'],
  ['/clear', 'Clear the conversation and start fresh'],
  ['/compact', 'Summarize the conversation to free up context'],
  ['/context', 'Show how much of the context window is used'],
  ['/cost', 'Show token usage and cost for this session'],
  ['/model', 'Choose the model for this session'],
  ['/resume', 'Resume a previous conversation'],
  ['/agents', 'Manage subagents'],
  ['/memory', 'Edit CLAUDE.md memory files'],
  ['/permissions', 'View and edit tool permission rules'],
  ['/hooks', 'View configured hooks'],
  ['/mcp', 'Manage MCP servers'],
  ['/plugin', 'Manage plugins and marketplaces'],
  ['/review', 'Review a pull request or the current changes'],
  ['/init', 'Create a CLAUDE.md for this project'],
  ['/status', 'Show version, model, account and connectivity status'],
  ['/config', 'Open the settings interface'],
  ['/exit', 'Exit Claude Code'],
  ['/effort', 'Set the model reasoning effort'],
  ['/rewind', 'Rewind the conversation and/or code to an earlier point'],
  ['/todos', 'Show the current to-do list'],
  ['/add-dir', 'Add another working directory'],
  ['/export', 'Export the conversation to a file or the clipboard'],
  ['/login', 'Sign in to your Anthropic account'],
  ['/doctor', 'Diagnose the installation and settings'],
  ['/bug', 'Send feedback about Claude Code'],
  ['/vim', 'Toggle vim editing mode'],
  ['/terminal-setup', 'Install terminal key bindings (Shift+Enter etc.)'],
  ['/usage', 'Show plan usage and rate limits'],
] as const).map(([name, description]) => ({ name, description, source: 'builtin' as const }));

const MAX_FILES = 400;
const MAX_DEPTH = 4;
const READ_BYTES = 4096;

/** Minimal YAML frontmatter reader: top-level `key: value` pairs only (enough for name/description). */
export function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^[>|][+-]?$/.test(v)) { // block scalar: take the indented lines that follow
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim());
      v = parts.join(' ');
    }
    meta[kv[1]] = v.replace(/^(["'])(.*)\1$/, '$2');
  }
  return { meta, body: text.slice(m[0].length) };
}

function readHead(file: string): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(READ_BYTES);
    const n = fs.readSync(fd, buf, 0, READ_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function firstLine(body: string): string {
  for (const l of body.split(/\r?\n/)) {
    const t = l.replace(/^#+\s*/, '').trim();
    if (t) return t.slice(0, 200);
  }
  return '';
}

function describe(meta: Record<string, string>, body: string): string {
  return (meta.description || firstLine(body)).slice(0, 300);
}

/** Recursively collect .md files under `dir` (bounded depth and count). */
function walkMd(dir: string, budget: { n: number }, depth = 0, rel = ''): Array<{ file: string; rel: string }> {
  if (depth > MAX_DEPTH || budget.n <= 0) return [];
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const out: Array<{ file: string; rel: string }> = [];
  for (const e of entries) {
    if (budget.n <= 0) break;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkMd(full, budget, depth + 1, rel ? `${rel}/${e.name}` : e.name));
    else if (e.isFile() && e.name.endsWith('.md')) { budget.n--; out.push({ file: full, rel: rel ? `${rel}/${e.name}` : e.name }); }
  }
  return out;
}

export function scanCommandDir(dir: string, source: CommandSource, prefix = ''): CommandInfo[] {
  return walkMd(dir, { n: MAX_FILES }).map(({ file, rel }) => {
    const { meta, body } = parseFrontmatter(readHead(file));
    const name = '/' + prefix + rel.replace(/\.md$/, '').split('/').join(':');
    return { name, description: describe(meta, body), source };
  });
}

export function scanSkillDir(dir: string, source: CommandSource, prefix = ''): CommandInfo[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out: CommandInfo[] = [];
  for (const e of entries.slice(0, MAX_FILES)) {
    if (!(e.isDirectory() || e.isSymbolicLink())) continue;
    const file = path.join(dir, e.name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const { meta, body } = parseFrontmatter(readHead(file));
    out.push({ name: '/' + prefix + (meta.name || e.name), description: describe(meta, body), source });
  }
  return out;
}

/** Plugin cache layout: <cache>/<marketplace>/<plugin>/<version>/{skills/*\/SKILL.md,commands/*.md}. Newest version wins. */
export function scanPlugins(cacheDir: string): CommandInfo[] {
  const out: CommandInfo[] = [];
  const subdirs = (d: string) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { return []; } };
  const seen = new Set<string>();
  let budget = MAX_FILES;
  for (const market of subdirs(cacheDir)) {
    for (const plugin of subdirs(path.join(cacheDir, market))) {
      const versions = subdirs(path.join(cacheDir, market, plugin))
        .map((v) => ({ v, t: safeMtime(path.join(cacheDir, market, plugin, v)) }))
        .sort((a, b) => b.t - a.t);
      if (!versions.length) continue;
      const root = path.join(cacheDir, market, plugin, versions[0].v);
      const found = [...scanSkillDir(path.join(root, 'skills'), 'plugin', `${plugin}:`), ...scanCommandDir(path.join(root, 'commands'), 'plugin', `${plugin}:`)];
      for (const c of found) {
        if (seen.has(c.name) || budget-- <= 0) continue;
        seen.add(c.name);
        out.push(c);
      }
    }
  }
  return out;
}

function safeMtime(p: string): number { try { return fs.statSync(p).mtimeMs; } catch { return 0; } }

/** The skills of plugin folders a feature adds to the launch (services/extraPlugins.ts), typed /<plugin>:<skill>. Claude Code's
 *  own inventory is taken without them. Only for a project's slash list (a folder session's launch does not get them). */
export function extraCommands(projectDir?: string): CommandInfo[] {
  if (!projectDir) return [];
  return extraPlugins().flatMap((p) => scanSkillDir(path.join(p.dir, 'skills'), 'plugin', `${p.name}:`));
}

const PRIORITY: CommandSource[] = ['project', 'user', 'skill', 'plugin', 'builtin'];

/** Merge sources; on a name clash the more specific source wins (project > user > skill > plugin > builtin). */
export function mergeCommands(lists: CommandInfo[][]): CommandInfo[] {
  const byName = new Map<string, CommandInfo>();
  for (const c of lists.flat()) {
    const cur = byName.get(c.name);
    if (!cur || PRIORITY.indexOf(c.source) < PRIORITY.indexOf(cur.source)) byName.set(c.name, c);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function scanAllCommands(opts: { home?: string; projectDir?: string } = {}): CommandInfo[] {
  const home = opts.home ?? os.homedir();
  const claude = path.join(home, '.claude');
  const lists: CommandInfo[][] = [
    BUILTIN_COMMANDS,
    scanCommandDir(path.join(claude, 'commands'), 'user'),
    scanSkillDir(path.join(claude, 'skills'), 'skill'),
    scanPlugins(path.join(claude, 'plugins', 'cache')),
  ];
  if (opts.projectDir) {
    lists.push(scanCommandDir(path.join(opts.projectDir, '.claude', 'commands'), 'project'));
    lists.push(scanSkillDir(path.join(opts.projectDir, '.claude', 'skills'), 'skill'));
  }
  return mergeCommands(lists);
}

/* ---------- Claude Code's own inventory ---------- */

import { spawn } from 'node:child_process';

export interface Inventory { names: string[]; plugins: Array<{ name: string; path: string; version?: string; source?: string }>; skills?: string[]; agents?: string[] }
const invCache = new Map<string, { at: number; inv: Promise<Inventory | null> }>();
const INV_TTL_MS = 10 * 60_000;

/** Parse the `system/init` line of `claude -p --output-format stream-json`: every slash command and skill for that folder. */
export function parseInit(line: string): Inventory | null {
  try {
    const d = JSON.parse(line) as Record<string, unknown>;
    if (d.type !== 'system' || d.subtype !== 'init') return null;
    const names = [...(Array.isArray(d.slash_commands) ? d.slash_commands : []), ...(Array.isArray(d.terminal_slash_commands) ? d.terminal_slash_commands : [])]
      .filter((n): n is string => typeof n === 'string' && !n.startsWith('__'));
    const plugins = (Array.isArray(d.plugins) ? d.plugins : [])
      .filter((p): p is { name: string; path: string } => !!p && typeof (p as { name?: unknown }).name === 'string' && typeof (p as { path?: unknown }).path === 'string');
    const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    return { names: [...new Set(names)], plugins, skills: strs(d.skills), agents: strs(d.agents) };
  } catch { return null; }
}

/**
 * Ask Claude Code itself which commands and skills exist in `cwd`, without a real session: headless, hooks disabled,
 * nothing saved, user settings only, no MCP servers, and a deliberately invalid model so no request ever reaches the API. The first output line (init)
 * carries the inventory; the process is stopped as soon as it arrives.
 */
export function claudeInventory(cwd: string, bin = 'claude'): Promise<Inventory | null> {
  const hit = invCache.get(cwd);
  if (hit && Date.now() - hit.at < INV_TTL_MS) return hit.inv;
  const inv = new Promise<Inventory | null>((resolve) => {
    let done = false;
    const finish = (v: Inventory | null) => { if (!done) { done = true; resolve(v); try { child.kill('SIGTERM'); } catch { /* gone */ } } };
    const child = spawn(bin, ['-p', 'x', '--model', 'codeworks-inventory-only', '--output-format', 'stream-json', '--verbose',
      '--no-session-persistence', '--settings', '{"disableAllHooks":true}',
      // Never run anything a project folder configures (its settings' statusLine/apiKeyHelper, its .mcp.json servers):
      // user settings only, no MCP servers. Project commands/skills come from the disk scan instead.
      '--setting-sources', 'user', '--strict-mcp-config'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '';
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) { const inv = parseInit(buf.slice(0, i)); buf = buf.slice(i + 1); if (inv) return finish(inv); }
      if (buf.length > 4 * 1024 * 1024) finish(null);
    });
    child.on('error', () => finish(null));
    child.on('exit', () => finish(null));
    setTimeout(() => finish(null), 25_000).unref();
  });
  invCache.set(cwd, { at: Date.now(), inv });
  void inv.then((v) => { if (!v) invCache.delete(cwd); }); // don't cache failures
  return inv;
}

/** Descriptions for built-in commands/skills that are compiled into Claude Code (no file on disk to read). */
const BUILTIN_SKILL_DESC: Record<string, string> = {
  'code-review': 'Review the current diff or a PR for bugs', 'security-review': 'Security review of the pending changes', simplify: 'Clean up changed code (reuse, simplification)',
  'fewer-permission-prompts': 'Add an allowlist for common read-only commands', loop: 'Run a prompt or command on a recurring interval', schedule: 'Create or manage scheduled cloud agents',
  'claude-api': 'Claude API / Anthropic SDK reference', run: "Launch and drive this project's app", 'plugin-authoring': 'Make a mod (pane, status line, command, hook)',
  init: 'Create a CLAUDE.md for this project', 'update-config': 'Configure Claude Code settings.json', dataviz: 'Guidance for charts and dashboards',
  'workflow-authoring': 'Reference for writing Workflow scripts', 'deep-research': 'Multi-source research with a written report', goal: 'Set a goal for the session',
  ultrareview: 'Deep multi-agent cloud code review', usage: 'Show plan usage limits', context: 'Show what fills the context window', compact: 'Compact the conversation',
  clear: 'Start a fresh conversation', model: 'Choose the model', effort: 'Set the reasoning effort', fast: 'Toggle fast mode', config: 'Open settings', mcp: 'Manage MCP servers',
  agents: 'Manage subagents', rename: 'Rename this session', doctor: 'Check the installation', 'reload-plugins': 'Reload plugins', 'reload-skills': 'Reload skills',
  'skill-doctor': 'Report on skill health',
  advisor: 'Ask a stronger model for advice', 'auto-mode-setup': 'Set up auto mode', autocompact: 'Toggle automatic compaction', batch: 'Run a large change in parallel batches',
  color: 'Change the prompt color', debug: 'Debug Claude Code itself', design: 'Make a visual design', 'design-consent': 'Allow design sync', 'design-revoke': 'Revoke design sync',
  'design-sync': 'Sync a design system', 'extra-usage': 'Extra usage settings', focus: 'Toggle focus view', heapdump: 'Write a memory heap dump', import: 'Import settings or memory',
  'list-agents': 'List running agents', 'run-skill-generator': 'Generate a skill from this session', 'team-onboarding': 'Onboarding guide for this project',
  'usage-credits': 'Show usage credits', verify: 'Verify the recent changes actually work', 'workflow-launch-exec': 'Launch a saved workflow', 'output-style': 'Change the output style', recap: 'Summarize the session so far', insights: 'Usage insights',
};

/** The full, accurate list: Claude Code's own inventory, described from disk where possible, plus interactive-only commands. */
export async function allCommands(opts: { home?: string; projectDir?: string; cwd: string }): Promise<CommandInfo[]> {
  const home = opts.home ?? os.homedir();
  const claude = path.join(home, '.claude');
  const disk = scanAllCommands({ home, projectDir: opts.projectDir });
  const inv = await claudeInventory(opts.cwd);
  if (!inv) return mergeCommands([disk, extraCommands(opts.projectDir)]); // fall back to the disk scan
  // Descriptions: the exact plugin versions Claude Code loaded, and the claude.ai-synced skills (anthropic-skills:*).
  const described = new Map(disk.map((c) => [c.name, c]));
  for (const p of inv.plugins) {
    for (const c of [...scanSkillDir(path.join(p.path, 'skills'), 'plugin', `${p.name}:`), ...scanCommandDir(path.join(p.path, 'commands'), 'plugin', `${p.name}:`)]) described.set(c.name, c);
  }
  const synced = path.join(claude, 'skills', 'synced');
  try { for (const acct of fs.readdirSync(synced)) for (const c of scanSkillDir(path.join(synced, acct), 'skill', 'anthropic-skills:')) described.set(c.name, c); } catch { /* none */ }
  const fromClaude: CommandInfo[] = inv.names.map((n) => {
    const name = '/' + n;
    const d = described.get(name);
    return d ?? { name, description: BUILTIN_SKILL_DESC[n] ?? '', source: n.includes(':') ? (n.startsWith('anthropic-skills:') ? 'skill' : 'plugin') : 'builtin' };
  });
  return mergeCommands([BUILTIN_COMMANDS, fromClaude, disk.filter((c) => c.source === 'user' || c.source === 'project'), extraCommands(opts.projectDir)]);
}
