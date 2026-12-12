import type { LaunchPiece } from './types.js';

/**
 * The fixed rules a feature is held to, in one place so the loader (lane
 * 1A), the launch merge (lane 1C) and the tests read the same lists. Pure: no imports but types.
 */

/**
 * Ids a feature may not take: the first path part of every core route under /api/ (a feature's routes live under
 * /api/<id>/, so its id must not be one of them), and words kept for CodeWorks itself. features.rules.test.ts fails when a
 * core route adds a first path part that is not here.
 */
export const RESERVED_IDS: ReadonlySet<string> = new Set([
  // kept for CodeWorks itself
  'features', 'home-features', 'mod', 'api', 'ws', 'static', 'assets',
  // the first path parts of the core routes under /api/ (app.ts and server/src/routes/), A to Z
  'accounts', 'agents', 'android', 'artifacts', 'boards', 'box', 'boxes', 'browser', 'catchup', 'claude-login',
  'clipboard', 'code', 'commands', 'compare', 'console', 'control', 'deliver', 'diagrams', 'dictate', 'edition', 'editor',
  'errors', 'events', 'files', 'folders', 'git', 'handoffs', 'health', 'hearing', 'hidden', 'history', 'hooks', 'ideas',
  'interviews', 'layout-templates', 'layouts', 'limits', 'local', 'login', 'logout', 'me', 'mods', 'names', 'notes',
  'our-servers', 'password', 'phone', 'pictures', 'plan', 'preview', 'preview-open', 'preview-pass', 'projects', 'restore',
  'sessions', 'sessions-in-folder', 'settings', 'setup', 'speak', 'stuck', 'style', 'subagents', 'system', 'temp-space',
  'tmux', 'todo', 'tokens', 'usage', 'vanished-sessions', 'waiting', 'waiting-on-you',
]);

/**
 * Why a route a feature registers is not allowed, or null. A feature's routes are `/api/<id>` or under `/api/<id>/`
 * (behind the login), and `/api/mod/<id>/<verb>` for the bridge mod: POST only, fixed, with no `:param` or `*`, since app.ts
 * lets a bridge call skip the login only when the matched route equals the path.
 */
export function routeProblem(id: string, url: string, method?: string): string | null {
  const own = `/api/${id}`;
  if (url === own || url.startsWith(`${own}/`)) return null;
  const mod = `/api/mod/${id}/`;
  if (url.startsWith(mod)) {
    const rest = url.slice(mod.length);
    if (!rest) return `${url}: a bridge route needs a verb after ${mod}`;
    if (/[:*]/.test(rest)) return `${url}: a bridge route is a fixed address (no :params, no *): put ids in the body`;
    if (method !== undefined && method.toUpperCase() !== 'POST') return `${url}: a bridge route is POST only (it was ${method.toUpperCase()})`;
    return null;
  }
  return `${url}: a feature's routes are ${own}, ${own}/... or ${mod}<verb>`;
}

/* ------------------------------------------------- Launch parts -------------------------------------------------- */

/** The most one feature's New session value (POST /api/sessions body.parts[id]) may take, as JSON, and all of them together. */
export const LAUNCH_OPTIONS_MAX = 16 * 1024;
export const LAUNCH_OPTIONS_TOTAL_MAX = 64 * 1024;
/** The most feature ids one start's `parts` may name (more are dropped, A to Z). */
export const LAUNCH_PARTS_MAX = 64;

/**
 * `claude` flags a launch part may never give, long and short forms (both `--x y` and `--x=y` are refused): CodeWorks
 * sets them itself, or they would change the model, the permissions, the session or what Claude may run unasked.
 */
