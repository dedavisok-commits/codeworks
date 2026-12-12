import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { HttpError } from '../../lib/fsafe.js';
import { parseFrontmatter, claudeInventory, allCommands, type Inventory } from '../commands.js';
import { extraPlugins } from '../extraPlugins.js';
import { isOurHook } from '../hookInstaller.js';
import { create, take } from './tokens.js';
import { accounts, accountById, accountEnv, SECOND, type AccountId } from '../accounts.js';
import { boxName } from '../../lib/owner.js';
import { profile } from '../../profile/index.js';

/**
 * Control tab, "Claude Code" column: what Claude Code on this box has (plugins, marketplaces, MCP servers, skills,
 * subagents, user settings) and the changes the owner may make to it.
 *
 * Reads come from Claude Code's own files and its read-only CLI listings. Every change is two steps: a preview that
 * shows the exact command (or settings diff) and stores it under a single-use token (./tokens.ts), then an apply that
 * runs exactly that. Plugin and MCP changes go through the official CLI (`claude plugin …`, `claude mcp …`), run with
 * execFile (no shell), a timeout, and a fixed allowlist of subcommands. Secrets (env and header values, tokens in URLs
 * or output) are never returned: only their names, values as ••••.
 */

export const MASK = '••••';
const LIST_TIMEOUT_MS = 30_000;
const CATALOG_TIMEOUT_MS = 60_000;
const CHANGE_TIMEOUT_MS = 180_000;
const CATALOG_TTL_MS = 5 * 60_000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_OUTPUT_CHARS = 20_000;
const PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}@[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MODEL_ALIASES = ['opus', 'sonnet', 'haiku', 'fable', 'opusplan', 'opus[1m]', 'sonnet[1m]'];
const FULL_MODEL = /^claude-[a-z0-9][a-z0-9.-]{0,62}[a-z0-9](\[1m\])?$/;
/** Claude Code's built-in subagents (no file on disk describes them). */
const BUILTIN_AGENTS: Record<string, string> = {
  'general-purpose': 'General-purpose agent for research and multi-step tasks',
  Explore: 'Fast, read-only search of the code',
  Plan: 'Plans an implementation (read-only)',
  'statusline-setup': "Sets up Claude Code's status line",
};

/* ---------------------------------------------------------------- types */

export type Scope = 'user' | 'local' | 'project';
export interface Provides { skills: number; commands: number; agents: number; hooks: boolean; mcpServers: string[]; lspServers: string[] }
export interface PluginInfo {
  id: string; name: string; marketplace: string; version: string; enabled: boolean; description: string; path: string;
  scope: string; installedAt?: string; lastUpdated?: string; provides: Provides;
}
export interface MarketplaceInfo { name: string; source: string; lastUpdated?: string }
export interface CatalogEntry { id: string; name: string; marketplace: string; description: string; installed: boolean; installCount?: number }
export interface McpServerInfo {
  name: string; scope: Scope; project?: string; type: string; command?: string; url?: string;
  envNames: string[]; headerNames: string[]; argCount: number;
}
export interface SkillInfo {
  name: string; title?: string; source: 'user' | 'project' | 'plugin' | 'claude.ai' | 'bundled'; origin: string; description: string;
  path?: string; editable: boolean; viewable: boolean; enabled?: boolean;
}
export interface AgentInfo {
  name: string; source: 'user' | 'project' | 'plugin' | 'built-in'; origin: string; description: string;
  path?: string; editable: boolean; viewable: boolean; model?: string; enabled?: boolean;
}
export interface SettingsView {
  file: string; model: string | null; effortLevel: string | null;
  permissions: { defaultMode?: string; allow: string[]; deny: string[]; ask: string[] };
  hooks: Array<{ event: string; count: number; codeworks: number }>;
  envNames: string[]; statusLine?: string;
}

export interface RunResult { code: number | null; stdout: string; stderr: string; timedOut: boolean }
/** Runs `claude <args>` (the program is fixed). A fake in tests. */
export type Runner = (args: string[], opts: { cwd: string; timeoutMs: number; account?: AccountId }) => Promise<RunResult>;

export interface ClaudeConfigDeps {
  /** Whose ~/.claude and ~/.claude.json are read and written (a temp dir in tests). */
  home: string;
  run: Runner;
  /** Project folders (ctx.snapshot.projects). */
  projects: () => string[];
  /** Claude Code's own inventory of skills/agents (commands.ts claudeInventory). */
  inventory: (cwd: string) => Promise<Inventory | null>;
  /** Descriptions of built-in commands/skills, by name without the slash. */
  bundledDescriptions: (cwd: string) => Promise<Map<string, string>>;
  now: () => Date;
  /** Whether the owner's second Claude account (claude2) exists, so user/local tool servers are kept in step on both. */
  hasSecond: () => boolean;
}

/* ---------------------------------------------------------------- the CLI runner */

/** The only `claude` subcommands this module ever runs. */
const SUBCOMMANDS: string[][] = [
  ['plugin', 'list'], ['plugin', 'marketplace', 'list'],
  ['plugin', 'enable'], ['plugin', 'disable'], ['plugin', 'install'], ['plugin', 'uninstall'], ['plugin', 'update'],
  ['mcp', 'add'], ['mcp', 'add-json'], ['mcp', 'remove'],
];
const READ_ONLY = new Set(['plugin list', 'plugin marketplace list']);

export function allowedSubcommand(args: string[]): string | null {
  for (const s of SUBCOMMANDS) if (s.every((w, i) => args[i] === w)) return s.join(' ');
  return null;
}

export const claudeRunner: Runner = (args, opts) => new Promise((resolve) => {
  const sub = allowedSubcommand(args);
  if (!sub) { resolve({ code: null, stdout: '', stderr: 'Refused: not an allowed claude command.', timedOut: false }); return; }
  // Belt and braces: the unit tests must never change Claude Code's real configuration.
  if (process.env.VITEST && !READ_ONLY.has(sub)) { resolve({ code: null, stdout: '', stderr: `Refused under the test runner: claude ${sub}`, timedOut: false }); return; }
  const child = execFile('claude', args, {
    cwd: opts.cwd, timeout: opts.timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true,
    // Main never inherits a CLAUDE_CONFIG_DIR; claude2 gets its own.
    env: { ...accountEnv(opts.account ?? '1'), NO_COLOR: '1', FORCE_COLOR: '0' },
  }, (err, stdout, stderr) => {
    const e = err as (Error & { code?: number | string; killed?: boolean; signal?: string | null }) | null;
    // Never e.message: it starts with "Command failed: claude …" and would echo the arguments (secret values included).
    const why = !e || typeof e.code === 'number' || e.killed ? ''
      : e.code === 'ENOENT' ? 'claude was not found on PATH.'
        : e.signal ? `claude was stopped by ${e.signal}.` : `claude could not run (${String(e.code ?? 'error')}).`;
    resolve({
      code: e ? (typeof e.code === 'number' ? e.code : null) : 0,
      stdout: String(stdout ?? ''),
      stderr: String(stderr ?? '') + (why ? `\n${why}` : ''),
      timedOut: !!e?.killed,
    });
  });
  child.stdin?.end(); // never interactive
});

/* ---------------------------------------------------------------- secrets and display helpers */

/** Replace known secret values and anything that looks like a credential with ••••. */
export function maskSecrets(text: string, known: string[] = []): string {
  let out = text;
  for (const v of [...known].sort((a, b) => b.length - a.length)) if (v && v.length >= 3) out = out.split(v).join(MASK);
  return out
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${MASK}`)
    .replace(/(\/\/)[^/\s:@]+:[^/\s@]+@/g, `$1${MASK}@`)
    .replace(/\b([A-Za-z0-9_-]*(?:api[_-]?key|apikey|token|secret|password|passwd|credential)[A-Za-z0-9_-]*)(\s*[=:]\s*)(["']?)[^\s"',;&*)]{4,}/gi, `$1$2$3${MASK}`)
    .replace(/\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})/g, MASK);
}

/** Long random-looking strings (keys, tokens) — used to hide URL path segments and command arguments. */
export function looksSecret(s: string): boolean {
  return s.length >= 20 && /[A-Za-z]/.test(s) && /\d/.test(s) && /^[A-Za-z0-9_\-+=.~]+$/.test(s) && !/^[a-z]+(?:[-.][a-z0-9]+)*$/.test(s);
}

/** A URL people may see: no user/password, no query string, random-looking path segments hidden. */
export function safeUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { return '(invalid URL)'; }
  const segs = u.pathname.split('/').map((s) => { let d = s; try { d = decodeURIComponent(s); } catch { /* keep */ } return looksSecret(d) ? MASK : s; });
  return `${u.protocol}//${u.host}${segs.join('/')}${u.search ? `?${MASK}` : ''}`;
}

/** Hide argument values that are probably secrets: --api-key X, --token=X, sk-…, long random strings. */
export function maskArgs(args: string[]): string[] {
  const SECRET_FLAG = /^--?[A-Za-z0-9_-]*(?:key|token|secret|password|passwd|auth|credential)[A-Za-z0-9_-]*$/i;
  return args.map((a, i) => {
    const kv = /^(--?[A-Za-z0-9_-]*(?:key|token|secret|password|passwd|auth|credential)[A-Za-z0-9_-]*)=(.*)$/i.exec(a);
    if (kv) return `${kv[1]}=${MASK}`;
    if (i > 0 && SECRET_FLAG.test(args[i - 1])) return MASK;
    if (looksSecret(a)) return MASK;
    return maskSecrets(a);
  });
}

/** The parts of a URL that are secret: user, password, the query string, and random-looking path segments. */
export function urlSecrets(u: URL): string[] {
  const out: string[] = [];
  for (const part of [u.username, u.password]) {
    if (!part) continue;
    out.push(part);
    try { out.push(decodeURIComponent(part)); } catch { /* keep the encoded form only */ }
  }
  if (u.search.length > 1) out.push(u.search.slice(1));
  for (const seg of u.pathname.split('/')) if (looksSecret(seg)) out.push(seg);
  return out;
}

/**
 * A tool server's saved settings, safe to show: env and header values, secret-looking arguments and values, and the
 * secret parts of its address become ••••. The values that were hidden are added to `secrets` (to hide in output too).
 */
export function maskConfig(cfg: unknown, secrets: string[], key = ''): unknown {
  const SECRETISH = /key|token|secret|password|passwd|auth|credential/i;
  if (typeof cfg === 'string') {
    if (key === 'url') {
      try { const u = new URL(cfg); secrets.push(...urlSecrets(u)); return safeUrl(cfg); } catch { return maskSecrets(cfg); }
    }
    if (SECRETISH.test(key) || looksSecret(cfg)) { if (cfg) secrets.push(cfg); return MASK; }
    return maskSecrets(cfg);
  }
  if (Array.isArray(cfg)) {
    if (key === 'args') {
      const strs = cfg.filter((a): a is string => typeof a === 'string');
      const masked = maskArgs(strs);
      strs.forEach((a, i) => { if (masked[i] !== a) secrets.push(a); });
      let j = 0;
      return cfg.map((a) => (typeof a === 'string' ? masked[j++] : maskConfig(a, secrets)));
    }
    return cfg.map((x) => maskConfig(x, secrets, key));
  }
  if (isObj(cfg)) {
    const out: Obj = {};
    for (const [k, v] of Object.entries(cfg)) {
      if ((key === 'env' || key === 'headers') && typeof v === 'string') { if (v) secrets.push(v); out[k] = MASK; } else out[k] = maskConfig(v, secrets, k);
    }
    return out;
  }
  return cfg;
}

/** Quote one argument for display as a shell command. */
export function shellQuote(a: string): string {
  if (a === '') return "''";
  return /^[A-Za-z0-9_@%+=:,./[\]-]+$/.test(a) || a === MASK || /^[A-Za-z0-9_]+=••••$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
const clip = (s: string, n = MAX_OUTPUT_CHARS) => (s.length > n ? `${s.slice(0, n)}\n… (output cut)` : s);
const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');

/* ---------------------------------------------------------------- small fs helpers */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function readJson(file: string, maxBytes = 32 * 1024 * 1024): unknown {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > maxBytes) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { return null; }
}

function readHead(file: string, bytes = 8192): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(bytes);
    return buf.subarray(0, fs.readSync(fd, buf, 0, bytes, 0)).toString('utf8');
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function listDir(dir: string): fs.Dirent[] {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name)); } catch { return []; }
}

