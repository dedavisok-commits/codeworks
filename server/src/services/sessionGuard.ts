import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { DATA_DIR, PORT, TMUX_SOCKET } from '../config.js';
import { headerFilePath } from './hookInstaller.js';
import * as kit from '../guard/install.js';
import type { GuardSpec, GuardStatus } from '../guard/install.js';

/**
 * Installs and removes the session guard (server/src/guard/session-guard.mjs): one PreToolUse entry in Claude Code's
 * user settings that runs the guard before each shell command, so a stray 'tmux kill-server' and the like is refused
 * instead of ending every session. Off until the owner turns it on in Settings › Claude Code hooks.
 *
 * Install copies the guard into CodeWorks' data folder (so it keeps working whatever happens to the code folder) as one
 * file, with the Bash command reader it imports (guard/kit/bashWords.mjs) pasted in, tries the copy on 'tmux
 * kill-server' (refused) and 'echo ok' (let through), and adds its entry, marked "# codeworks-session-guard". Every
 * other hook entry, CodeWorks' own reporting hooks and anything the owner added, stays exactly as it was; Remove takes
 * out only the guard's entry.
 * Removing leaves the copy in place, because sessions that were already running may keep calling it until they restart.
 * The installing itself is the one guard installer's (guard/install.ts): this file is the session guard's spec and the
 * names the routes and tests use.
 */

export const GUARD_MARKER = '# codeworks-session-guard';
/** The tools that run shell commands. */
export const GUARD_MATCHER = 'Bash|Monitor';
export const GUARD_TIMEOUT = 10;

export type { GuardStatus };

export interface GuardOptions {
  /** The guard CodeWorks ships. */
  source?: string;
  /** Where the copy goes. */
  script?: string;
  /** The program that runs it. */
  node?: string;
  /** CodeWorks' port and key file, for reporting refusals to Activity. */
  port?: number;
  authFile?: string;
  /** CodeWorks' tmux socket name. */
  socket?: string;
}

/** The guard as this CodeWorks ships it (the same folder layout in src/ and in the built dist/). */
export function guardSource(): string { return fileURLToPath(new URL('../guard/session-guard.mjs', import.meta.url)); }
export function guardCopyPath(): string { return path.join(DATA_DIR, 'session-guard.mjs'); }

/** The session guard, as the guard installer takes it. */
export const SESSION_GUARD: GuardSpec = {
  name: 'session guard', marker: GUARD_MARKER, event: 'PreToolUse', matcher: GUARD_MATCHER, timeout: GUARD_TIMEOUT,
  source: guardSource(), copyName: 'session-guard.mjs',
  // The new copy must refuse the first and let the second through before it is installed (a copy that can't load would
  // let every command through; one that refuses everything would stop every session's work).
  checks: [
    { input: { tool_name: 'Bash', tool_input: { command: 'tmux kill-server' } }, exit: 2 },
    { input: { tool_name: 'Bash', tool_input: { command: 'echo ok' } }, exit: 0 },
  ],
};

/** The installer's options for these: the guard's own words (tmux socket, port, key file) after the script. */
function installOptions(settingsPath: string, o: GuardOptions): kit.GuardInstallOptions {
  const q = kit.shellWord;
  const args = `--socket ${q(o.socket ?? TMUX_SOCKET)} --port ${Number(o.port ?? PORT)} --auth ${q(o.authFile ?? headerFilePath())}`;
  return { settingsPath, source: o.source ?? guardSource(), script: o.script ?? guardCopyPath(), node: o.node ?? process.execPath, args };
}

/** The command Claude Code runs. Never holds the hook key itself (only where its file is), nor the word /api/hooks. */
export function guardCommand(opts: GuardOptions = {}): string { return kit.guardCommand(SESSION_GUARD, installOptions('', opts)); }

export function isGuardHook(h: unknown): boolean { return kit.isGuardHook(SESSION_GUARD, h); }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type JsonObject = Record<string, any>;

/** A new settings object with the guard's entry added (once). Does not change the input. */
export function applyGuardInstall(settings: JsonObject, command: string): JsonObject { return kit.applyGuardInstall(SESSION_GUARD, settings, command); }

/** A new settings object without the guard's entries. Does not change the input. */
export function applyGuardUninstall(settings: JsonObject): JsonObject { return kit.applyGuardUninstall(SESSION_GUARD, settings); }

/**
 * The guard as its copy is written, one file that needs nothing beside it: the fallback name from homeFallback.mjs
 * written in, and the command reader it imports (kit/bashWords.mjs) pasted in (guard/install.ts guardCopy).
 */
export function guardInstallText(source: string): Buffer { return kit.guardCopy(SESSION_GUARD, source); }

export function computeGuardStatus(settings: JsonObject, settingsPath: string, opts: GuardOptions = {}): GuardStatus {
  return kit.computeGuardStatus(SESSION_GUARD, settings, installOptions(settingsPath, opts));
}

/** Copy the guard (and its kit) next to CodeWorks' data and add its entry. Running it again brings both up to date. */
export function installGuard(settingsPath: string, opts: GuardOptions = {}): GuardStatus {
  return kit.installGuard(SESSION_GUARD, installOptions(settingsPath, opts));
}

/** Take the guard's entry out again; nothing else in the file changes. */
export function uninstallGuard(settingsPath: string, opts: GuardOptions = {}): GuardStatus {
  return kit.removeGuard(SESSION_GUARD, installOptions(settingsPath, opts));
}

export function guardStatus(settingsPath: string, opts: GuardOptions = {}): GuardStatus {
  return kit.guardStatus(SESSION_GUARD, installOptions(settingsPath, opts));
}
