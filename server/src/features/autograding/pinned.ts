import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { gitBuf } from '../../services/gitops.js';
import { dependencyDigest, type Digest } from '../done-gate/deps.js';
import { GRADING_LIMITS as L } from './assumptions.js';
import type { GradingFile } from './file.js';
import { nonGitFiles } from './snapshot.js';

/**
 * What an approval covers. With a "files" list in grading.json: exactly the teacher's files and folders in it (a folder is
 * hashed whole, recursively, links refused, bounded in count and size), plus the project's top-level build and test-runner settings
 * (the Done gate's list: package.json scripts, a Makefile, pytest.ini...). Without a list: the files the commands name, which can be the
 * student's own work (python3 main.py pins main.py), so the tab warns. The student's own files are never pinned when a list is given.
 */

const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex');
const commandsOf = (f: GradingFile): string => f.tests.map((t) => t.command.join(' ')).join('\n');

export interface Pinned {
  digest: Digest;
  /** Why the list can't be hashed (a link, too many files, too big): an approval is refused while there are any. */
  problems: string[];
  /** grading.json has a "files" list. */
  explicit: boolean;
}

/**
 * The files a run copies, as git lists them (tracked, and untracked but not ignored), or, when the folder is not a git project, as the
 * snapshot lists them (no node_modules). The approval is hashed from this same set on the live folder, so files a run never copies
 * (tests/__pycache__, an ignored data/ folder) never differ from the copy.
 */
export async function copiedSet(project: string): Promise<Set<string>> {
  // Asynchronous, like the snapshot's own listing (snapshot.ts listFiles): the Grade tab asks for the status every few seconds, and a
  // blocking git call there stalled every terminal and request of CodeWorks for as long as git took to walk a big folder.
  try {
    const out = (await gitBuf(project, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], 64 * 1024 * 1024)).toString('utf8');
    return new Set(out.split('\0').filter(Boolean));
  } catch { return new Set(nonGitFiles(project)); }
}

/**
 * The digest of what the approval of `file` covers, read from the folder `root`. `allowed`: only these paths count (the live project,
 * with copiedSet); null for a snapshot, which holds only what a run copies. Only files are recorded; a listed entry under which no
 * counted file is found (missing, empty, or only files a run never copies) is recorded as '(missing)', on the live folder and in the
 * snapshot alike, so an entry the copy can't hold never reads as new at run time.
 */
export function pinnedDigest(root: string, file: GradingFile, allowed: Set<string> | null = null): Pinned {
  const explicit = !!file.files;
  const digest: Digest = { ...dependencyDigest(root, explicit ? { test: null, lint: null } : { test: commandsOf(file), lint: null }) };
  if (allowed) for (const k of Object.keys(digest)) if (!k.includes(' (') && !allowed.has(k)) delete digest[k];
  const problems: string[] = [];
  const realRoot = (() => { try { return fs.realpathSync(root); } catch { return root; } })();
  let count = 0;
  let bytes = 0;
  const addFile = (rel: string, full: string, st: fs.Stats) => {
    if (++count > L.coveredFiles) { if (count === L.coveredFiles + 1) problems.push(`The covered files are more than ${L.coveredFiles}`); return; }
    bytes += st.size;
    if (bytes > L.coveredBytes) { if (!problems.some((p) => /bytes|MB/.test(p))) problems.push(`The covered files are more than ${L.coveredBytes / 1024 / 1024} MB together`); return; }
    let fd = -1;
    try {
      fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const fst = fs.fstatSync(fd);
      if (!fst.isFile()) { problems.push(`${rel} is not a plain file`); return; }
      if (fst.nlink > 1) { problems.push(`${rel} has more than one hard link`); return; }
      digest[rel] = sha(fs.readFileSync(fd));
    } catch { problems.push(`${rel} can't be read`); } finally { if (fd >= 0) fs.closeSync(fd); }
  };
  const walk = (rel: string, full: string, depth: number) => {
    let st: fs.Stats;
    try { st = fs.lstatSync(full); } catch { digest[rel] = '(missing)'; return; }
    if (st.isSymbolicLink()) { problems.push(`${rel} is a link, which is not allowed in the covered files`); return; }
    try { if (fs.realpathSync(full) !== path.join(realRoot, rel)) { problems.push(`${rel} leads outside its place in the project`); return; } } catch { digest[rel] = '(missing)'; return; }
    if (st.isFile()) { if (!allowed || allowed.has(rel)) addFile(rel, full, st); return; }
    if (!st.isDirectory()) { problems.push(`${rel} is not a plain file or folder`); return; }
    if (depth > 20) { problems.push(`${rel} is nested too deep`); return; }
    let names: string[];
    try { names = fs.readdirSync(full).sort(); } catch { problems.push(`${rel} can't be read`); return; }
    for (const n of names) { if (count > L.coveredFiles || problems.length > 10) return; walk(`${rel}/${n}`, path.join(full, n), depth + 1); }
  };
  for (const entry of file.files ?? []) {
    const before = problems.length;
    walk(entry, path.join(root, entry), 0);
    if (problems.length === before && !Object.keys(digest).some((k) => k === entry || k.startsWith(`${entry}/`))) digest[entry] = '(missing)';
  }
  return { digest, problems: problems.slice(0, 10), explicit };
}
