import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, STATE_DIR } from '../config.js';

/**
 * Scratch folders a run makes in the temp folder (an Autograding copy of the project, a Score or Mark run's plugin folder, a proof
 * packet's video frames) are removed when the run ends. A CodeWorks restart in the middle of one leaves its folder behind, counting
 * against the per-user temp space, so a feature that makes them sweeps its own leftovers.
 *
 * Only folders CodeWorks made are ever removed: each is made with makeScratch, which writes its path down in a small list in the state
 * folder. A name alone can't tell them apart (a folder a person or a session named cw-course-notes1 looks just like one mkdtemp
 * made), so the sweep takes only listed folders, that are still right in the temp folder with the prefix and mkdtemp's six letters
 * or digits, are folders (not links) of this user, and were last changed longer ago than any run can take. Never inside CodeWorks'
 * own data or state folders (a temp folder set there is not swept at all).
 */

/** How old a leftover must be before it goes: well past the longest run that makes one (a course-kit Score run is held to 2 hours). */
export const STALE_SCRATCH_MS = 6 * 3600_000;

const listFile = () => path.join(STATE_DIR, 'scratch-folders.json');

function readList(): string[] {
  try {
    const j: unknown = JSON.parse(fs.readFileSync(listFile(), 'utf8'));
    return Array.isArray(j) ? j.filter((x): x is string => typeof x === 'string' && path.isAbsolute(x)) : [];
  } catch { return []; }
}

/** Never throws: a list that can't be written only means a leftover isn't swept. */
function writeList(list: string[]): void {
  try {
    const f = listFile();
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    const tmp = `${f}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`; // its own name: two writers never share one
    try { fs.writeFileSync(tmp, JSON.stringify(list), { mode: 0o600, flag: 'wx' }); fs.renameSync(tmp, f); } finally { fs.rmSync(tmp, { force: true }); }
  } catch { /* not swept later */ }
}

/** fs.mkdtempSync(path.join(base, prefix)), written down so the sweep may remove it if CodeWorks stops before the run does. */
export function makeScratch(prefix: string, base = os.tmpdir()): string {
  const dir = fs.mkdtempSync(path.join(base, prefix));
  writeList([...readList().filter((d) => fs.existsSync(d)), dir]); // the runs that ended removed theirs: they leave the list here
  return dir;
}

/** Is `dir` CodeWorks' own data or state folder, or inside one (links resolved)? */
function insideOwnData(dir: string): boolean {
  const real = (d: string) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };
  const b = real(dir);
  return [DATA_DIR, STATE_DIR].filter(Boolean).some((d) => { const r = real(d); return b === r || b.startsWith(r + path.sep); });
}

/** Removes the stale scratch folders makeScratch made with one of `prefixes` (each like 'cw-grade-') in `base`. Returns how many went. Never throws. */
export function sweepStaleScratch(prefixes: readonly string[], olderThanMs = STALE_SCRATCH_MS, base = os.tmpdir(), now = Date.now()): number {
  if (insideOwnData(base)) return 0;
  const made = prefixes.map((p) => new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[A-Za-z0-9]{6}$`));
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1;
  const list = readList();
  const keep: string[] = [];
  let removed = 0;
  for (const full of list) {
    let st: fs.Stats;
    try { st = fs.lstatSync(full); } catch { continue; } // gone: off the list
    // Another feature's (other prefixes) or another temp folder's: left for its own sweep.
    if (path.dirname(full) !== base || !made.some((re) => re.test(path.basename(full)))) { keep.push(full); continue; }
    if (!st.isDirectory() || (uid >= 0 && st.uid !== uid)) continue; // replaced by a link or a file, or not ours: never removed, off the list
    if (now - st.mtimeMs < olderThanMs) { keep.push(full); continue; }
    try { fs.rmSync(full, { recursive: true, force: true }); removed++; } catch { keep.push(full); }
  }
  if (keep.length !== list.length) writeList(keep);
  return removed;
}

/** Sweeps now and then every hour until the returned function is called. */
export function startScratchSweep(prefixes: readonly string[], everyMs = 3600_000): () => void {
  sweepStaleScratch(prefixes);
  const timer = setInterval(() => { sweepStaleScratch(prefixes); }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
