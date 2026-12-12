import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Test runs leave nothing in /tmp (the tests had left tens of thousands of cwprov-, cwrepo-, cwdos-,
 * cw-pin- ... folders there, and a full /tmp loses every session's command output). vitest.config.ts (and web's
 * vite.config.ts) call tempRunRoot() once: the whole run's temp lives in one cwrun- folder, which also holds the run's
 * data folder (CODEWORKS_DATA_DIR and its -state and -restore folders, shared by the run's files). tmpPerFile.ts gives each
 * test file its own folder inside it (TMPDIR, so every mkdtemp(os.tmpdir()) lands there) and removes it when the file
 * ends; this global setup's teardown removes the run's folder when the run ends, and so does the process's exit (a run
 * that stops before its tests start never calls the teardown); a run that was killed leaves its folder, and the next run
 * removes it. ./scripts/test-temp-guard.sh fails a run that leaves anything behind.
 * The per-file TMPDIR needs each test file in its own worker process (vitest's default, isolate: true).
 */
const ROOT = 'CODEWORKS_TEST_TMP_ROOT';
const OWNER = 'CODEWORKS_TEST_TMP_OWNER';
const PREFIX = 'cwrun-';
const OWNER_FILE = 'owner-pid';

/** Remove a folder and all in it, never throwing: a folder a test left without permissions is opened up first. */
export function removeTree(dir: string): void {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); return; } catch { /* opened up below */ }
  try {
    const open = (d: string) => {
      try { fs.chmodSync(d, 0o700); } catch { /* not ours to open */ }
      for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) open(path.join(d, e.name));
    };
    open(dir);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch { /* left for the run's teardown, or the next run's sweep */ }
}

/** Whether a run's process is still going: its pid is alive and is a vitest. */
function runAlive(pid: number): boolean {
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('vitest'); } catch { return false; }
}

/** The cwrun- folders of earlier runs that were killed (their owner is gone, and an hour has passed), in the temp folder
 *  this run uses. */
function sweepDeadRuns(base: string): void {
  let names: string[];
  try { names = fs.readdirSync(base); } catch { return; }
  const uid = process.getuid?.();
  for (const n of names) {
    if (!n.startsWith(PREFIX)) continue;
    const dir = path.join(base, n);
    try {
      if (uid !== undefined && fs.lstatSync(dir).uid !== uid) continue;
      const ownerFile = path.join(dir, OWNER_FILE);
      // An hour old too: a run in a sandbox with its own process numbers would look dead from here.
      if (Date.now() - fs.statSync(ownerFile).mtimeMs < 3_600_000) continue;
      const pid = Number(fs.readFileSync(ownerFile, 'utf8').trim());
      if (!Number.isInteger(pid) || pid <= 0 || runAlive(pid)) continue;
    } catch { continue; } // no owner file yet (a run being made right now) or not readable: leave it
    removeTree(dir);
  }
}

const ownsRoot = (root: string | undefined): root is string =>
  !!root && process.env[OWNER] === String(process.pid) && path.basename(root).startsWith(PREFIX);

/** The run's temp folder: made once per vitest process (the config is read more than once), reused after that. */
export function tempRunRoot(): string {
  const had = process.env[ROOT];
  if (ownsRoot(had) && fs.existsSync(had)) return had;
  const base = os.tmpdir();
  sweepDeadRuns(base);
  const root = fs.mkdtempSync(path.join(base, PREFIX));
  fs.writeFileSync(path.join(root, OWNER_FILE), `${process.pid}\n`);
  process.env[ROOT] = root;
  process.env[OWNER] = String(process.pid);
  process.once('exit', () => removeTree(root));
  return root;
}

/** Global setup: nothing to do before the run; afterwards the run's folder goes, but only by the process that made it
 *  (a vitest started inside a test inherits the variables and must not remove the outer run's folder). The folder is
 *  taken now, so a restart that makes a new one (watch mode) doesn't have this teardown remove the new one. */
export default function setup(): () => void {
  const root = process.env[ROOT];
  return () => { if (ownsRoot(root)) removeTree(root); };
}
