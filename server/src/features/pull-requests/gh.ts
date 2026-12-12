import { execFile } from 'node:child_process';
import { runCommand } from '../../lib/commandRunner.js';
import { SAFE_GIT } from '../../services/projects.js';
import { branchOk, classifyGhFailure, repoOf, type GhKind } from './parse.js';

/**
 * Running gh and git for the Pull request strip.
 *
 * gh: `execFile`, no shell, fixed arguments, a time limit, an output cap, and no terminal prompts or update notices. It is run in
 * the root folder with `--repo owner/name`, never inside the project, so a project's own git settings (a program named in its
 * .git/config) can never run through gh. It is NOT run in the command runner's sandbox: gh needs the network and the person's own
 * gh sign-in (~/.config/gh), which the sandbox takes away. Only the environment names below are passed on.
 * git (the branch and the origin address): through the command runner, bubblewrap required, with SAFE_GIT's neutralising settings.
 */
export type GhResult = { ok: true; stdout: string } | { ok: false; kind: GhKind; message: string };
export type GhRun = (args: string[]) => Promise<GhResult>;
export type GitRun = (cwd: string, args: string[]) => Promise<{ ok: true; out: string } | { ok: false; why: string }>;

const GH_ENV_KEEP = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'all_proxy', 'SSL_CERT_FILE'];
export function ghEnv(from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of GH_ENV_KEEP) { const v = from[k]; if (typeof v === 'string') env[k] = v; }
  return { ...env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1', GH_SPINNER_DISABLED: '1', GH_PAGER: 'cat', NO_COLOR: '1', CI: '1' };
}

export const GH_TIMEOUT_MS = 25_000;

export const runGh: GhRun = (args) => new Promise((resolve) => {
  execFile('gh', args, { cwd: '/', env: ghEnv(), timeout: GH_TIMEOUT_MS, maxBuffer: 1024 * 1024, shell: false, windowsHide: true }, (err, stdout, stderr) => {
    if (!err) { resolve({ ok: true, stdout: String(stdout) }); return; }
    const e = err as NodeJS.ErrnoException & { killed?: boolean };
    const raw = e.code as unknown;
    const code: string | number | null = raw === 'ENOENT' ? 'ENOENT' : typeof raw === 'number' ? raw : null;
    const kind = classifyGhFailure(code, String(stderr || e.message));
    // gh prints checks as pending with exit code 8; `pr view` itself doesn't, but a non-error output is still usable.
    if (code === 8 && String(stdout).trim()) { resolve({ ok: true, stdout: String(stdout) }); return; }
    resolve({ ok: false, kind, message: e.killed ? 'gh did not answer in time.' : kind === 'error' ? String(stderr || e.message).replace(/\s+/g, ' ').slice(0, 200) : kind });
  });
});

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** git in the sandbox, bubblewrap required, in the project's real folder. */
export const runGit: GitRun = async (cwd, args) => {
  try {
    const r = await runCommand({ command: ['git', ...SAFE_GIT, ...args].map(q).join(' ') + ' 2>/dev/null', cwd, timeoutMs: 10_000, maxOutputBytes: 4096, sandbox: 'require', env: { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' } });
    if (r.spawnError) return { ok: false, why: r.spawnError };
    return r.ok ? { ok: true, out: r.output.trim() } : { ok: false, why: 'git could not answer.' };
  } catch (e) { return { ok: false, why: (e as Error).message }; }
};

export type Where = { ok: true; branch: string; repo: string; defaultBranch: string | null } | { ok: false; status: 'no-remote' | 'no-sandbox' | 'detached' | 'no-git'; why: string };

/** The branch a project is on and the GitHub repository its `origin` names. */
export async function whereIs(project: string, git: GitRun = runGit): Promise<Where> {
  const b = await git(project, ['branch', '--show-current']);
  if (!b.ok) return { ok: false, status: /bubblewrap|sandbox/i.test(b.why) ? 'no-sandbox' : 'no-git', why: b.why };
  if (!branchOk(b.out)) return { ok: false, status: 'detached', why: b.out ? 'This branch name is not one the strip will pass to gh.' : 'Not on a branch (a detached head), so there is no pull request to look for.' };
  const r = await git(project, ['remote', 'get-url', 'origin']);
  if (!r.ok || !r.out) return { ok: false, status: 'no-remote', why: 'This project has no origin remote.' };
  const repo = repoOf(r.out);
  if (!repo) return { ok: false, status: 'no-remote', why: 'The origin remote is not on github.com (only GitHub is read for now).' };
  // Fetch and push addresses must name the same repository (a different push address could send work somewhere else).
  const pushed = await git(project, ['remote', 'get-url', '--push', 'origin']);
  if (pushed.ok && pushed.out && repoOf(pushed.out)?.toLowerCase() !== repo.toLowerCase()) return { ok: false, status: 'no-remote', why: "origin's fetch and push addresses name different repositories, so the strip will not look or open anything." };
  const head = await git(project, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  const defaultBranch = head.ok && /^origin\/[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/.test(head.out) ? head.out.slice('origin/'.length) : null;
  return { ok: true, branch: b.out, repo, defaultBranch };
}

export const PR_FIELDS = 'number,title,url,state,isDraft,reviewDecision,headRefName,headRepositoryOwner,isCrossRepository,statusCheckRollup';
/** What a read by number checks again before its remarks are used: that it is still the same pull request, from this repository's branch. */
export const SAME_PR_FIELDS = 'number,state,headRefName,headRepositoryOwner,isCrossRepository';
export const viewArgs = (branch: string, repo: string, fields: string): string[] => ['pr', 'view', branch, '--repo', repo, '--json', fields];