function isDirLike(dir: string, e: fs.Dirent): boolean {
  if (e.isDirectory()) return true;
  if (!e.isSymbolicLink()) return false;
  try { return fs.statSync(path.join(dir, e.name)).isDirectory(); } catch { return false; }
}

/** Skill folders in `dir`: <dir>/<name>/SKILL.md. */
function skillDirs(dir: string, limit = 500): Array<{ dirName: string; file: string }> {
  const out: Array<{ dirName: string; file: string }> = [];
  for (const e of listDir(dir)) {
    if (out.length >= limit) break;
    if (!isDirLike(dir, e)) continue;
    const file = path.join(dir, e.name, 'SKILL.md');
    if (fs.existsSync(file)) out.push({ dirName: e.name, file });
  }
  return out;
}

/** *.md files under `dir` (bounded depth and count). */
function mdFiles(dir: string, depth = 0, budget = { n: 500 }): string[] {
  if (depth > 3 || budget.n <= 0) return [];
  const out: string[] = [];
  for (const e of listDir(dir)) {
    if (budget.n <= 0) break;
    const full = path.join(dir, e.name);
    if (isDirLike(dir, e)) out.push(...mdFiles(full, depth + 1, budget));
    else if (e.name.endsWith('.md')) { budget.n--; out.push(full); }
  }
  return out;
}

