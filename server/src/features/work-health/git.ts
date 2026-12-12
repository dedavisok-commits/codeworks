import { gitStr } from '../../services/gitops.js';
import { keepFrom } from './store.js';

/**
 * Work health's two git readings of rework: a commit whose message starts "Revert", and a file edited again in a commit
 * within a day of the commit that last changed it. Read live from the project's git when asked (and remembered for FIVE_MIN); the
 * commit messages are looked at for the word Revert only and nothing from them is kept. Each definition can be wrong, and the
 * window says what it counted and lists the items.
 */

export interface GitItem { at: number; sha: string; /** reedits only: the file */ file?: string }
export interface GitSignals { reverts: GitItem[]; reedits: GitItem[]; commits: number; capped: boolean }

export const MAX_COMMITS = 3000;
export const DAY_MS = 86_400_000;
const FIVE_MIN = 5 * 60_000;
const cache = new Map<string, { at: number; value: GitSignals | null }>();
export function resetGitCache(): void { cache.clear(); }

/** From `git log --name-only --format=...` text (commits newest first): the reverts and the re-edits. Pure. */
export function parseLog(text: string, maxCommits = MAX_COMMITS): GitSignals {
  const commits: Array<{ sha: string; at: number; subject: string; files: string[] }> = [];
  for (const block of text.split('\x1e')) {
    if (!block.trim()) continue;
    const [head, ...rest] = block.split('\n');
    const [sha, ct, subject] = head.split('\x1f');
    const at = Number(ct) * 1000;
    if (!/^[0-9a-f]{7,64}$/.test(sha ?? '') || !Number.isFinite(at)) continue;
    commits.push({ sha, at, subject: subject ?? '', files: rest.map((l) => l.trim()).filter(Boolean) });
  }
  const reverts: GitItem[] = [];
  for (const c of commits) if (c.subject.startsWith('Revert')) reverts.push({ at: c.at, sha: c.sha.slice(0, 7) });
  // Oldest first, so each commit meets the one that last changed the file before it.
  const lastTouch = new Map<string, number>();
  const reedits: GitItem[] = [];
  for (const c of [...commits].reverse().sort((a, b) => a.at - b.at)) { // git prints newest first; equal times keep git's order
    for (const f of new Set(c.files)) {
      const prev = lastTouch.get(f);
      if (prev !== undefined && c.at - prev <= DAY_MS) reedits.push({ at: c.at, sha: c.sha.slice(0, 7), file: f.slice(0, 160) });
      lastTouch.set(f, c.at);
    }
  }
  return { reverts, reedits, commits: commits.length, capped: commits.length >= maxCommits };
}

/** The project's git readings, or null when it is not a git repository (or git could not be read). */
export async function gitSignals(project: string, now = Date.now()): Promise<GitSignals | null> {
  const c = cache.get(project);
  if (c && now - c.at < FIVE_MIN) return c.value;
  let value: GitSignals | null;
  try {
    const out = await gitStr(project, ['log', `--since=${Math.floor(keepFrom(now) / 1000)}`, '--no-merges', `-n`, String(MAX_COMMITS), '--name-only', '--format=%x1e%H%x1f%ct%x1f%s']);
    value = parseLog(out);
  } catch { value = null; }
  cache.set(project, { at: now, value });
  return value;
}
