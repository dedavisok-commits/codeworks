import fs from 'node:fs';
import { redactThenCut } from '../../lib/redactCut.js';
import { safeGitFor } from '../../lib/safeGit.js';
import { touchesSecret } from '../../services/stepDetail.js';
import { maskLabel } from '../work-journal/record.js';

/**
 * What changed in the project since the session began: every file that differs from the commit HEAD was at when
 * the session started (committed since or not), how many of them aren't committed yet, the commits made since, and the
 * patch. Git runs through lib/safeGit.ts (no filter, textconv, hook or fsmonitor the project names is run; the diff with
 * --no-ext-diff and --no-textconv), and only on the project's own repository. The patch leaves out .codeworks, hides the
 * changes of any file whose name says it can hold keys, and is masked whole (redactThenCut) before it is cut.
 */

export interface Changes {
  /** Files that differ from the starting commit: path (masked), lines added and removed (null for a binary file or a new file git doesn't track yet). */
  files: Array<{ path: string; add: number | null; del: number | null; untracked?: true }>;
  uncommitted: number;
  commits: Array<{ hash: string; subject: string }>;
  patch: string;
  patchCut: boolean;
  /** Why there is no git part, when there isn't. */
  none?: string;
  /** Where "since the session began" was taken from: the commit HEAD was at when CodeWorks saw the session start, or (for a session from before) commit dates, which can be set back. */
  base?: 'start' | 'dates';
  /** Why there is no patch although there are changes (git failed). */
  patchNote?: string;
}

const PATCH_MAX = 300 * 1024;
const PATCH_READ = 1024 * 1024;
const HIDDEN = '(hidden: a file whose name says it can hold keys or passwords)';
const real = (p: string): string => { try { return fs.realpathSync(p); } catch { return ''; } };

/** The most file names read from git at all (more are left out, and the answer says the patch was cut). */
export const NAMES_MAX = 2000;

/**
 * The names of the changed files, cut to NAMES_MAX first, each checked once: the ones whose changes may be shown (at most
 * `shownMax`), how many are hidden (.codeworks left out of the count), and whether any were left out.
 */
export function checkedNames(raw: string[], shownMax = 500): { shown: string[]; hidden: number; leftOut: boolean } {
  const names = raw.slice(0, NAMES_MAX);
  const isHidden = new Map<string, boolean>();
  for (const n of names) if (!isHidden.has(n)) isHidden.set(n, hiddenPath(n));
  const ok = names.filter((n) => !isHidden.get(n));
  const hidden = names.filter((n) => isHidden.get(n) && !(n === '.codeworks' || n.startsWith('.codeworks/'))).length;
  return { shown: ok.slice(0, shownMax), hidden, leftOut: raw.length > NAMES_MAX || ok.length > shownMax };
}

/** Is a path one whose changes are never shown: .codeworks, or a name that says it can hold keys? */
export const hiddenPath = (p: string) => p === '.codeworks' || p.startsWith('.codeworks/') || touchesSecret(p) || touchesSecret(`./${p}`);

/**
 * A second screen over the patch text (the patch is already built only from files that passed hiddenPath): a section whose
 * header can't be read plainly (git quotes a name with unusual characters) or names a hidden path is hidden whole. Fails
 * closed; split on whole lines only (no pattern over the text).
 */
export function screenPatch(patch: string): string {
  const out: string[] = [];
  let skip = false;
  for (const l of patch.split('\n')) {
    if (l.startsWith('diff --git ')) {
      const head = l.slice(0, 4096);
      const m = head.includes('"') ? null : / b\/(.*)$/.exec(head);
      const p = m ? m[1] : '';
      if (p && (p === '.codeworks' || p.startsWith('.codeworks/'))) { skip = true; continue; }
      skip = !p || hiddenPath(p);
      out.push(skip ? `diff --git (a file)\n${HIDDEN}` : l);
      continue;
    }
    if (!skip) out.push(l);
  }
  return out.join('\n');
}

