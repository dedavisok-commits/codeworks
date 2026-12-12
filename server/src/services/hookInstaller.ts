import { DATA_DIR } from '../config.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Merges CodeWorks' observe-only hooks into Claude Code's user settings (spec 5.2, decisions #5, #6, #12).
 * Our entries are identified by the ingest URL (or the "# codeworks" marker on the command hook), so install is
 * idempotent and uninstall removes only what we added. Everything else in the file is left as the user had it.
 */

export const TOKEN_ENV = 'CODEWORKS_HOOK_TOKEN';
/**
 * The path of the pane's own key file (services/sessionKeys.ts), set by CodeWorks on each pane it starts. The hooks send
 * that file when it is set, else the shared key file (Claude started outside CodeWorks).
 */
export const KEY_FILE_ENV = 'CODEWORKS_KEY_FILE';
export const DEFAULT_PORT = 7600;
const MARKER = '# codeworks';

/** Events delivered with type "http". */
export const HTTP_EVENTS = [
  'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Notification', 'Stop',
  'StopFailure', 'SubagentStart', 'SubagentStop', 'TaskCreated', 'TaskCompleted', 'PreCompact', 'PostCompact',
  'CwdChanged', 'PermissionRequest',
] as const;
/** SessionStart does not fire HTTP hooks, so it forwards its stdin payload with curl. */
export const COMMAND_EVENTS = ['SessionStart'] as const;
export const ALL_EVENTS: readonly string[] = [...COMMAND_EVENTS, ...HTTP_EVENTS];

/**
 * Events newer than the first set ("Hear more, read the screen less"). Each is installed only when the Claude Code
 * on this box is at least as new as `since` (read from the changelog, https://github.com/anthropics/claude-code, 2026-11-01),
 * so an older Claude Code never meets a hook name it doesn't know (it would print a settings warning at the start of every
 * session). They are never part of "missing": an install without them is still complete (computeStatus, optional).
 *   - Elicitation (2.1.76): an MCP server asks a question; its name, message and sign-in link.
 *   - PermissionDenied (2.1.89): auto mode refused a tool call, and why.
 *   - InstructionsLoaded (2.1.69): a CLAUDE.md or rules file went into the context.
 *   - ConfigChange (2.1.49): a settings file or skill changed under a running session.
 *   - FileChanged (2.1.83): a watched file changed. Its matcher is not a filter but the list of literal file names Claude Code
 *     watches in the session's folder (an entry with none watches nothing, tested on 2.1.316), so it names the two files
 *     whose change a running session would not pick up: the rules file and the MCP list.
 * Every entry stays observe-only: it prints nothing and exits 0, which these events read as "leave it as it is".
 */
export interface OptionalEvent { event: string; since: readonly [number, number, number]; matcher?: string }
export const OPTIONAL_EVENTS: readonly OptionalEvent[] = [
  { event: 'ConfigChange', since: [2, 1, 49] },
  { event: 'InstructionsLoaded', since: [2, 1, 69] },
  { event: 'Elicitation', since: [2, 1, 76] },
  { event: 'FileChanged', since: [2, 1, 83], matcher: 'CLAUDE.md|.mcp.json' },
  { event: 'PermissionDenied', since: [2, 1, 89] },
];
/**
 * Events CodeWorks must never listen to. A WorktreeCreate hook REPLACES git's own step and must print the new folder's path:
 * a silent observer makes every `--worktree` start, every helper with `isolation: worktree` and every own-copy session fail.
 * WorktreeRemove only follows worktrees a WorktreeCreate hook made. applyInstall refuses them.
 */
export const FORBIDDEN_EVENTS: ReadonlySet<string> = new Set(['WorktreeCreate', 'WorktreeRemove']);

