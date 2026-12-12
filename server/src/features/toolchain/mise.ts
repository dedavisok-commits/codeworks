import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, STATE_DIR } from '../../config.js';
import { runCommand, type RunResult } from '../../lib/commandRunner.js';

/**
 * Finding mise on this server and what it has installed. mise itself comes from the install step
 * (deploy/install/steps/180-mise.*, pinned in deploy/install/pins/mise.json) into /usr/local/bin; a person may also have put it
 * in ~/.local/bin. CodeWorks never runs mise on a project's files: a project's mise.toml can carry code (templates, tasks,
 * hooks), mise refuses an untrusted one, and CodeWorks never marks one trusted. What is installed is read from mise's own
 * folder (`<data>/installs/<tool>/<version>`), and the only command run is `mise --version`, through the command runner
 * (bubblewrap required), in an empty folder.
 */

export interface MiseFound { path: string; dataDir: string }
export type MiseState = { state: 'missing'; why: string } | { state: 'cannot-run'; path: string; why: string } | { state: 'ok'; path: string; version: string; dataDir: string };

/** Where the candidates are; tests replace them. */
export const places = {
  binaries: (): string[] => ['/usr/local/bin/mise', path.join(os.homedir(), '.local', 'bin', 'mise'), '/usr/bin/mise'],
  // mise's own order: MISE_DATA_DIR, then $XDG_DATA_HOME/mise, then ~/.local/share/mise.
  dataDir: (): string => process.env.MISE_DATA_DIR || (process.env.XDG_DATA_HOME ? path.join(process.env.XDG_DATA_HOME, 'mise') : path.join(os.homedir(), '.local', 'share', 'mise')),
};
export function setPlacesForTests(p: Partial<typeof places> | null): void { Object.assign(places, p ?? DEFAULT_PLACES); }
const DEFAULT_PLACES = { binaries: places.binaries, dataDir: places.dataDir };

const within = (p: string, root: string) => p === root || p.startsWith(root + path.sep);

/** The first plain executable file among the candidates, never inside CodeWorks' own data or state folders. */
export function findMise(): MiseFound | null {
  for (const c of places.binaries()) {
    try {
      const real = fs.realpathSync(c);
      if ([DATA_DIR, STATE_DIR].some((d) => d && within(real, path.resolve(d)))) continue;
      const st = fs.statSync(real);
      if (!st.isFile()) continue;
      fs.accessSync(real, fs.constants.X_OK);
      return { path: real, dataDir: places.dataDir() };
    } catch { /* not this one */ }
  }
  return null;
}

/** The versions mise has installed for each tool: the real folders of `<data>/installs/<tool>` (its short names are links). */
export function installedVersions(dataDir: string): Record<string, string[]> {
  const out: Record<string, string[]> = Object.create(null);
  const root = path.join(dataDir, 'installs');
  let tools: string[];
  try { tools = fs.readdirSync(root); } catch { return out; }
  for (const t of tools.slice(0, 500)) {
    const dir = path.join(root, t);
    try {
      if (!fs.lstatSync(dir).isDirectory()) continue;
      const vs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.')).map((e) => e.name);
      if (vs.length) out[t] = vs.slice(0, 100).sort();
    } catch { /* unreadable: no versions for it */ }
  }
  return out;
}

/** mise's folder name for a tool: ":" and "/" become "-" (npm:prettier is installs/npm-prettier). */
export const installDirName = (tool: string): string => tool.replace(/[:/]/g, '-');

/**
 * Is mise there, and does it run? `mise --version`, sandboxed (bubblewrap required: no sandbox, no run), in /usr, with the
 * binary shown read-only when it is not under /usr. A run that can't start says why in plain words.
 */
let cached: { at: number; value: Promise<MiseState> } | null = null;
/** How long one answer is kept: every Check would otherwise start a sandboxed run. */
export const MISE_STATE_TTL_MS = 60_000;
/** miseState, remembered for a minute (one sandboxed run for many Checks, and none started while one is under way). */
export function miseStateCached(now = Date.now()): Promise<MiseState> {
  if (!cached || now - cached.at > MISE_STATE_TTL_MS) cached = { at: now, value: miseState() };
  return cached.value;
}
export function forgetMiseStateForTests(): void { cached = null; }

export async function miseState(run: (spec: Parameters<typeof runCommand>[0]) => Promise<RunResult> = runCommand): Promise<MiseState> {
  const found = findMise();
  if (!found) return { state: 'missing', why: 'mise is not installed on this server' };
  const quoted = `'${found.path.replace(/'/g, "'\\''")}'`;
  const r = await run({ command: `${quoted} --version`, cwd: '/usr', timeoutMs: 15_000, sandbox: 'require', maxOutputBytes: 2048, readOnly: found.path.startsWith('/usr/') ? [] : [found.path], env: { MISE_YES: '1', MISE_NO_UPDATE_CHECK: '1' } });
  if (r.spawnError) return { state: 'cannot-run', path: found.path, why: r.spawnError };
  const version = /^(\d{4}\.\d{1,3}\.\d{1,3})\s/m.exec(r.output)?.[1];
  if (!r.ok || !version) return { state: 'cannot-run', path: found.path, why: 'mise did not answer when asked for its version' };
  return { state: 'ok', path: found.path, version, dataDir: found.dataDir };
}