function describeMd(file: string): { name: string; description: string; model?: string } {
  const { meta, body } = parseFrontmatter(readHead(file));
  let description = meta.description ?? '';
  if (!description) for (const l of body.split(/\r?\n/)) { const t = l.replace(/^#+\s*/, '').trim(); if (t) { description = t; break; } }
  return { name: meta.name ?? '', description: description.replace(/\\n/g, ' ').replace(/\\(["'\\])/g, '$1').slice(0, 500), model: meta.model || undefined };
}

/** A manifest path ("./skills", ["./a.md"]) resolved inside the plugin root; outside paths are ignored. */
function manifestPaths(root: string, v: unknown): string[] {
  const list = typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  return list.map((p) => path.resolve(root, p)).filter((p) => p === root || p.startsWith(root + path.sep));
}

function serverNames(v: unknown, root: string, depth = 0): string[] {
  if (depth > 2) return [];
  if (typeof v === 'string') return manifestPaths(root, v).flatMap((f) => serverNames(readJson(f, 1024 * 1024), root, depth + 1));
  if (Array.isArray(v)) return v.flatMap((x) => serverNames(x, root, depth + 1));
  if (!isObj(v)) return [];
  const inner = isObj(v.mcpServers) ? v.mcpServers : isObj(v.lspServers) ? v.lspServers : v;
  return Object.keys(inner).filter((k) => isObj(inner[k]));
}

/** What a plugin folder provides, from its manifest (or marketplace entry) and its standard folders. */
export function pluginProvides(root: string, manifest: Obj): Provides {
  const skills = new Set<string>();
  for (const d of [path.join(root, 'skills'), ...manifestPaths(root, manifest.skills)]) {
    if (fs.existsSync(path.join(d, 'SKILL.md'))) skills.add(path.join(d, 'SKILL.md'));
    for (const s of skillDirs(d)) skills.add(s.file);
  }
  const countMd = (dirs: string[]) => {
    const files = new Set<string>();
    for (const d of dirs) {
      try { if (fs.statSync(d).isFile()) { if (d.endsWith('.md')) files.add(d); continue; } } catch { continue; }
      for (const f of mdFiles(d)) files.add(f);
    }
    return files.size;
  };
  const uniq = (xs: string[]) => [...new Set(xs)].sort();
  return {
    skills: skills.size,
    commands: countMd([path.join(root, 'commands'), ...manifestPaths(root, manifest.commands)]),
    agents: countMd([path.join(root, 'agents'), ...manifestPaths(root, manifest.agents)]),
    hooks: fs.existsSync(path.join(root, 'hooks', 'hooks.json')) || (manifest.hooks !== undefined && manifest.hooks !== null),
    mcpServers: uniq([...serverNames(readJson(path.join(root, '.mcp.json'), 1024 * 1024), root), ...serverNames(manifest.mcpServers, root)]),
    lspServers: uniq([...serverNames(readJson(path.join(root, '.lsp.json'), 1024 * 1024), root), ...serverNames(manifest.lspServers, root)]),
  };
}

function describeSource(s: unknown): string {
  if (typeof s === 'string') return maskSecrets(s);
  if (!isObj(s)) return 'unknown';
  const t = str(s.source) || 'unknown';
  const loc = str(s.repo) || str(s.url) || str(s.path) || str(s.package);
  if (!loc) return t;
  return `${t}:${/^https?:\/\//i.test(loc) ? safeUrl(loc) : maskSecrets(loc)}`;
}

/** Local time as YYYYMMDD-HHMMSS (this server's own time zone). */
function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** Write via a temp file and rename, keeping the file's mode. */
function writeAtomic(real: string, data: Buffer | string, mode: number): void {
  const tmp = path.join(path.dirname(real), `.${path.basename(real)}.cw-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, data, { mode, flag: 'wx' });
    fs.renameSync(tmp, real);
    fs.chmodSync(real, mode);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

/* ---------------------------------------------------------------- parsers for the CLI's JSON */

interface InstalledRow { id: string; version: string; scope: string; enabled: boolean; installPath: string; installedAt?: string; lastUpdated?: string }

/** `claude plugin list --json` (Claude Code 2.1.296): [{ id, version, scope, enabled, installPath, installedAt, lastUpdated, projectEnabled }]. */
export function parsePluginList(json: string): InstalledRow[] | null {
  let d: unknown;
  try { d = JSON.parse(json); } catch { return null; }
  const rows = Array.isArray(d) ? d : isObj(d) && Array.isArray(d.installed) ? d.installed : null;
  if (!rows) return null;
  return rows.filter(isObj).filter((p) => typeof p.id === 'string' && PLUGIN_ID.test(p.id)).map((p) => ({
    id: p.id as string, version: str(p.version), scope: str(p.scope) || 'user', enabled: p.enabled === true,
    installPath: str(p.installPath), installedAt: str(p.installedAt) || undefined, lastUpdated: str(p.lastUpdated) || undefined,
  }));
}

interface CatalogRow { id: string; name: string; marketplace: string; description: string; installCount?: number }

/** `claude plugin list --available --json`: { installed: [...], available: [{ pluginId, name, description, marketplaceName, installCount }] }. */
export function parseAvailable(json: string): { rows: CatalogRow[]; installed: InstalledRow[] } | null {
  let d: unknown;
  try { d = JSON.parse(json); } catch { return null; }
  if (!isObj(d) || !Array.isArray(d.available)) return null;
  const rows = d.available.filter(isObj).filter((p) => typeof p.pluginId === 'string' && PLUGIN_ID.test(p.pluginId)).map((p) => ({
    id: p.pluginId as string, name: str(p.name) || (p.pluginId as string).split('@')[0], marketplace: str(p.marketplaceName) || (p.pluginId as string).split('@')[1],
    description: str(p.description).slice(0, 500), ...(typeof p.installCount === 'number' ? { installCount: p.installCount } : {}),
  }));
  return { rows, installed: parsePluginList(JSON.stringify(d.installed ?? [])) ?? [] };
}

/* ---------------------------------------------------------------- payloads stored under preview tokens */

/** A command Claude Code wants a person to accept before a plugin install runs it (see commandConfirm). */
export interface CommandConfirm { token: string; command: string; sha256: string; display: string; effect: string }
/** Install refusals that carry a command to show a person (command-source installs, archive header helpers). */
const CONFIRM_CODES = new Set(['command_source_refused', 'command_source_declined', 'entry_helper_unconfirmed', 'entry_helper_declined']);
/** The last line of `out` that parses as a JSON object (claude --json prints one result line). */
export function lastJsonLine(out: string): Record<string, unknown> | null {
  const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { const v = JSON.parse(lines[i]) as unknown; if (isObj(v)) return v; } catch { /* not JSON */ }
  }
  return null;
}
interface CommandPayload {
  kind: 'claude-plugin' | 'claude-mcp'; sid: string; argv: string[]; cwd: string; display: string; secrets: string[];
  /** MCP user/local changes: run on Main, then on claude2 (the two accounts keep their own lists). */
  both?: boolean;
  /** Run on this account only (copying a tool server to the other account). */
  account?: AccountId;
}
/** What claude2 says when a remove finds nothing to remove, or an add finds the server already there. */
const ALREADY_GONE = /\b(no (?:\w+-scoped )?mcp server (?:found|named)|mcp server \S+ (?:not found|does not exist)|no mcp server)\b/i;
const ALREADY_THERE = /\balready exists?\b/i;
interface SettingsPayload { kind: 'claude-settings'; sid: string; set: Record<string, string | null>; before: Record<string, unknown> }

/* ---------------------------------------------------------------- the service */

export class ClaudeConfig {
  readonly deps: ClaudeConfigDeps;
  private chain: Promise<unknown> = Promise.resolve();
  private catalogCache: { at: number; rows: CatalogRow[]; installed: Set<string> } | null = null;
  private catalogInflight: Promise<{ rows: CatalogRow[]; installed: Set<string> }> | null = null;
  private marketCache = new Map<string, { mtime: number; entries: Map<string, Obj> }>();

  constructor(deps: Partial<ClaudeConfigDeps> = {}) {
    const home = deps.home ?? os.homedir();
    this.deps = {
      home,
      run: deps.run ?? claudeRunner,
      projects: deps.projects ?? (() => []),
      inventory: deps.inventory ?? ((cwd) => claudeInventory(cwd)),
      bundledDescriptions: deps.bundledDescriptions ?? (async (cwd) => new Map((await allCommands({ home, cwd })).map((c) => [c.name.replace(/^\//, ''), c.description]))),
      now: deps.now ?? (() => new Date()),
      hasSecond: deps.hasSecond ?? (() => accounts((p) => fs.existsSync(p === SECOND.dir ? path.join(home, '.claude2') : p)).length > 1),
    };
  }

  private get home() { return this.deps.home; }
  private get claudeDir() { return path.join(this.home, '.claude'); }
  private get pluginsDir() { return path.join(this.claudeDir, 'plugins'); }
  settingsFile(): string { return path.join(this.claudeDir, 'settings.json'); }

  /** One change at a time. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /* ---------------- plugins ---------------- */

  private knownMarketplaces(): Array<{ name: string; source: unknown; installLocation: string; lastUpdated?: string }> {
    const d = readJson(path.join(this.pluginsDir, 'known_marketplaces.json'));
    if (!isObj(d)) return [];
    return Object.entries(d).filter(([, v]) => isObj(v)).map(([name, v]) => {
      const o = v as Obj;
      return { name, source: o.source, installLocation: str(o.installLocation), lastUpdated: str(o.lastUpdated) || undefined };
    });
  }

  /** Plugin entries of one marketplace's catalog (cached by mtime). */
  private marketEntries(marketplace: string): Map<string, Obj> {
    const m = this.knownMarketplaces().find((x) => x.name === marketplace);
    if (!m || !path.isAbsolute(m.installLocation)) return new Map();
    const file = path.join(m.installLocation, '.claude-plugin', 'marketplace.json');
    let mtime: number;
    try { mtime = fs.statSync(file).mtimeMs; } catch { return new Map(); }
    const hit = this.marketCache.get(file);
    if (hit && hit.mtime === mtime) return hit.entries;
    const d = readJson(file);
    const entries = new Map<string, Obj>();
    if (isObj(d) && Array.isArray(d.plugins)) for (const p of d.plugins) if (isObj(p) && typeof p.name === 'string') entries.set(p.name, p);
    this.marketCache.set(file, { mtime, entries });
    return entries;
  }

  /** Installed plugins: Claude Code's own listing (it knows which are enabled), else its files. */
  private async installed(): Promise<{ rows: InstalledRow[]; source: 'cli' | 'files' }> {
    const r = await this.deps.run(['plugin', 'list', '--json'], { cwd: this.home, timeoutMs: LIST_TIMEOUT_MS });
    const rows = r.code === 0 ? parsePluginList(r.stdout) : null;
    if (rows) return { rows, source: 'cli' };
    return { rows: this.installedFromFiles(), source: 'files' };
  }

  private installedFromFiles(): InstalledRow[] {
    const d = readJson(path.join(this.pluginsDir, 'installed_plugins.json'));
    const s = readJson(this.settingsFile());
    const enabled = isObj(s) && isObj(s.enabledPlugins) ? s.enabledPlugins : {};
    if (!isObj(d) || !isObj(d.plugins)) return [];
    const out: InstalledRow[] = [];
    for (const [id, v] of Object.entries(d.plugins)) {
      if (!PLUGIN_ID.test(id)) continue;
      for (const e of (Array.isArray(v) ? v : [v]).filter(isObj)) {
        out.push({ id, version: str(e.version), scope: str(e.scope) || 'user', enabled: enabled[id] === true, installPath: str(e.installPath), installedAt: str(e.installedAt) || undefined, lastUpdated: str(e.lastUpdated) || undefined });
      }
    }
    return out;
  }

  private describePlugin(row: InstalledRow): PluginInfo {
    const [name, marketplace] = row.id.split('@');
    const root = path.isAbsolute(row.installPath) ? row.installPath : '';
    const manifestRaw = root ? readJson(path.join(root, '.claude-plugin', 'plugin.json'), 1024 * 1024) : null;
    const entry = this.marketEntries(marketplace).get(name) ?? {};
    const manifest: Obj = { ...entry, ...(isObj(manifestRaw) ? manifestRaw : {}) };
    return {
      id: row.id, name, marketplace, version: row.version || str(manifest.version), enabled: row.enabled,
      description: (str(manifest.description) || str(entry.description)).slice(0, 1000), path: row.installPath, scope: row.scope,
      installedAt: row.installedAt, lastUpdated: row.lastUpdated,
      provides: root ? pluginProvides(root, manifest) : { skills: 0, commands: 0, agents: 0, hooks: false, mcpServers: [], lspServers: [] },
    };
  }

  async listPlugins(): Promise<{ plugins: PluginInfo[]; marketplaces: MarketplaceInfo[]; source: 'cli' | 'files' }> {
    const { rows, source } = await this.installed();
    return {
      plugins: rows.map((r) => this.describePlugin(r)).sort((a, b) => a.id.localeCompare(b.id)),
      marketplaces: this.knownMarketplaces().map((m) => ({ name: m.name, source: describeSource(m.source), lastUpdated: m.lastUpdated })),
      source,
    };
  }

  private async catalogAll(): Promise<{ rows: CatalogRow[]; installed: Set<string> }> {
    if (this.catalogCache && Date.now() - this.catalogCache.at < CATALOG_TTL_MS) return this.catalogCache;
    if (this.catalogInflight) return this.catalogInflight;
    this.catalogInflight = (async () => {
      const r = await this.deps.run(['plugin', 'list', '--available', '--json'], { cwd: this.home, timeoutMs: CATALOG_TIMEOUT_MS });
      const parsed = r.code === 0 ? parseAvailable(r.stdout) : null;
      const installedRows = parsed ? parsed.installed : this.installedFromFiles();
      const installed = new Set(installedRows.map((p) => p.id));
      let rows: CatalogRow[];
      if (parsed) rows = parsed.rows;
      else {
        rows = [];
        for (const m of this.knownMarketplaces()) {
          for (const [name, e] of this.marketEntries(m.name)) rows.push({ id: `${name}@${m.name}`, name, marketplace: m.name, description: str(e.description).slice(0, 500) });
        }
      }
      // The CLI leaves installed plugins out of "available": add them back so a search shows them as installed.
      const have = new Set(rows.map((x) => x.id));
      for (const p of installedRows) {
        if (have.has(p.id)) continue;
        const d = this.describePlugin(p);
        rows.push({ id: p.id, name: d.name, marketplace: d.marketplace, description: d.description.slice(0, 500) });
        have.add(p.id);
      }
      this.catalogCache = { at: Date.now(), rows, installed };
      return this.catalogCache;
    })().finally(() => { this.catalogInflight = null; });
    return this.catalogInflight;
  }

  async catalog(q: string, limit = 100): Promise<{ available: CatalogEntry[]; total: number }> {
    const { rows, installed } = await this.catalogAll();
    const needle = q.trim().toLowerCase().slice(0, 100);
    const rank = (r: CatalogRow): number => {
      if (!needle) return 0;
      const n = r.name.toLowerCase();
      if (n === needle) return 0;
      if (n.startsWith(needle)) return 1;
      if (n.includes(needle)) return 2;
      if (r.id.toLowerCase().includes(needle)) return 3;
      return r.description.toLowerCase().includes(needle) ? 4 : -1;
    };
    const hits = rows.map((r) => ({ r, k: rank(r) })).filter((x) => x.k >= 0);
    hits.sort((a, b) => a.k - b.k || Number(installed.has(b.r.id)) - Number(installed.has(a.r.id)) || (b.r.installCount ?? 0) - (a.r.installCount ?? 0) || a.r.id.localeCompare(b.r.id));
    const n = Math.max(1, Math.min(500, Math.floor(limit) || 100));
    return { available: hits.slice(0, n).map(({ r }) => ({ ...r, installed: installed.has(r.id) })), total: hits.length };
  }

  async previewPlugin(body: unknown, sid: string): Promise<{ command: string; effect: string; token: string }> {
    const b = isObj(body) ? body : {};
    const action = str(b.action);
    const id = str(b.id);
    if (!['enable', 'disable', 'install', 'uninstall', 'update'].includes(action)) throw new HttpError(400, 'action must be enable, disable, install, uninstall or update');
    if (!PLUGIN_ID.test(id)) throw new HttpError(400, 'id must look like name@marketplace');
    const [name, marketplace] = id.split('@');
    let argv: string[];
    let effect: string;
    if (action === 'install') {
      const { rows } = await this.installed();
      if (rows.some((r) => r.id === id)) throw new HttpError(409, `${id} is already installed.`);
      const cat = await this.catalogAll();
      if (!cat.rows.some((r) => r.id === id)) throw new HttpError(404, `${id} is not in any marketplace Claude Code knows.`);
      argv = ['plugin', 'install', id, '--scope', 'user', '--json'];
      effect = `Installs ${name} from the ${marketplace} marketplace for your user (every project) and turns it on for new Claude Code sessions. `
        + `Plugins can run code on ${boxName()} (hooks, MCP servers): install only ones you trust. If the marketplace installs it by running a command, you are shown that exact command next and it runs only if you say so.`;
    } else {
      const { rows } = await this.installed();
      const row = rows.find((r) => r.id === id);
      if (!row) throw new HttpError(404, `${id} is not installed.`);
      if (row.scope !== 'user') throw new HttpError(409, `${id} is installed in ${row.scope} scope (one project). Change it from Claude Code in that project.`);
      const p = this.describePlugin(row);
      const parts = [p.provides.hooks ? 'hooks' : '', p.provides.mcpServers.length ? `MCP servers (${p.provides.mcpServers.join(', ')})` : '', p.provides.skills ? `${p.provides.skills} skill(s)` : '', p.provides.agents ? `${p.provides.agents} agent(s)` : ''].filter(Boolean).join(', ');
      if (action === 'enable') {
        if (row.enabled) throw new HttpError(409, `${id} is already enabled.`);
        argv = ['plugin', 'enable', id, '--scope', 'user'];
        effect = `Turns ${name} on in your user settings, for every project. New Claude Code sessions load it${parts ? ` (${parts})` : ''}; running sessions pick it up after /reload-plugins or a restart.`;
      } else if (action === 'disable') {
        if (!row.enabled) throw new HttpError(409, `${id} is already disabled.`);
        argv = ['plugin', 'disable', id, '--scope', 'user'];
        effect = `Turns ${name} off in your user settings. It stays installed and can be turned back on. New Claude Code sessions stop loading it${parts ? ` (${parts})` : ''}.`;
      } else if (action === 'uninstall') {
        // Its saved data is kept unless the owner ticks "Also delete its saved data" (b.deleteData).
        const deleteData = b.deleteData === true;
        argv = ['plugin', 'uninstall', id, '--scope', 'user', ...(deleteData ? [] : ['--keep-data'])];
        effect = deleteData
          ? `Removes ${name} (user scope) and deletes its saved data (~/.claude/plugins/data/${id}/): reinstalling starts from scratch. New Claude Code sessions stop loading it.`
          : `Removes ${name} (user scope). Its saved data in ~/.claude/plugins/data is kept, so reinstalling restores it. New Claude Code sessions stop loading it.`;
      } else {
        argv = ['plugin', 'update', id, '--scope', 'user'];
        effect = `Updates ${name} (now ${row.version || 'unknown version'}) to the newest version in the ${marketplace} marketplace. Restart Claude Code sessions to use the new version.`;
      }
    }
    const display = `claude ${argv.map(shellQuote).join(' ')}`;
    const token = create<CommandPayload>({ kind: 'claude-plugin', sid, argv, cwd: this.home, display, secrets: [] });
    return { command: display, effect, token };
  }

  /* ---------------- MCP servers ---------------- */

  private projectList(): string[] { return this.deps.projects().map((p) => path.resolve(p)); }

  /** claude2's own .claude.json (its user-scope and local-scope tool servers live there). */
  private claude2Json(): string { return path.join(this.home, '.claude2', '.claude.json'); }
  private claudeJson(id: AccountId): string { return id === '2' ? this.claude2Json() : path.join(this.home, '.claude.json'); }

  /** User-scope tool server settings of one account, by name: only used to copy one to the other account. */
  private userServers(id: AccountId): Obj {
    const cfg = readJson(this.claudeJson(id));
    return isObj(cfg) && isObj(cfg.mcpServers) ? cfg.mcpServers : {};
  }

  listMcp(): { servers: McpServerInfo[]; accounts?: { names: string[]; onlyMain: string[]; onlyClaude2: string[] } } {
    const view = (name: string, scope: Scope, c: unknown, project?: string): McpServerInfo => {
      const o = isObj(c) ? c : {};
      return {
        name, scope, ...(project ? { project } : {}),
        type: str(o.type) || (typeof o.url === 'string' ? 'http' : 'stdio'),
        ...(typeof o.command === 'string' ? { command: maskSecrets(o.command) } : {}),
        ...(typeof o.url === 'string' ? { url: safeUrl(o.url) } : {}),
        envNames: isObj(o.env) ? Object.keys(o.env).sort() : [],
        headerNames: isObj(o.headers) ? Object.keys(o.headers).sort() : [],
        argCount: Array.isArray(o.args) ? o.args.length : 0,
      };
    };
    const out: McpServerInfo[] = [];
    const cfg = readJson(path.join(this.home, '.claude.json'));
    if (isObj(cfg)) {
      if (isObj(cfg.mcpServers)) for (const [n, c] of Object.entries(cfg.mcpServers)) out.push(view(n, 'user', c));
      if (isObj(cfg.projects)) {
        for (const [proj, v] of Object.entries(cfg.projects)) {
          if (isObj(v) && isObj(v.mcpServers)) for (const [n, c] of Object.entries(v.mcpServers)) out.push(view(n, 'local', c, proj));
        }
      }
    }
    for (const p of this.projectList()) {
      const d = readJson(path.join(p, '.mcp.json'), 1024 * 1024);
      if (isObj(d) && isObj(d.mcpServers)) for (const [n, c] of Object.entries(d.mcpServers)) out.push(view(n, 'project', c, p));
    }
    if (!this.deps.hasSecond()) return { servers: out };
    // Only the NAMES of the user-scope servers on each account are compared; nothing else is read out of those files.
    const main = Object.keys(this.userServers('1')).sort();
    const second = Object.keys(this.userServers('2')).sort();
    return {
      servers: out,
      accounts: {
        names: [...new Set([...main, ...second])].sort(),
        onlyMain: main.filter((n) => !second.includes(n)),
        onlyClaude2: second.filter((n) => !main.includes(n)),
      },
    };
  }

  previewMcp(body: unknown, sid: string): { command: string; effect: string; token: string; cwd: string } {
    const b = isObj(body) ? body : {};
    const op = str(b.op);
    const name = str(b.name);
    const scope = str(b.scope) as Scope;
    if (op === 'copy') return this.previewMcpCopy(b, sid);
    if (op !== 'add' && op !== 'remove') throw new HttpError(400, 'op must be add or remove');
    if (!MCP_NAME.test(name)) throw new HttpError(400, 'name: letters, digits, - and _ only (max 64)');
    if (!['user', 'local', 'project'].includes(scope)) throw new HttpError(400, 'scope must be user, local or project');
    let cwd = this.home;
    let project: string | undefined;
    if (scope !== 'user') {
      project = typeof b.project === 'string' ? path.resolve(b.project) : '';
      if (!project || !this.projectList().includes(project)) throw new HttpError(400, `${scope} scope needs "project": one of the project folders`);
      cwd = project;
    }
    const where = scope === 'user' ? 'for all your projects (user scope, ~/.claude.json)'
      : scope === 'local' ? `for ${project} only, private to you (local scope, ~/.claude.json)`
        : `in ${project}/.mcp.json, shared with everyone who uses that repo (project scope; ${profile().dataRoot} is not covered by snapshots)`;
    const existing = this.listMcp().servers.find((s) => s.name === name && s.scope === scope && (scope === 'user' || (s.project && path.resolve(s.project) === project)));
    let argv: string[];
    let shown: string[];
    const secrets: string[] = [];
    let effect: string;
    if (op === 'remove') {
      if (!existing) throw new HttpError(404, `No ${scope}-scope MCP server named ${name}${project ? ` for ${project}` : ''}.`);
      argv = ['mcp', 'remove', name, '--scope', scope];
      shown = argv;
      effect = `Removes MCP server "${name}" ${where}. New Claude Code sessions won't load it.`;
    } else {
      if (existing) throw new HttpError(409, `A ${scope}-scope MCP server named ${name} already exists. Remove it first.`);
      const type = str(b.type) || 'stdio';
      if (!['stdio', 'http', 'sse'].includes(type)) throw new HttpError(400, 'type must be stdio, http or sse');
      const env = isObj(b.env) ? b.env : b.env === undefined ? {} : null;
      const headers = isObj(b.headers) ? b.headers : b.headers === undefined ? {} : null;
      if (!env || !headers) throw new HttpError(400, 'env and headers must be objects');
      const pairs = (o: Obj, what: string, keyRe: RegExp) => {
        const list = Object.entries(o);
        if (list.length > 64) throw new HttpError(400, `Too many ${what}`);
        return list.map(([k, v]) => {
          if (!keyRe.test(k)) throw new HttpError(400, `Bad ${what} name: ${k.slice(0, 40)}`);
          if (typeof v !== 'string' || v.length > 8192 || /[\0\r\n]/.test(v)) throw new HttpError(400, `${what} ${k}: value must be one line of text`);
          return [k, v] as const;
        });
      };
      const envPairs = pairs(env, 'env', ENV_NAME);
      const headerPairs = pairs(headers, 'header', HEADER_NAME);
      argv = ['mcp', 'add', '--scope', scope, '--transport', type];
      shown = [...argv];
      if (type === 'stdio') {
        if (headerPairs.length) throw new HttpError(400, 'headers are for http/sse servers; use env for stdio');
        const command = str(b.command);
        if (!command || command.length > 1024 || /[\0\r\n]/.test(command) || command.startsWith('-')) throw new HttpError(400, 'command is required (the program to start)');
        const args = b.args === undefined ? [] : b.args;
        if (!Array.isArray(args) || args.length > 64 || !args.every((a) => typeof a === 'string' && a.length <= 2048 && !/[\0\r\n]/.test(a))) throw new HttpError(400, 'args must be a list of one-line strings');
        argv.push(name);
        shown.push(name);
        for (const [k, v] of envPairs) { argv.push('-e', `${k}=${v}`); shown.push('-e', `${k}=${MASK}`); secrets.push(v); }
        argv.push('--', command, ...(args as string[]));
        const masked = maskArgs(args as string[]);
        shown.push('--', command, ...masked);
        // `claude mcp add` echoes the command it saved: hide the same arguments in its output.
        (args as string[]).forEach((a, i) => { if (masked[i] !== a) secrets.push(a); });
        effect = `Adds MCP server "${name}" ${where}: new Claude Code sessions start \`${path.basename(command)}\` and use its tools.`;
      } else {
        if (envPairs.length) throw new HttpError(400, 'env is for stdio servers; use headers for http/sse');
        const url = str(b.url);
        let u: URL;
        try { u = new URL(url); } catch { throw new HttpError(400, 'url must be an http(s) URL'); }
        if (!/^https?:$/.test(u.protocol) || url.length > 2048 || /[\0\r\n\s]/.test(url)) throw new HttpError(400, 'url must be an http(s) URL');
        argv.push(name, url);
        shown.push(name, safeUrl(url));
        secrets.push(...urlSecrets(u));
        for (const [k, v] of headerPairs) { argv.push('-H', `${k}: ${v}`); shown.push('-H', `${k}: ${MASK}`); secrets.push(v); }
        effect = `Adds MCP server "${name}" (${type}, ${u.host}) ${where}. New Claude Code sessions connect to it.`;
      }
      if (secrets.length) effect += scope === 'project'
        ? ' Values you gave are written in plain text to .mcp.json (shared, may be committed): prefer ${VAR} references there.'
        : ' Values you gave are stored in plain text in ~/.claude.json (owner-only file).';
    }
    // User and local servers live in each account's own .claude.json: with two accounts, both are changed.
    const both = scope !== 'project' && this.deps.hasSecond();
    if (both) effect += ' Applies to both Claude accounts (' + accountById('1').name + ' and ' + accountById('2').name + '), so they stay the same.';
    const display = `claude ${shown.map(shellQuote).join(' ')}`;
    const token = create<CommandPayload>({ kind: 'claude-mcp', sid, argv, cwd, display, secrets, ...(both ? { both } : {}) });
    return { command: display, effect, token, cwd };
  }

  /**
   * Copy a user-scope tool server from one Claude account to the other: `claude mcp add-json <name> '<its settings>'
   * --scope user`, run on the target account. The settings can hold keys (env, headers, arguments, the address), so the
   * command shown and its output hide them exactly as an add does.
   */
  private previewMcpCopy(b: Obj, sid: string): { command: string; effect: string; token: string; cwd: string } {
    const name = str(b.name);
    const to = str(b.to);
    if (!MCP_NAME.test(name)) throw new HttpError(400, 'name: letters, digits, - and _ only (max 64)');
    if (to !== '1' && to !== '2') throw new HttpError(400, 'to must be 1 (Main) or 2 (claude2)');
    if (!this.deps.hasSecond()) throw new HttpError(400, 'There is no second Claude account to copy to.');
    const from: AccountId = to === '2' ? '1' : '2';
    const nameOf = (id: AccountId) => accountById(id).name;
    const cfg = this.userServers(from)[name];
    if (!isObj(cfg)) throw new HttpError(404, `No user-scope MCP server named ${name} on ${nameOf(from)}.`);
    if (name in this.userServers(to)) throw new HttpError(409, `${nameOf(to)} already has a tool server named ${name}.`);
    const json = JSON.stringify(cfg);
    if (json.length > 32 * 1024) throw new HttpError(400, 'That server\'s settings are too large to copy here.');
    const secrets: string[] = [];
    const shownCfg = maskConfig(cfg, secrets);
    const argv = ['mcp', 'add-json', name, json, '--scope', 'user'];
    const display = `claude ${['mcp', 'add-json', name, JSON.stringify(shownCfg), '--scope', 'user'].map(shellQuote).join(' ')}`;
    let effect = `Copies tool server "${name}" from ${nameOf(from)} to ${nameOf(to)} (user scope, all projects), so both accounts have it. ${nameOf(from)} is not changed.`;
    if (secrets.length) effect += ` Its keys and values are copied as they are, stored in plain text in ${nameOf(to)}'s .claude.json (owner-only file).`;
    const token = create<CommandPayload>({ kind: 'claude-mcp', sid, argv, cwd: this.home, display, secrets, account: to });
    return { command: display, effect, token, cwd: this.home };
  }

  /** Run a previewed plugin or MCP command, exactly as previewed. */
  async applyCommand(kind: CommandPayload['kind'], token: unknown, sid: string): Promise<{ ok: boolean; output: string; command: string; confirm?: CommandConfirm }> {
    const p = take<CommandPayload>(token);
    if (!p) throw new HttpError(410, 'This preview expired or was already used. Preview again.');
    if (p.kind !== kind) throw new HttpError(400, 'That preview is for a different kind of change.');
    if (p.sid !== sid) throw new HttpError(403, 'That preview belongs to another login.');
    return this.serial(async () => {
      if (p.kind === 'claude-mcp' && (p.both || p.account)) return this.applyMcpAccounts(p);
      const r = await this.deps.run(p.argv, { cwd: p.cwd, timeoutMs: CHANGE_TIMEOUT_MS, account: '1' });
      this.catalogCache = null;
      // `plugin install --json` answers with one JSON line: its message is what the owner reads, and a plugin that installs
      // by running a command comes back refused with that command, to be shown to him and run only if he says so.
      const result = p.argv[1] === 'install' && p.argv.includes('--json') ? lastJsonLine(r.stdout) : null;
      const text = result ? [typeof result.message === 'string' ? result.message : r.stdout.trim(), r.stderr.trim()].filter(Boolean).join('\n') : [r.stdout.trim(), r.stderr.trim()].filter(Boolean).join('\n');
      let output = maskSecrets(stripAnsi(text), p.secrets);
      if (r.timedOut) output += `${output ? '\n' : ''}(stopped after ${CHANGE_TIMEOUT_MS / 1000} s)`;
      const confirm = result && r.code !== 0 ? this.commandConfirm(p, result) : undefined;
      return { ok: r.code === 0, output: clip(output) || (r.code === 0 ? 'Done.' : `Failed (exit ${r.code ?? 'unknown'}).`), command: p.display, ...(confirm ? { confirm } : {}) };
    });
  }

  /**
   * An MCP change that touches the Claude accounts' own lists: run on Main then claude2 (`both`), or on one account only
   * (`account`, a copy). On claude2, "nothing to remove" and "already there" count as done: the account is already so.
   */
  private async applyMcpAccounts(p: CommandPayload): Promise<{ ok: boolean; output: string; command: string }> {
    const ids: AccountId[] = p.both ? ['1', '2'] : [p.account ?? '1'];
    const op = p.argv[1];
    const lines: string[] = [];
    let ok = true;
    for (const id of ids) {
      const r = await this.deps.run(p.argv, { cwd: p.cwd, timeoutMs: CHANGE_TIMEOUT_MS, account: id });
      const text = maskSecrets(stripAnsi([r.stdout.trim(), r.stderr.trim()].filter(Boolean).join('\n')), p.secrets);
      const name = accountById(id).name;
      const good = r.code === 0;
      const already = !good && !r.timedOut && id === '2' && p.both === true
        && (op === 'remove' ? ALREADY_GONE.test(text) : ALREADY_THERE.test(text));
      if (!good && !already) ok = false;
      let out = already ? `already so on ${name}` : text || (good ? 'Done.' : `Failed (exit ${r.code ?? 'unknown'}).`);
      if (r.timedOut) out += `${out ? '\n' : ''}(stopped after ${CHANGE_TIMEOUT_MS / 1000} s)`;
      lines.push(`${name}: ${out}`);
      // Main refused it: claude2 is left as it is, so the two accounts don't end up different.
      if (p.both && id === '1' && !good) { lines.push(`${accountById('2').name}: not changed, because ${accountById('1').name}'s change failed`); break; }
    }
    return { ok, output: clip(lines.join('\n')), command: p.display };
  }

  /**
   * A plugin whose marketplace installs it by running a command: Claude Code refused (no one has accepted that command)
   * and reported it with its sha256. Offer exactly that command for the owner to accept: a fresh single-use token for the
   * same install with --accept-command <sha256>, which runs that command and nothing else (if the marketplace changed
   * it meanwhile, Claude Code refuses and reports the new one, which is offered again).
   */
  private commandConfirm(p: CommandPayload, result: Record<string, unknown>): CommandConfirm | undefined {
    const shown = isObj(result.shownCommand) ? result.shownCommand : null;
    const sha = shown ? str(shown.sha256) : '';
    if (!shown || !/^[0-9a-f]{64}$/.test(sha) || !CONFIRM_CODES.has(str(result.failureCode))) return undefined;
    const base = p.argv.filter((a, i) => a !== '--accept-command' && p.argv[i - 1] !== '--accept-command');
    const argv = [...base, '--accept-command', sha];
    const display = `claude ${argv.map(shellQuote).join(' ')}`;
    const token = create<CommandPayload>({ kind: p.kind, sid: p.sid, argv, cwd: p.cwd, display, secrets: p.secrets });
    const { sha256: _sha, ...declared } = shown;
    const command = typeof declared.command === 'string'
      ? [declared.command, ...(Array.isArray(declared.args) ? declared.args.map(String) : [])].map(shellQuote).join(' ')
      : JSON.stringify(declared, null, 2);
    const id = p.argv[2] ?? '';
    const [name, marketplace] = id.split('@');
    const extra = typeof declared.command === 'string' && Object.keys(declared).some((k) => !['command', 'args'].includes(k))
      ? ` Claude Code also reports: ${JSON.stringify(Object.fromEntries(Object.entries(declared).filter(([k]) => !['command', 'args'].includes(k))))}.`
      : '';
    return {
      token, command, sha256: sha, display,
      effect: `${name} installs by running this command on ${boxName()}, as you (${os.userInfo().username}), as declared by the ${marketplace} marketplace. `
        + `Claude Code runs it only once someone accepts it: run it only if you trust where it comes from. If the marketplace changes it before you click, Claude Code refuses and shows the new one.${extra}`,
    };
  }

  /* ---------------- skills and agents ---------------- */

  async listSkills(): Promise<{ skills: SkillInfo[]; complete: boolean }> {
    const out: SkillInfo[] = [];
    const userDir = path.join(this.claudeDir, 'skills');
    // Claude Code names a skill after its folder (hookify's writing-rules/ is "hookify:writing-rules" even though its
    // front matter says writing-hookify-rules); the front-matter name is kept as `title` when it differs.
    const entry = (s: { dirName: string; file: string }, source: SkillInfo['source'], origin: string, prefix = ''): SkillInfo => {
      const d = describeMd(s.file);
      return {
        name: prefix + s.dirName, ...(d.name && d.name !== s.dirName ? { title: d.name } : {}), source, origin, description: d.description,
        path: s.file, ...this.access('skill', s.file),
      };
    };
    for (const s of skillDirs(userDir)) if (s.dirName !== 'synced') out.push(entry(s, 'user', '~/.claude/skills'));
    const userNames = new Set(out.map((s) => s.name));
    const synced = path.join(userDir, 'synced');
    const seenSynced = new Set<string>();
    for (const acct of listDir(synced)) {
      if (!isDirLike(synced, acct)) continue;
      for (const s of skillDirs(path.join(synced, acct.name))) {
        const e = entry(s, 'claude.ai', 'claude.ai (synced)', 'anthropic-skills:');
        if (!seenSynced.has(e.name)) { seenSynced.add(e.name); out.push(e); }
      }
    }
    for (const p of this.projectList()) for (const s of skillDirs(path.join(p, '.claude', 'skills'))) out.push(entry(s, 'project', p));
    const { rows } = await this.installed();
    for (const row of rows) {
      const pname = row.id.split('@')[0];
      if (!path.isAbsolute(row.installPath)) continue;
      for (const s of skillDirs(path.join(row.installPath, 'skills'))) out.push({ ...entry(s, 'plugin', row.id, `${pname}:`), enabled: row.enabled });
    }
    // A feature's plugin folder (the skills pack): Claude Code's inventory is taken without it. Shown, never edited here.
    for (const x of extraPlugins()) {
      for (const s of skillDirs(path.join(x.dir, 'skills'))) {
        const d = describeMd(s.file);
        out.push({ name: `${x.name}:${s.dirName}`, source: 'plugin', origin: x.label, description: d.description, path: s.file, editable: false, viewable: false });
      }
    }
    const inv = await this.deps.inventory(this.home).catch(() => null);
    if (inv) {
      const desc = await this.deps.bundledDescriptions(this.home).catch(() => new Map<string, string>());
      const listed = new Set(out.map((s) => s.name));
      for (const n of inv.skills ?? []) {
        if (listed.has(n) || userNames.has(n)) continue;
        listed.add(n);
        if (n.startsWith('anthropic-skills:')) out.push({ name: n, source: 'claude.ai', origin: 'claude.ai', description: desc.get(n) ?? '', editable: false, viewable: false });
        else if (n.includes(':')) out.push({ name: n, source: 'plugin', origin: n.split(':')[0], description: desc.get(n) ?? '', editable: false, viewable: false });
        else out.push({ name: n, source: 'bundled', origin: 'Claude Code', description: desc.get(n) ?? '', editable: false, viewable: false });
      }
    }
    return { skills: out, complete: inv !== null };
  }

  async listAgents(): Promise<{ agents: AgentInfo[]; complete: boolean }> {
    const out: AgentInfo[] = [];
    const entry = (file: string, source: AgentInfo['source'], origin: string, prefix = ''): AgentInfo => {
      const d = describeMd(file);
      return { name: prefix + (d.name || path.basename(file, '.md')), source, origin, description: d.description, path: file, ...this.access('agent', file), ...(d.model ? { model: d.model } : {}) };
    };
    for (const f of mdFiles(path.join(this.claudeDir, 'agents'))) out.push(entry(f, 'user', '~/.claude/agents'));
    const userNames = new Set(out.map((a) => a.name));
    for (const p of this.projectList()) for (const f of mdFiles(path.join(p, '.claude', 'agents'))) out.push(entry(f, 'project', p));
    const { rows } = await this.installed();
    for (const row of rows) {
      if (!path.isAbsolute(row.installPath)) continue;
      for (const f of mdFiles(path.join(row.installPath, 'agents'))) out.push({ ...entry(f, 'plugin', row.id, `${row.id.split('@')[0]}:`), enabled: row.enabled });
    }
    const inv = await this.deps.inventory(this.home).catch(() => null);
    if (inv) {
      const listed = new Set(out.map((a) => a.name));
      for (const n of inv.agents ?? []) {
        if (n === 'claude' || listed.has(n) || userNames.has(n) || n.includes(':')) continue;
        listed.add(n);
        out.push({ name: n, source: 'built-in', origin: 'Claude Code', description: BUILTIN_AGENTS[n] ?? '', editable: false, viewable: false });
      }
    }
    return { agents: out, complete: inv !== null };
  }

  /* ---------------- skill and agent files ---------------- */

  /** Whether GET/PUT /file would accept this file (listing flags never promise more than the file routes allow). */
  private access(kind: 'skill' | 'agent', file: string): { viewable: boolean; editable: boolean } {
    try { return { viewable: true, editable: !this.resolveFile(kind, file).synced }; } catch { return { viewable: false, editable: false }; }
  }

  private fileRoots(kind: 'skill' | 'agent'): string[] {
    const sub = kind === 'skill' ? 'skills' : 'agents';
    return [path.join(this.claudeDir, sub), ...this.projectList().map((p) => path.join(p, '.claude', sub))];
  }

  /** A .md file under ~/.claude/{skills,agents} or a project's .claude/{skills,agents}, symlinks resolved and re-checked. */
  private resolveFile(kind: unknown, p: unknown): { real: string; requested: string; synced: boolean } {
    if (kind !== 'skill' && kind !== 'agent') throw new HttpError(400, 'kind must be skill or agent');
    if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0') || p.length > 4096) throw new HttpError(400, 'path must be an absolute path');
    const requested = path.resolve(p);
    if (!requested.endsWith('.md')) throw new HttpError(400, 'Only .md files can be opened here');
    const inside = (root: string, x: string) => x.startsWith(root + path.sep);
    const realOf = (x: string) => { try { return fs.realpathSync(x); } catch { return null; } };
    const roots = this.fileRoots(kind).map((root) => ({ root, real: realOf(root) })).filter((r): r is { root: string; real: string } => r.real !== null);
    if (!roots.some((r) => inside(r.root, requested) || inside(r.real, requested))) {
      throw new HttpError(403, `Only files under ~/.claude/${kind}s or a project's .claude/${kind}s can be opened here`);
    }
    const real = realOf(requested);
    if (!real) throw new HttpError(404, 'Not found');
    // Symlinks are followed, and where they land must still be one of the allowed folders.
    if (!roots.some((r) => inside(r.real, real)) || !real.endsWith('.md')) throw new HttpError(403, 'That file is outside the skills/agents folders');
    if (!fs.statSync(real).isFile()) throw new HttpError(400, 'Not a file');
    const syncedRoot = kind === 'skill' ? realOf(path.join(this.claudeDir, 'skills', 'synced')) : null;
    return { real, requested, synced: !!syncedRoot && inside(syncedRoot, real) };
  }

  readFile(kind: unknown, p: unknown): { path: string; content: string; hash: string; editable: boolean } {
    const { real, requested, synced } = this.resolveFile(kind, p);
    const buf = fs.readFileSync(real);
    if (buf.length > MAX_FILE_BYTES) throw new HttpError(413, 'File is larger than 1 MB');
    if (buf.subarray(0, 8000).includes(0)) throw new HttpError(415, 'Binary file');
    return { path: requested, content: buf.toString('utf8'), hash: sha256(buf), editable: !synced };
  }

  writeFile(body: unknown): { ok: true; hash: string; backup: string } {
    const b = isObj(body) ? body : {};
    if (typeof b.content !== 'string' || Buffer.byteLength(b.content) > MAX_FILE_BYTES) throw new HttpError(400, 'content must be text up to 1 MB');
    if (typeof b.baseHash !== 'string' || !/^[0-9a-f]{64}$/.test(b.baseHash)) throw new HttpError(400, 'baseHash (sha256 of the file as opened) is required');
    const { real, synced } = this.resolveFile(b.kind, b.path);
    if (synced) throw new HttpError(403, 'claude.ai skills are synced from claude.ai and are read-only here');
    const st = fs.statSync(real);
    const current = fs.readFileSync(real);
    if (sha256(current) !== b.baseHash) throw new HttpError(409, 'The file changed since you opened it. Reload it and make your change again.');
    const mode = st.mode & 0o777;
    const backup = `${real}.bak`;
    writeAtomic(backup, current, mode); // rename replaces a planted symlink instead of writing through it
    const next = Buffer.from(b.content, 'utf8');
    writeAtomic(real, next, mode);
    return { ok: true, hash: sha256(next), backup };
  }

  /* ---------------- user settings ---------------- */

  private readSettings(): Obj {
    const file = this.settingsFile();
    let raw: string;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new HttpError(500, "Can't read ~/.claude/settings.json");
    }
    if (!raw.trim()) return {};
    let d: unknown;
    try { d = JSON.parse(raw); } catch { throw new HttpError(409, '~/.claude/settings.json is not valid JSON; fix it in a terminal first'); }
    if (!isObj(d)) throw new HttpError(409, '~/.claude/settings.json is not a JSON object');
    return d;
  }

  settings(): SettingsView {
    const s = this.readSettings();
    const perms = isObj(s.permissions) ? s.permissions : {};
    const rules = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => maskSecrets(x)) : []);
    const hooks = isObj(s.hooks) ? Object.entries(s.hooks).map(([event, groups]) => {
      const list = (Array.isArray(groups) ? groups : []).filter(isObj).flatMap((g) => (Array.isArray(g.hooks) ? g.hooks : []));
      return { event, count: list.length, codeworks: list.filter((h) => isOurHook(h)).length };
    }) : [];
    const sl = isObj(s.statusLine) ? s.statusLine : null;
    return {
      file: this.settingsFile(),
      model: typeof s.model === 'string' ? s.model : null,
      effortLevel: typeof s.effortLevel === 'string' ? s.effortLevel : null,
      permissions: { ...(typeof perms.defaultMode === 'string' ? { defaultMode: perms.defaultMode } : {}), allow: rules(perms.allow), deny: rules(perms.deny), ask: rules(perms.ask) },
      hooks,
      envNames: isObj(s.env) ? Object.keys(s.env).sort() : [],
      ...(sl ? { statusLine: maskSecrets(str(sl.command) || str(sl.type)) } : {}),
    };
  }

  previewSettings(body: unknown, sid: string): { diff: string; effect: string; token: string } {
    const b = isObj(body) ? body : {};
    const set: Record<string, string | null> = {};
    if ('model' in b) {
      if (b.model === null || b.model === '') set.model = null;
      else if (typeof b.model === 'string' && (MODEL_ALIASES.includes(b.model) || FULL_MODEL.test(b.model))) set.model = b.model;
      else throw new HttpError(400, `model must be one of ${MODEL_ALIASES.join(', ')} or a full model id like claude-opus-5-5 (null to remove it)`);
    }
    if ('effortLevel' in b) {
      if (b.effortLevel === null || b.effortLevel === '') set.effortLevel = null;
      else if (typeof b.effortLevel === 'string' && EFFORT_LEVELS.includes(b.effortLevel)) set.effortLevel = b.effortLevel;
      else throw new HttpError(400, `effortLevel must be one of ${EFFORT_LEVELS.join(', ')} (null to remove it)`);
    }
    if (!Object.keys(set).length) throw new HttpError(400, 'Nothing to change: send model and/or effortLevel');
    const current = this.readSettings();
    const before: Record<string, unknown> = {};
    const lines: string[] = [];
    for (const [k, v] of Object.entries(set)) {
      const was = current[k] ?? null;
      before[k] = was;
      if (JSON.stringify(was) === JSON.stringify(v)) continue;
      if (was !== null) lines.push(`-  "${k}": ${JSON.stringify(was)}`);
      if (v !== null) lines.push(`+  "${k}": ${JSON.stringify(v)}`);
    }
    if (!lines.length) throw new HttpError(400, 'Those are already the current values');
    const diff = ['--- ~/.claude/settings.json', '+++ ~/.claude/settings.json (after)', ...lines].join('\n');
    const token = create<SettingsPayload>({ kind: 'claude-settings', sid, set, before });
    const effect = 'Changes the defaults in your user settings: Claude Code sessions started from now on outside CodeWorks (terminal, SSH) use them. '
      + "Running sessions keep theirs, and sessions started from CodeWorks use the model and effort picked in CodeWorks' Start dialog. "
      + 'A timestamped backup of settings.json is kept next to it.';
    return { diff, effect, token };
  }

  async applySettings(token: unknown, sid: string): Promise<{ ok: true; backup: string | null }> {
    const p = take<SettingsPayload>(token);
    if (!p) throw new HttpError(410, 'This preview expired or was already used. Preview again.');
    if (p.kind !== 'claude-settings') throw new HttpError(400, 'That preview is for a different kind of change.');
    if (p.sid !== sid) throw new HttpError(403, 'That preview belongs to another login.');
    return this.serial(async () => {
      const file = this.settingsFile();
      const current = this.readSettings(); // re-read: keep everything else exactly as it is now
      for (const k of Object.keys(p.set)) {
        if (JSON.stringify(current[k] ?? null) !== JSON.stringify(p.before[k] ?? null)) {
          throw new HttpError(409, `settings.json changed since the preview (${k} is now ${JSON.stringify(current[k] ?? null)}). Nothing was written; preview again.`);
        }
      }
      const next: Obj = { ...current };
      for (const [k, v] of Object.entries(p.set)) { if (v === null) delete next[k]; else next[k] = v; }
      let real = file;
      let mode = 0o600;
      let backup: string | null = null;
      if (fs.existsSync(file)) {
        real = fs.realpathSync(file);
        mode = (fs.statSync(real).mode & 0o777) || 0o600;
        const base = `${real}.bak-${stamp(this.deps.now())}`;
        backup = base;
        for (let n = 2; fs.existsSync(backup); n++) backup = `${base}-${n}`;
        fs.copyFileSync(real, backup, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(backup, 0o600);
      } else fs.mkdirSync(path.dirname(file), { recursive: true });
      writeAtomic(real, JSON.stringify(next, null, 2) + '\n', mode);
      return { ok: true as const, backup };
    });
  }
}