export async function changesSince(project: string, startedAt: number, startHead?: string): Promise<Changes> {
  const empty: Changes = { files: [], uncommitted: 0, commits: [], patch: '', patchCut: false };
  const git = await safeGitFor(project);
  if (!git) return { ...empty, none: 'This project has no git repository, so its changes can\'t be shown.' };
  const top = real((await git(['rev-parse', '--show-toplevel'])).stdout.trim());
  if (!top || top !== real(project)) return { ...empty, none: 'This project is inside a bigger git repository, so its changes are not shown.' };
  const since = String(Math.floor(startedAt / 1000));
  const HASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
  // The commit HEAD was at when CodeWorks saw the session start; for an older session, the last commit dated before it.
  const known = !!startHead && HASH.test(startHead) && (await git(['cat-file', '-e', `${startHead}^{commit}`])).code === 0;
  const from: 'start' | 'dates' = known ? 'start' : 'dates';
  const byDate = known ? null : await git(['rev-list', '-1', `--before=@${since}`, 'HEAD']);
  let base = known ? startHead as string : byDate && byDate.code === 0 ? byDate.stdout.trim() : '';
  if (!HASH.test(base)) base = (await git(['hash-object', '-t', 'tree', '/dev/null'])).stdout.trim();
  const common = ['--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules'];
  const num = await git(['diff', ...common, '--numstat', '-z', base]);
  const parts = num.stdout.split('\0', NAMES_MAX * 3);
  const files: Changes['files'] = [];
  for (let i = 0; i < parts.length && files.length < 500; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(parts[i].slice(0, 8192));
    if (!m) continue;
    let p = m[3];
    if (p === '') { p = parts[i + 2] ?? ''; i += 2; }
    if (!p || p === '.codeworks' || p.startsWith('.codeworks/')) continue;
    files.push({ path: hiddenPath(p) ? HIDDEN : maskLabel(p, 300), add: m[1] === '-' ? null : Number(m[1]), del: m[2] === '-' ? null : Number(m[2]) });
  }
  // -z: names raw, never quoted; a rename's second entry is its old name.
  const st = (await git(['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules'])).stdout.split('\0', NAMES_MAX * 2);
  const entries: Array<{ xy: string; path: string }> = [];
  for (let i = 0; i < st.length; i++) {
    const e = st[i];
    if (e.length < 4) continue;
    entries.push({ xy: e.slice(0, 2), path: e.slice(3, 4096) });
    if (e[0] === 'R' || e[0] === 'C') i++;
  }
  const mine = entries.filter((e) => !(e.path === '.codeworks' || e.path.startsWith('.codeworks/')));
  const uncommitted = mine.length;
  // New files git doesn't track yet are changes too: listed by name (no patch).
  for (const e of mine) {
    if (e.xy !== '??' || files.length >= 500) continue;
    files.push({ path: hiddenPath(e.path) ? HIDDEN : maskLabel(e.path, 300), add: null, del: null, untracked: true });
  }
  const log = from === 'start' && base !== '' ? await git(['log', '-n', '50', '--no-show-signature', '--format=%H%x1f%s', `${base}..HEAD`])
    : await git(['log', `--since=@${since}`, '-n', '50', '--no-show-signature', '--format=%H%x1f%s', 'HEAD']);
  const commits = log.code === 0 ? log.stdout.split('\n').filter(Boolean).map((l) => { const [h, s] = l.split('\x1f'); return { hash: h.slice(0, 40), subject: maskLabel(s ?? '', 200) }; }) : [];
  // The patch is built only from the files that pass the check, named raw (-z: never quoted) and given after "--" (the
  // hardened prefix makes every path literal); the hidden ones are listed by a placeholder.
  const nameOut = await git(['diff', ...common, '--name-only', '-z', base]);
  const checked = checkedNames(nameOut.stdout.split('\0', NAMES_MAX + 1).filter(Boolean));
  const shown = checked.shown;
  const hiddenCount = checked.hidden;
  const p = shown.length ? await git(['diff', ...common, base, '--', ...shown]) : { stdout: '', code: 0 };
  if (nameOut.code !== 0 || p.code !== 0) return { files, uncommitted, commits, patch: '', patchCut: false, base: from, patchNote: "The patch isn't available: git couldn't make it." };
  // Cut to whole lines at the read limit before anything reads it, then screened, then masked whole and cut.
  let text = p.stdout + (hiddenCount ? `\n${HIDDEN} (${hiddenCount} file${hiddenCount === 1 ? '' : 's'})\n` : '');
  let cut = false;
  if (text.length > PATCH_READ) { text = text.slice(0, Math.max(0, text.lastIndexOf('\n', PATCH_READ))); cut = true; }
  const masked = redactThenCut(screenPatch(text), PATCH_MAX, { mark: '[… the rest of the patch is left out]' });
  return { files, uncommitted, commits, patch: masked.text, patchCut: cut || masked.cut || checked.leftOut, base: from };
}
