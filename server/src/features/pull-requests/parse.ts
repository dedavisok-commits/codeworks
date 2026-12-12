/**
 * Pull request and checks strip: reading what `gh pr view --json ...` says. Pure and unit-tested against saved gh output.
 * Everything comes from outside (a repository's checks and comments are written by other people), so every string is cut to one
 * short line, links are kept only when they are https, and a field of the wrong type is left out rather than guessed.
 *
 * Note: `gh pr checks --json` does not exist in the gh that Ubuntu ships (2.46), so the checks come from `gh pr view --json
 * statusCheckRollup`, which holds both check runs (conclusion/status) and older commit statuses (state).
 */

export const MAX_JSON_BYTES = 768 * 1024;
export const MAX_CHECKS = 100;

export type CheckState = 'passing' | 'failing' | 'pending' | 'skipped';
export interface CheckRun { name: string; workflow: string; state: CheckState; link: string }
export type Decision = '' | 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED';
export interface PrInfo {
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  reviewDecision: Decision;
  /** The branch the pull request is from, and whether it is from a fork: a read is trusted only when it is this repository's own branch. */
  headRefName: string;
  /** True unless gh said false: a missing field is taken as a fork's (fail shut). */
  isCrossRepository: boolean;
  /** The login of the account that owns the repository the pull request is from (headRepositoryOwner); '' when gh didn't say. */
  headOwner: string;
  checks: CheckRun[];
}

/**
 * Is this pull request the one from this repository's own branch? gh finds a pull request for a plain branch name among every head of
 * that name (a fork's too), so each part is checked, failing shut: not from a fork (gh must say so), from exactly this branch, and from a
 * repository owned by this repository's owner (`repo` is owner/name).
 */
export function ownBranchPr(pr: Pick<PrInfo, 'isCrossRepository' | 'headRefName' | 'headOwner'>, repo: string, branch: string): boolean {
  const owner = repo.split('/')[0] ?? '';
  return !pr.isCrossRepository && pr.headRefName === branch && !!owner && pr.headOwner.toLowerCase() === owner.toLowerCase();
}

/** One short plain line from any value. */
export function oneLine(v: unknown, max = 200): string {
  if (typeof v !== 'string') return '';
  const flat = v.slice(0, max * 4).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}\u2026` : flat;
}

/** A link that may go into a job's text: github.com over https only. */
export const githubLink = (v: unknown): string => { const l = safeLink(v); return l.startsWith('https://github.com/') ? l : ''; };

/** A link worth keeping: https, no login in it, a plain length. */
export function safeLink(v: unknown): string {
  if (typeof v !== 'string' || v.length > 500) return '';
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : ''; } catch { return ''; }
}

const obj = (x: unknown): Record<string, unknown> | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null);

/** One entry of statusCheckRollup. */
export function parseCheck(x: unknown): CheckRun | null {
  const c = obj(x);
  if (!c) return null;
  if (c.__typename === 'StatusContext' || (typeof c.context === 'string' && c.name === undefined)) {
    const name = oneLine(c.context, 120);
    if (!name) return null;
    const s = typeof c.state === 'string' ? c.state.toUpperCase() : '';
    const state: CheckState = s === 'SUCCESS' ? 'passing' : s === 'FAILURE' || s === 'ERROR' ? 'failing' : 'pending';
    return { name, workflow: '', state, link: safeLink(c.targetUrl) };
  }
  const name = oneLine(c.name, 120);
  if (!name) return null;
  const status = typeof c.status === 'string' ? c.status.toUpperCase() : '';
  const concl = typeof c.conclusion === 'string' ? c.conclusion.toUpperCase() : '';
  let state: CheckState;
  if (status && status !== 'COMPLETED') state = 'pending';
  else if (concl === 'SUCCESS' || concl === 'NEUTRAL') state = 'passing';
  else if (concl === 'SKIPPED') state = 'skipped';
  else if (['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(concl)) state = 'failing';
  else state = 'pending';
  return { name, workflow: oneLine(c.workflowName, 120), state, link: safeLink(c.detailsUrl) };
}

/** `gh pr view --json number,title,url,state,isDraft,reviewDecision,statusCheckRollup` → PrInfo; null when it isn't that. */
export function parsePrView(text: string): PrInfo | null {
  if (typeof text !== 'string' || text.length > MAX_JSON_BYTES) return null;
  let j: unknown;
  try { j = JSON.parse(text); } catch { return null; }
  const p = obj(j);
  if (!p || typeof p.number !== 'number' || !Number.isInteger(p.number) || p.number < 1) return null;
  const state = p.state === 'OPEN' || p.state === 'CLOSED' || p.state === 'MERGED' ? p.state : null;
  if (!state) return null;
  const rd = p.reviewDecision === 'APPROVED' || p.reviewDecision === 'CHANGES_REQUESTED' || p.reviewDecision === 'REVIEW_REQUIRED' ? p.reviewDecision : '';
  const roll = Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup.slice(0, MAX_CHECKS) : [];
  return {
    number: p.number, title: oneLine(p.title, 160), url: safeLink(p.url), state, isDraft: p.isDraft === true, reviewDecision: rd, headRefName: oneLine(p.headRefName, 200), isCrossRepository: p.isCrossRepository !== false,
    headOwner: oneLine(obj(p.headRepositoryOwner)?.login, 100),
    checks: roll.map(parseCheck).filter((c): c is CheckRun => !!c),
  };
}

export function countChecks(checks: CheckRun[]): { passing: number; failing: number; pending: number } {
  const n = { passing: 0, failing: 0, pending: 0 };
  for (const c of checks) if (c.state !== 'skipped') n[c.state]++;
  return n;
}

const REVIEW_WORDS: Record<Decision, string> = { '': '', APPROVED: 'approved', CHANGES_REQUESTED: 'changes requested', REVIEW_REQUIRED: 'review needed' };

/** "PR #12 · checks passing · review needed" */
export function summaryLine(pr: PrInfo): string {
  const parts = [`PR #${pr.number}`];
  if (pr.state === 'MERGED') return `${parts[0]} merged`;
  if (pr.state === 'CLOSED') return `${parts[0]} closed`;
  if (pr.isDraft) parts.push('draft');
  const n = countChecks(pr.checks);
  if (n.failing) parts.push(`${n.failing} check${n.failing === 1 ? '' : 's'} failing`);
  else if (n.pending) parts.push(`${n.pending} check${n.pending === 1 ? '' : 's'} running`);
  else if (n.passing) parts.push('checks passing');
  else parts.push('no checks');
  if (REVIEW_WORDS[pr.reviewDecision]) parts.push(REVIEW_WORDS[pr.reviewDecision]);
  return parts.join(' · ');
}

