import fs from 'node:fs';
import path from 'node:path';
import { PORT, STATE_DIR } from '../config.js';
import { DEFAULT_PORT } from '../services/hookInstaller.js';
import type { MergedLaunch } from './launch.js';

/**
 * The one settings file a session's feature launch parts merge into:
 * `<STATE_DIR>/launch/<sessionId>.settings.json`, mode 600, written atomically each launch and removed when the session
 * ends. Kept apart from launch.ts so services/sessions.ts can reach these without importing the feature loader.
 */

/** A launch with nothing in it: what a start gets with no feature launch parts (today's launch, unchanged). */
export const emptyLaunch = (): MergedLaunch => ({ args: [], env: {}, settingsFile: null, promptNote: '', pluginDirs: [], addDirs: [], parts: {}, skipped: [], conflicts: [] });

/** The `why` of a saved or asked-for part whose feature isn't on (or no longer exists): it is dropped. */
export const PART_OFF = 'its feature is off';

/** Where the merged settings files live (a folder of CodeWorks' own state, mode 700). */
export const LAUNCH_DIR = path.join(STATE_DIR, 'launch');

/**
 * Whether this CodeWorks owns its launch folder (the rule services/sessionKeys.ts keeps for its key folder): the one on
 * port DEFAULT_PORT, or one with a data or state folder of its own. Only then does the sweep remove files no running
 * pane of its own names: a copy run by hand on another port, sharing the folder, would remove the other's files.
 */
export const OWNS_LAUNCH_DIR = PORT === DEFAULT_PORT || !!process.env.CODEWORKS_DATA_DIR || !!process.env.CODEWORKS_STATE_DIR;

/** A session's settings file, in `dir` (default LAUNCH_DIR). Only a session id's own characters reach the name. */
export function launchSettingsFile(sessionId: string, dir = LAUNCH_DIR): string {
  if (!/^[0-9A-Za-z-]{1,64}$/.test(sessionId)) throw new Error('Invalid session id');
  return path.join(dir, `${sessionId}.settings.json`);
}

/** Write the merged settings: a temporary file beside it, then a rename, so Claude never reads half a file. */
export function writeLaunchSettings(file: string, settings: Record<string, unknown>): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700); // an existing folder too (mkdir's mode applies only to a new one, and is masked)
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to remove */ }
    throw e;
  }
}

/**
 * The script that goes with a settings file: `<name>.shell.sh` beside `<name>.settings.json` (exam mode's shell guard,
 * features/exam-mode/study.ts). It lives and goes with its settings file.
 */
export function launchGuardFile(settingsFile: string): string {
  if (!settingsFile.endsWith('.settings.json')) throw new Error('Not a launch settings file');
  return settingsFile.slice(0, -'.settings.json'.length) + '.shell.sh';
}

/** Write a launch script (mode 700): a temporary file beside it, then a rename, so Claude never runs half a file. */
export function writeLaunchScript(file: string, text: string): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode: 0o700 });
    fs.chmodSync(tmp, 0o700);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to remove */ }
    throw e;
  }
}

/**
 * Remove a session's settings file and the script that goes with it (nothing there is fine). Only a settings file
 * directly in `dir`: never anything else.
 */
export function removeLaunchSettings(file: string, dir = LAUNCH_DIR): void {
  if (!file.endsWith('.settings.json') || path.dirname(path.resolve(file)) !== path.resolve(dir)) return;
  for (const f of [file, launchGuardFile(file)]) {
    try { fs.rmSync(f, { force: true }); } catch { /* gone already, or the next sweep takes it */ }
  }
}

/**
 * Remove the settings files no running session uses: every `*.settings.json` (with its `*.shell.sh`, and any stray
 * temporary file) in `dir` that isn't in `keep` and is older than `graceMs` (a start writes its file a moment before its
 * pane is mapped). Returns how many went.
 */
export function sweepLaunchDir(keep: ReadonlySet<string>, now = Date.now(), dir = LAUNCH_DIR, graceMs = 120_000): number {
  let names: string[];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  let gone = 0;
  for (const name of names) {
    if (!name.endsWith('.settings.json') && !name.endsWith('.shell.sh') && !name.endsWith('.tmp')) continue;
    const file = path.join(dir, name);
    if (keep.has(file)) continue;
    if (name.endsWith('.shell.sh') && keep.has(file.slice(0, -'.shell.sh'.length) + '.settings.json')) continue;
    try {
      if (now - fs.statSync(file).mtimeMs < graceMs) continue;
      fs.rmSync(file, { force: true });
      gone++;
    } catch { /* gone meanwhile */ }
  }
  return gone;
}
