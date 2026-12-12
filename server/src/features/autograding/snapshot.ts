import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR, STATE_DIR } from '../../config.js';
import { gitStr } from '../../services/gitops.js';
import { GRADING_LIMITS as L } from './assumptions.js';
import { makeScratch } from '../../lib/tmpSweep.js';

/**
 * The snapshot a run is made from. A run is checked once and then trusted for minutes, and the student's session may change a
 * file meanwhile, so the tests run on a COPY: the project's tracked files and its untracked files that git does not ignore, copied
 * into a fresh folder and bound read-only. The approval check, the digest, the hash and the results all describe that copy, i.e. the
 * bytes that ran. Files git ignores (node_modules, virtual environments, build output) and .git and .codeworks are not copied.
 * Links and files that are not plain are left out. More than the limits: refused, with the reason.
 */

export interface Snapshot { dir: string; files: number; bytes: number; hash: string; skipped: number; problem?: string }

const SKIP = (p: string) => p === '.git' || p.startsWith('.git/') || p === '.codeworks' || p.startsWith('.codeworks/');

/**
 * The files a run copies from a folder that is not a git project: every file except what is never copied (and the usual
 * installed-package folders). The approval is hashed from this same list (pinned.ts copiedSet), so the two always agree.
 */
export function nonGitFiles(project: string): string[] {
  const found: string[] = [];
  const walk = (rel: string, depth: number) => {
    if (found.length > L.snapshotFiles + 1 || depth > 20) return;
    let names: string[];
    try { names = fs.readdirSync(path.join(project, rel)); } catch { return; }
    for (const n of names.sort()) {
      const r = rel ? `${rel}/${n}` : n;
      if (SKIP(r) || n === 'node_modules') continue;
      let st: fs.Stats;
      try { st = fs.lstatSync(path.join(project, r)); } catch { continue; }
      if (st.isDirectory()) walk(r, depth + 1); else found.push(r);
    }
  };
  walk('', 0);
  return found;
}

async function listFiles(project: string): Promise<string[]> {
  try {
    const out = await gitStr(project, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    return [...new Set(out.split('\0').filter(Boolean))].sort();
  } catch {
    return nonGitFiles(project);
  }
}

/** Copies the project into a new temporary folder. Always returns a folder; `problem` says why the copy is not usable (then remove it). */
export async function makeSnapshot(project: string): Promise<Snapshot> {
  const base = os.tmpdir();
  for (const d of [DATA_DIR, STATE_DIR].filter(Boolean)) if (base === d || base.startsWith(d + path.sep)) throw new Error(`The temp folder (${base}) is inside CodeWorks' own data, so no snapshot is made there.`);
  const dir = makeScratch('cw-grade-', base);
  const snap: Snapshot = { dir, files: 0, bytes: 0, hash: '', skipped: 0 };
  const names = (await listFiles(project)).filter((p) => !SKIP(p));
  const lines: string[] = [];
  for (const rel of names) {
    if (rel.includes('\0') || rel.startsWith('/') || rel.split('/').includes('..')) { snap.skipped++; continue; }
    if (snap.files >= L.snapshotFiles) return { ...snap, problem: `The project has more than ${L.snapshotFiles} files that are not ignored by git, too many to copy for a run. Add the big folders to .gitignore.` };
    const full = path.join(project, rel);
    let fd = -1;
    try {
      const lst = fs.lstatSync(full);
      if (!lst.isFile()) { snap.skipped++; continue; } // a link, a folder (a submodule) or a device
      fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const st = fs.fstatSync(fd);
      if (!st.isFile()) { snap.skipped++; continue; }
      if (snap.bytes + st.size > L.snapshotBytes) return { ...snap, problem: `The project's files are more than ${L.snapshotBytes / 1024 / 1024} MB together, too big to copy for a run. Add the big files to .gitignore.` };
      if (st.nlink > 1) { snap.skipped++; continue; }
      const room = L.snapshotBytes - snap.bytes;
      const buf = Buffer.alloc(Math.min(st.size, room) + 1);
      let got = 0;
      while (got < buf.length) { const n = fs.readSync(fd, buf, got, buf.length - got, got); if (!n) break; got += n; }
      if (got > room) return { ...snap, problem: `The project's files are more than ${L.snapshotBytes / 1024 / 1024} MB together, too big to copy for a run. Add the big files to .gitignore.` };
      const data = buf.subarray(0, got);
      snap.bytes += data.length;
      const dest = path.join(dir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data, { flag: 'wx', mode: st.mode & 0o111 ? 0o755 : 0o644 });
      lines.push(`${rel}\0${crypto.createHash('sha256').update(data).digest('hex')}`);
      snap.files++;
    } catch { snap.skipped++; } finally { if (fd >= 0) fs.closeSync(fd); }
  }
  snap.hash = crypto.createHash('sha256').update(lines.join('\n')).digest('hex');
  return snap;
}

/** Takes the snapshot folder away. */
export function dropSnapshot(dir: string): void { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* left in the temp folder */ } }