export type GhKind = 'not-installed' | 'not-signed-in' | 'no-pr' | 'error';

/** What a failed gh run means, from its exit code and what it printed. Quiet kinds are not errors. `code` 8 is "checks pending" and not a failure. */
export function classifyGhFailure(code: number | string | null | undefined, stderr: string): GhKind {
  if (code === 'ENOENT') return 'not-installed';
  const s = String(stderr ?? '').slice(0, 4000);
  if (/no pull requests? found|could not find any pull requests?/i.test(s)) return 'no-pr';
  if (/gh auth login|not logged in|authentication required|HTTP 401|bad credentials|GH_TOKEN/i.test(s) || code === 4) return 'not-signed-in';
  return 'error';
}

/** "owner/repo" from an origin address on github.com (https or ssh form); null for any other host or shape. */
export function repoOf(remote: string): string | null {
  const t = String(remote ?? '').trim().slice(0, 500);
  const m = /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})(?:\.git)?\/?$/i.exec(t);
  if (!m) return null;
  const [, owner, name] = m;
  if (owner === '.' || owner === '..' || name === '.' || name === '..') return null;
  return `${owner}/${name.replace(/\.git$/, '')}`;
}

/** A branch name safe to pass as a gh argument (never a flag, no spaces or shell words). */
export const BRANCH_OK = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/;
/** Digits only is refused too: gh would take it for a pull request number, not a branch. */
export const branchOk = (b: unknown): b is string => typeof b === 'string' && BRANCH_OK.test(b) && !/^\d+$/.test(b) && !b.includes('..') && !b.endsWith('/') && !b.endsWith('.lock');

/** Comment authors whose text may be handed to a session: the repository's owner, members and collaborators; never an App or a bot. */
export const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
export interface Remark { who: string; kind: 'comment' | 'review'; at: string; body: string }

/** Trusted remarks (newest last) and how many others were left out. Fails closed: a missing or unknown association is not trusted. */
export function trustedRemarks(text: string, max = 15): { remarks: Remark[]; left: number } {
  let j: unknown;
  try { j = JSON.parse(String(text).slice(0, MAX_JSON_BYTES)); } catch { return { remarks: [], left: 0 }; }
  const p = obj(j);
  const out: Remark[] = [];
  let left = 0;
  const take = (arr: unknown, kind: Remark['kind']) => {
    for (const x of (Array.isArray(arr) ? arr.slice(-200) : [])) {
      const c = obj(x);
      if (!c) continue;
      const body = typeof c.body === 'string' ? c.body.trim() : '';
      if (!body) continue;
      const a = obj(c.author);
      const login = typeof a?.login === 'string' ? a.login : '';
      const bot = !login || /\[bot\]$/i.test(login) || a?.is_bot === true || a?.type === 'Bot' || a?.__typename === 'Bot';
      const assoc = typeof c.authorAssociation === 'string' ? c.authorAssociation.toUpperCase() : '';
      if (bot || !TRUSTED.has(assoc)) { left++; continue; }
      out.push({ who: oneLine(login, 60), kind, at: oneLine(c.createdAt ?? c.submittedAt, 40), body });
    }
  };
  take(p?.comments, 'comment');
  take(p?.reviews, 'review');
  out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { remarks: out.slice(-max), left };
}