/** The numbers in a `claude --version` answer ("2.1.316 (Claude Code)"), or null when there are none. */
export function parseClaudeVersion(text: string | null | undefined): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function atLeast(got: readonly number[], need: readonly number[]): boolean {
  for (let i = 0; i < 3; i++) if (got[i] !== need[i]) return got[i] > need[i];
  return true;
}
/** The optional events this Claude Code knows, by its `--version` answer. An unknown version knows none (nothing is guessed). */
export function optionalFor(version: string | null | undefined, list: readonly OptionalEvent[] = OPTIONAL_EVENTS): OptionalEvent[] {
  const v = parseClaudeVersion(version);
  return v ? list.filter((o) => atLeast(v, o.since)) : [];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type JsonObject = Record<string, Json>;

/** The optional events (OPTIONAL_EVENTS) in the settings: there, installable but absent, and not for this Claude Code. */
export interface OptionalStatus {
  /** `claude --version` as known, or null. */
  claudeVersion: string | null;
  installed: string[];
  /** This Claude Code knows them and none is installed: Reinstall (or the next start) adds them. */
  missing: string[];
  /** This Claude Code is older than the event (or its version is unknown), so none is installed on purpose. */
  unavailable: string[];
  /** In the file, but newer than this Claude Code (it was downgraded): the next update takes them out. */
  tooNew: string[];
}

export interface HookStatus {
  installed: boolean;
  events: string[];
  missing: string[];
  settingsPath: string;
  backupPath: string;
  tokenEnvSet: boolean;
  /** Every CodeWorks hook entry is in today's form (sends the pane's own key when it has one); false when one is older. */
  current: boolean;
  /** Events beyond the first set. Never part of `missing`: an install without them is still whole. */
  optional: OptionalStatus;
}

export interface InstallOptions { /** `claude --version` of this box: decides which OPTIONAL_EVENTS are installed (none while unknown; ones already there stay). */ claudeVersion?: string | null; /** Optional events not to add even though this Claude Code knows them: the ones the person took out of the file by hand (upgradeIfOld). */ optionalSkip?: readonly string[]; /** Tests only: the optional events to install instead of OPTIONAL_EVENTS. */ optional?: readonly OptionalEvent[]; port?: number; skipHeaderFile?: boolean ; /** 'command' (default): curl discards every reply, so nothing on the port can steer Claude. 'http': the original spec. */ mode?: 'command' | 'http' }

export function defaultSettingsPath(): string {
  return path.join(os.homedir(), '.claude', 'settings.json');
}
export function backupPathFor(settingsPath: string): string {
  return settingsPath + '.pre-codeworks';
}

function urlFor(port: number): string { return `http://127.0.0.1:${port}/api/hooks`; }

/** True when a hook entry was written by us. */
export function isOurHook(h: unknown): boolean {
  if (!h || typeof h !== 'object') return false;
  const o = h as JsonObject;
  if (typeof o.url === 'string' && /^https?:\/\/127\.0\.0\.1:\d+\/api\/hooks\/?$/.test(o.url)) return true;
  return typeof o.command === 'string' && o.command.includes(MARKER) && o.command.includes('/api/hooks');
}

export function httpHookEntry(port = DEFAULT_PORT): JsonObject {
  return {
    type: 'http',
    url: urlFor(port),
    headers: { Authorization: `Bearer $${TOKEN_ENV}` },
    allowedEnvVars: [TOKEN_ENV],
    timeout: 3,
  };
}

/**
 * The token is read by curl from a 0600 header file (`-H @file`) so it never appears in curl's argv,
 * which every local user can read through `ps`. A pane CodeWorks started names its own key file in CODEWORKS_KEY_FILE
 * anything else sends the shared one.
 */
export function headerFilePath(): string { return path.join(DATA_DIR, 'hook-auth-header'); }

export function commandHookEntry(port = DEFAULT_PORT, headerFile = headerFilePath()): JsonObject {
  return {
    type: 'command',
    command: `curl -s -m 1 -o /dev/null -X POST -H 'content-type: application/json' -H @"\${${KEY_FILE_ENV}:-${headerFile}}" --data-binary @- ${urlFor(port)} || true  ${MARKER}`,
    timeout: 3,
  };
}

export function isObj(v: unknown): v is JsonObject { return !!v && typeof v === 'object' && !Array.isArray(v); }

/** One of our entries in today's form: a command hook that sends the pane's own key file when it has one. */
export function isCurrentHook(h: unknown): boolean {
  return isOurHook(h) && typeof (h as JsonObject).command === 'string' && (h as JsonObject).command.includes(`\${${KEY_FILE_ENV}:-`);
}

/** Drop our entries from one event's matcher-group list; prune groups/lists that become empty because of that. */
function stripOurs(groups: Json): Json {
  if (!Array.isArray(groups)) return groups;
  const out: Json[] = [];
  for (const g of groups) {
    if (!isObj(g) || !Array.isArray(g.hooks)) { out.push(g); continue; }
    const kept = g.hooks.filter((h: unknown) => !isOurHook(h));
    if (kept.length === g.hooks.length) out.push(g);
    else if (kept.length > 0) out.push({ ...g, hooks: kept });
    // else: the group only held our entries, so it goes away
  }
  return out;
}

// ---- pure core -------------------------------------------------------------------------------------------------

/** Returns a new settings object with our hooks and token env merged in. Does not mutate the input. */
export function applyInstall(settings: JsonObject, token: string, opts: InstallOptions = {}): JsonObject {
  if (!token) throw new Error('Hook token is empty');
  const port = opts.port ?? DEFAULT_PORT;
  const next: JsonObject = structuredClone(settings);
  if (next.hooks !== undefined && !isObj(next.hooks)) throw new Error('settings.hooks is not an object');
  if (next.env !== undefined && !isObj(next.env)) throw new Error('settings.env is not an object');
  const hooks: JsonObject = next.hooks ?? {};
  const catalog = opts.optional ?? OPTIONAL_EVENTS;
  for (const o of catalog) if (FORBIDDEN_EVENTS.has(o.event)) throw new Error(`${o.event} can't be a CodeWorks hook: it replaces Claude Code's own worktree step, so a listener that creates nothing would make every worktree start fail`);
  for (const ev of ALL_EVENTS) {
    const existing = hooks[ev] === undefined ? [] : stripOurs(hooks[ev]);
    if (!Array.isArray(existing)) throw new Error(`settings.hooks.${ev} is not an array`);
    const useHttp = (opts.mode ?? 'command') === 'http' && !(COMMAND_EVENTS as readonly string[]).includes(ev);
    const entry = useHttp ? httpHookEntry(port) : commandHookEntry(port);
    hooks[ev] = [...existing, { hooks: [entry] }];
  }
  // The optional ones: with a known Claude Code, exactly the ones it knows (an older one's entries are taken out); with an
  // unknown version, what is there stays and nothing is added.
  const known = opts.claudeVersion === undefined || opts.claudeVersion === null || parseClaudeVersion(opts.claudeVersion) === null ? null : optionalFor(opts.claudeVersion, catalog);
  if (known) {
    const skip = new Set(opts.optionalSkip ?? []);
    for (const o of catalog) {
      // A hooks.<event> the person wrote that isn't a list is theirs to fix: that event is left alone (it must not stop the rest).
      if (hooks[o.event] !== undefined && !Array.isArray(hooks[o.event])) continue;
      const existing = hooks[o.event] === undefined ? [] : stripOurs(hooks[o.event]);
      if (!Array.isArray(existing)) continue;
      const add = known.some((k) => k.event === o.event) && !skip.has(o.event);
      // Always a reply-discarding command hook, whatever `mode` says for the first set: these must never be able to answer Claude.
      const group = { ...(o.matcher ? { matcher: o.matcher } : {}), hooks: [commandHookEntry(port)] };
      const list = add ? [...existing, group] : existing;
      if (list.length) hooks[o.event] = list; else delete hooks[o.event];
    }
  }
  next.hooks = hooks;
  next.env = { ...(next.env ?? {}), [TOKEN_ENV]: token };
  return next;
}

/** Returns a new settings object with everything we added removed. Does not mutate the input. */
export function applyUninstall(settings: JsonObject): JsonObject {
  const next: JsonObject = structuredClone(settings);
  if (isObj(next.hooks)) {
    for (const ev of Object.keys(next.hooks)) {
      const stripped = stripOurs(next.hooks[ev]);
      if (Array.isArray(stripped) && stripped.length === 0 && Array.isArray(next.hooks[ev]) && next.hooks[ev].length > 0) delete next.hooks[ev];
      else next.hooks[ev] = stripped;
    }
    if (Object.keys(next.hooks).length === 0) delete next.hooks;
  }
  if (isObj(next.env) && TOKEN_ENV in next.env) {
    delete next.env[TOKEN_ENV];
    if (Object.keys(next.env).length === 0) delete next.env;
  }
  return next;
}

export function computeStatus(settings: JsonObject, settingsPath: string, claudeVersion?: string | null): HookStatus {
  const present: string[] = [];
  const hooks = isObj(settings.hooks) ? settings.hooks : {};
  for (const ev of ALL_EVENTS) {
    const groups = hooks[ev];
    const has = Array.isArray(groups) && groups.some((g: Json) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some(isOurHook));
    if (has) present.push(ev);
  }
  const missing = ALL_EVENTS.filter((e) => !present.includes(e));
  const tokenEnvSet = isObj(settings.env) && typeof settings.env[TOKEN_ENV] === 'string' && settings.env[TOKEN_ENV] !== '';
  const hasOurs = (ev: string) => { const g = hooks[ev]; return Array.isArray(g) && g.some((x: Json) => isObj(x) && Array.isArray(x.hooks) && x.hooks.some(isOurHook)); };
  const knownNow = optionalFor(claudeVersion).map((o) => o.event);
  const optInstalled = OPTIONAL_EVENTS.map((o) => o.event).filter(hasOurs);
  const optional: OptionalStatus = {
    claudeVersion: parseClaudeVersion(claudeVersion) ? (claudeVersion as string).trim() : null,
    installed: optInstalled,
    missing: knownNow.filter((e) => !optInstalled.includes(e)),
    unavailable: OPTIONAL_EVENTS.map((o) => o.event).filter((e) => !knownNow.includes(e) && !optInstalled.includes(e)),
    tooNew: parseClaudeVersion(claudeVersion) ? optInstalled.filter((e) => !knownNow.includes(e)) : [],
  };
  let current = present.length > 0;
  for (const ev of [...present, ...optInstalled]) {
    for (const g of hooks[ev]) if (isObj(g) && Array.isArray(g.hooks)) for (const h of g.hooks) if (isOurHook(h) && !isCurrentHook(h)) current = false;
  }
  return {
    installed: missing.length === 0 && tokenEnvSet,
    events: present,
    missing,
    settingsPath,
    backupPath: backupPathFor(settingsPath),
    tokenEnvSet,
    current,
    optional,
  };
}

// ---- thin fs wrappers ------------------------------------------------------------------------------------------

export function readSettings(settingsPath: string): JsonObject {
  let raw: string;
  try { raw = fs.readFileSync(settingsPath, 'utf8'); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw e; }
  if (raw.trim() === '') return {};
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch (e) { throw new Error(`${settingsPath} is not valid JSON, refusing to touch it: ${(e as Error).message}`, { cause: e }); }
  if (!isObj(parsed)) throw new Error(`${settingsPath} is not a JSON object, refusing to touch it`);
  return parsed;
}

/** When CodeWorks itself last wrote Claude Code's settings (Reinstall, the guard, an update at start): a ConfigChange hook right after it is CodeWorks' own. */
let lastOwnWrite = 0;
export function noteOwnWrite(at = Date.now()): void { lastOwnWrite = at; }
export function ownWriteWithin(ms: number, now = Date.now()): boolean { return lastOwnWrite > 0 && now - lastOwnWrite <= ms; }

export function writeAtomic(settingsPath: string, data: JsonObject): void {
  const real = fs.existsSync(settingsPath) ? fs.realpathSync(settingsPath) : settingsPath;
  fs.mkdirSync(path.dirname(real), { recursive: true });
  // The file now carries the hook token: never leave it group/world readable.
  const mode = fs.existsSync(real) ? (fs.statSync(real).mode & 0o700) || 0o600 : 0o600;
  const tmp = path.join(path.dirname(real), `.${path.basename(real)}.cw-${process.pid}-${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  fs.renameSync(tmp, real);
  fs.chmodSync(real, mode);
  // Only once the file really changed: a write that failed changes nothing for Claude Code to report.
  noteOwnWrite();
}

/** Copy the original aside once, before the first write. Never overwrites an existing backup. */
export function ensureBackup(settingsPath: string): void {
  const backup = backupPathFor(settingsPath);
  if (fs.existsSync(settingsPath) && !fs.existsSync(backup)) {
    fs.copyFileSync(settingsPath, backup, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(backup, 0o600);
  }
}

/**
 * Which optional events CodeWorks has offered to this settings file (the ones its Claude Code knew at the last install or
 * update), kept beside it. An offered event that is no longer in the file was taken out by the person: the start-up update
 * leaves it out (Reinstall puts it back). null when there is no record yet.
 */
export function optionalRecordPath(settingsPath: string): string { return settingsPath + '.codeworks-optional'; }
function readOptionalRecord(settingsPath: string): string[] | null {
  try {
    const j = JSON.parse(fs.readFileSync(optionalRecordPath(settingsPath), 'utf8')) as { offered?: unknown };
    return Array.isArray(j.offered) ? j.offered.filter((x): x is string => typeof x === 'string') : null;
  } catch { return null; }
}
function writeOptionalRecord(settingsPath: string, offered: string[]): void {
  fs.writeFileSync(optionalRecordPath(settingsPath), JSON.stringify({ offered }) + '\n', { mode: 0o600 });
}

export function install(settingsPath: string, token: string, opts: InstallOptions = {}): HookStatus {
  const current = readSettings(settingsPath);
  const next = applyInstall(current, token, opts);
  ensureBackup(settingsPath);
  if (!opts.skipHeaderFile) fs.writeFileSync(headerFilePath(), `Authorization: Bearer ${token}\n`, { mode: 0o600 });
  writeAtomic(settingsPath, next);
  // With a known Claude Code, what it knows was offered (with an unknown one, the record stays as it was).
  if (parseClaudeVersion(opts.claudeVersion)) {
    try { writeOptionalRecord(settingsPath, optionalFor(opts.claudeVersion, opts.optional ?? OPTIONAL_EVENTS).map((o) => o.event)); } catch { /* the record is a convenience */ }
  }
  return computeStatus(next, settingsPath, opts.claudeVersion);
}

export function uninstall(settingsPath: string, claudeVersion?: string | null): HookStatus {
  if (!fs.existsSync(settingsPath)) return computeStatus({}, settingsPath, claudeVersion);
  const current = readSettings(settingsPath);
  const next = applyUninstall(current);
  if (JSON.stringify(next) !== JSON.stringify(current)) {
    ensureBackup(settingsPath);
    writeAtomic(settingsPath, next);
  }
  return computeStatus(next, settingsPath, claudeVersion);
}

/**
 * Bring CodeWorks' own hook entries up to today's form when they are installed in an older one (the first start after
 * session keys came: the old entries send the shared key, which a pane with its own key may no longer use). Touches
 * nothing when our hooks aren't installed (the owner removed them, or never installed them) or are already current; only
 * our entries change, as Reinstall would change them. Returns true when it rewrote the file.
 */
export function upgradeIfOld(settingsPath: string, token: string, claudeVersion?: string | null): boolean {
  const st = computeStatus(readSettings(settingsPath), settingsPath, claudeVersion);
  if (st.events.length === 0) return false;
  // An optional event offered before and gone from the file now was taken out by the person: it stays out until Reinstall.
  const offered = readOptionalRecord(settingsPath) ?? [];
  const deleted = st.optional.missing.filter((e) => offered.includes(e));
  const toAdd = st.optional.missing.filter((e) => !deleted.includes(e));
  // Also when this Claude Code knows optional events that aren't installed yet (CodeWorks or Claude Code was updated), and
  // when the file holds ones this Claude Code doesn't know (it was downgraded).
  if (st.current && toAdd.length === 0 && st.optional.tooNew.length === 0) return false;
  install(settingsPath, token, { claudeVersion, optionalSkip: deleted });
  return true;
}

export function status(settingsPath: string, claudeVersion?: string | null): HookStatus {
  return computeStatus(readSettings(settingsPath), settingsPath, claudeVersion);
}
