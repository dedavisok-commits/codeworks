import path from 'node:path';
import { execFile } from 'node:child_process';
import { SAFE_GIT } from './projects.js';

export interface GitFile { path: string; index: string; worktree: string; from?: string }
export interface GitStatus { branch: string | null; upstream: string | null; ahead: number; behind: number; detached: boolean; files: GitFile[] }

/** Run git with repo config neutralised, no shell, and a byte buffer result. Paths belong after `--` in `args`. */
export function gitBuf(cwd: string, args: string[], maxBuffer = 16 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile('git', [...SAFE_GIT, '-C', cwd, ...args], { timeout: 10_000, maxBuffer, encoding: 'buffer', env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } },
      (err, stdout, stderr) => err ? reject(Object.assign(err, { stderr: stderr.toString() })) : resolve(stdout));
  });
}
export async function gitStr(cwd: string, args: string[]): Promise<string> {
  return (await gitBuf(cwd, args)).toString('utf8');
}

/** Parse `git status --porcelain=v1 -z -b`. Renames carry the origin as a following NUL field. */
export function parseStatus(out: string): GitStatus {
  const parts = out.split('\0');
  let branch: string | null = null, upstream: string | null = null, ahead = 0, behind = 0, detached = false;
  const files: GitFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    if (rec.startsWith('## ')) {
      let h = rec.slice(3);
      const m = /^(.*?) \[(.*)\]$/.exec(h);
      if (m) {
        h = m[1];
        const a = /ahead (\d+)/.exec(m[2]); const b = /behind (\d+)/.exec(m[2]);
        ahead = a ? Number(a[1]) : 0; behind = b ? Number(b[1]) : 0;
      }
      if (h.startsWith('HEAD (no branch)')) { detached = true; branch = 'HEAD'; continue; }
      if (h.startsWith('No commits yet on ')) { branch = h.slice('No commits yet on '.length); continue; }
      if (h.startsWith('Initial commit on ')) { branch = h.slice('Initial commit on '.length); continue; }
      const idx = h.indexOf('...');
      if (idx >= 0) { branch = h.slice(0, idx); upstream = h.slice(idx + 3); } else branch = h;
      continue;
    }
    if (rec.length < 4) continue;
    const x = rec[0], y = rec[1];
    const file: GitFile = { path: rec.slice(3), index: x === ' ' ? '' : x, worktree: y === ' ' ? '' : y };
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') file.from = parts[++i];
    files.push(file);
  }
  return { branch, upstream, ahead, behind, detached, files };
}

/** Find the repo top level, or null when `dir` is not in a repository. */
export async function topLevel(dir: string): Promise<string | null> {
  try { return (await gitStr(dir, ['rev-parse', '--show-toplevel'])).trim() || null; } catch { return null; }
}

/** Convert a top-level-relative path to a project-relative one (null when it lies outside the project). */
export function relToProject(top: string, project: string, p: string): string | null {
  const rel = path.relative(project, path.join(top, p));
  return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel;
}

export const HASH_RE = /^[0-9a-f]{4,40}$/i;