export const REFUSED_FLAGS: ReadonlySet<string> = new Set([
  '--settings', '--setting-sources', '--plugin-dir', '--add-dir',
  '--append-system-prompt', '--append-system-prompt-file', '--system-prompt', '--system-prompt-file',
  '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--permission-mode', '--permission-prompt-tool',
  '--allowedTools', '--allowed-tools',
  '--model', '--fallback-model', '--effort', '--agent', '--agents',
  '--resume', '-r', '--continue', '-c', '--session-id', '--fork-session', '--name', '--remote-control',
  '--mcp-config', '--strict-mcp-config', '--print', '-p', '--',
  // Policy settings (would skip REFUSED_SETTINGS, hooks included), plugins fetched or loaded another way, channels that
  // push text into a session, and tool lists, run modes and endpoints CodeWorks doesn't give a feature (2026-11-09 review).
  '--managed-settings', '--plugin-url', '--plugin-dir-no-mcp', '--channels', '--dangerously-load-development-channels',
  '--tools', '--disallowedTools', '--disallowed-tools', '--exec', '--sdk-url', '--betas',
]);
/** Any flag whose name starts like this is refused too, whatever Claude Code adds later under it. */
export const REFUSED_FLAG_PREFIXES: readonly string[] = ['--dangerously-'];

/**
 * Settings keys (dotted paths) a launch part's `settings` may never hold: they run commands, turn hooks or guards off,
 * change how Claude signs in, or widen what it may do without asking. Environment goes through `env` only; folders
 * through `dirs` only.
 */
export const REFUSED_SETTINGS: readonly string[] = [
  'hooks', 'disableAllHooks', 'allowManagedHooksOnly', 'statusLine', 'env', 'model',
  'apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'otelHeadersHelper', 'forceLoginMethod', 'forceLoginOrgUUID',
  'enableAllProjectMcpServers', 'enabledMcpjsonServers',
  'skipDangerousModePermissionPrompt', 'enabledPlugins', 'extraKnownMarketplaces', 'fileSuggestion', 'agent', 'cleanupPeriodDays',
  'permissions.defaultMode', 'permissions.allow', 'permissions.additionalDirectories', 'permissions.disableBypassPermissionsMode',
];

/**
 * Environment names a launch part may never set: CodeWorks', the account's and Claude Code's own (CLAUDE_CODE_*), the
 * program search path, loaders (LD_*), shells' start-up files, and what reroutes or unseals network traffic (proxies,
 * certificate checks) or git's SSH command.
 */
export function envNameProblem(name: string): string | null {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) return `${name}: an environment name is capital letters, digits and _`;
  if (/^(CODEWORKS_|ANTHROPIC_|TMUX|CLAUDE_CODE_|LD_|OTEL_)/.test(name)) return `${name}: CodeWorks sets it`;
  if (['CLAUDE_CONFIG_DIR', 'PATH', 'HOME', 'NODE_OPTIONS', 'NODE_PATH', 'COLORTERM',
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_EXTRA_CA_CERTS',
    'BASH_ENV', 'ENV', 'GIT_SSH_COMMAND'].includes(name)) return `${name}: CodeWorks sets it`;
  return null;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Why a launch piece breaks the rules (empty: none). A piece with any problem is skipped whole (a cw_launch_skip event). */
export function launchPieceProblems(p: LaunchPiece): string[] {
  const out: string[] = [];
  for (const a of p.args ?? []) {
    if (typeof a !== 'string') { out.push('args: every argument is a string'); continue; }
    const flag = a.startsWith('-') ? a.split('=')[0] : null;
    if (flag !== null && (REFUSED_FLAGS.has(flag) || REFUSED_FLAG_PREFIXES.some((x) => flag.startsWith(x)))) out.push(`args: ${flag} is CodeWorks' own`);
  }
  for (const name of Object.keys(p.env ?? {})) {
    const why = envNameProblem(name);
    if (why) out.push(`env: ${why}`);
  }
  if (p.settings !== undefined) {
    if (!isPlainObject(p.settings)) out.push('settings: an object');
    else {
      for (const key of REFUSED_SETTINGS) {
        let at: unknown = p.settings;
        for (const part of key.split('.')) at = isPlainObject(at) ? at[part] : undefined;
        if (at !== undefined) out.push(`settings: ${key} may not be set by a feature`);
      }
    }
  }
  for (const d of p.dirs ?? []) {
    if (typeof d?.path !== 'string' || !d.path.startsWith('/')) out.push('dirs: each path is absolute');
    if (d?.access !== 'read' && d?.access !== 'write') out.push("dirs: access is 'read' or 'write'");
  }
  for (const d of p.pluginDirs ?? []) if (typeof d !== 'string' || !d.startsWith('/')) out.push('pluginDirs: each folder is absolute');
  return out;
}
