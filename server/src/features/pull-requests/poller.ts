import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { lockedWhy, skippedWhy } from '../../lib/folderSafety.js';
import { errorInbox } from '../../services/errorInbox.js';
import { runGh, runGit, viewArgs, whereIs, PR_FIELDS, type GhRun, type GitRun } from './gh.js';
import { countChecks, MAX_JSON_BYTES, oneLine, ownBranchPr, parsePrView, summaryLine, type PrInfo } from './parse.js';
import { ciRows, enabledProjects, prPrefix, rowKey, saveCiRows } from './store.js';

/**
 * The Pull request strip's poller. For each project the person turned the strip on for: the branch it is on and its
 * GitHub repository (git, in the sandbox), then `gh pr view --json ...` (no shell, fixed arguments, a time limit). Costs no model
 * tokens. About every 90 seconds; a failure backs the project off (doubling to 15 minutes), and the quiet cases (gh not installed,
 * not signed in, no pull request, no remote) are checked only every 5 minutes and say nothing alarming.
 *
 * Failing checks become Error inbox rows of source `ci`. The row's address is the pull request's page (the same for every run),
 * because the inbox tells errors apart by it; the run's own link goes in the sample text. A row is recorded again only when the
 * failing run is a new one (its link changed), and marked fixed when the check passes, or the pull request is merged or closed.
 */
export type PrStatus = 'waiting' | 'ok' | 'no-pr' | 'no-gh' | 'not-signed-in' | 'no-remote' | 'no-sandbox' | 'detached' | 'no-git' | 'error';

export interface PrState {
  project: string;
  name: string;
  status: PrStatus;
  branch: string | null;
  repo: string | null;
  /** The repository's own default branch when git could say (Open pull request is refused from it). */
  defaultBranch: string | null;
  pr: Omit<PrInfo, 'checks'> | null;
  counts: { passing: number; failing: number; pending: number };
  failing: Array<{ name: string; workflow: string; link: string }>;
  /** One line for the chips and the Changes strip. */
  line: string;
  at: number;
}

export const BASE_MS = 90_000;
export const QUIET_MS = 5 * 60_000;
export const MAX_BACKOFF_MS = 15 * 60_000;
export const TICK_MS = 15_000;
/** At most this many projects are read at the same time. */
export const CONCURRENCY = 3;
/** The least time between two presses of Refresh for one project. */
export const REFRESH_GAP_MS = 10_000;

const MESSAGES: Record<PrStatus, string> = {
  waiting: 'Looking for the pull request…',
  ok: '',
  'no-pr': 'No pull request for this branch yet.',
  'no-gh': 'The GitHub command line (gh) is not installed on this server.',
  'not-signed-in': 'gh is not signed in. Sign in with gh auth login in a terminal.',
  'no-remote': 'This project has no GitHub origin remote.',
  'no-sandbox': 'git cannot be run safely here (the sandbox, bubblewrap, is not installed).',
  detached: 'Not on a branch, so there is no pull request to look for.',
  'no-git': 'git could not be read in this project.',
  error: 'GitHub did not answer; the strip will try again.',
};

/** A good state may stand in for a failed read only when git still says the same branch and repository. */
const keepsPrev = (prev: PrState | undefined, where: { branch: string; repo: string }): boolean =>
  prev?.status === 'ok' && prev.branch === where.branch && prev.repo === where.repo;

const QUIET: ReadonlySet<PrStatus> = new Set(['no-pr', 'no-gh', 'not-signed-in', 'no-remote', 'no-sandbox', 'detached', 'no-git']);

export class PullRequests {
  readonly states = new Map<string, PrState>();
  private due = new Map<string, { at: number; fails: number }>();
  private inflight = new Map<string, Promise<PrState>>();
  private last = new Map<string, number>();
  constructor(private ctx: Ctx, private deps: { gh?: GhRun; git?: GitRun; now?: () => number } = {}) {}
  private now = () => (this.deps.now ?? Date.now)();
  /** Set by the stop function the service gives back: a pass still running does nothing more (no rows, no broadcast). */
  private stopped = false;
  private ticking = false;

  nameOf = (project: string) => path.basename(project);

  blank(project: string, status: PrStatus = 'waiting'): PrState {
    return { project, name: this.nameOf(project), status, branch: null, repo: null, defaultBranch: null, pr: null, counts: { passing: 0, failing: 0, pending: 0 }, failing: [], line: MESSAGES[status], at: this.now() };
  }

  /** The state now, or a blank one (a project nobody has read yet). */
  stateOf(project: string): PrState { return this.states.get(project) ?? this.blank(project); }

  /** The project still passes the folder locks and skipped places on its real path. */
  private allowed(project: string): boolean {
    try { return !lockedWhy(project) && !skippedWhy(project); } catch { return false; }
  }

  refresh(project: string): Promise<PrState> {
    const going = this.inflight.get(project);
    if (going) return going;
    const p = this.read(project).finally(() => { this.inflight.delete(project); });
    this.inflight.set(project, p);
    return p;
  }

  /** The person's Refresh: not more often than REFRESH_GAP_MS; otherwise the state as it is. */
  async refreshNow(project: string): Promise<PrState> {
    const t = this.now();
    if (t - (this.last.get(project) ?? 0) < REFRESH_GAP_MS) return this.stateOf(project);
    this.last.set(project, t);
    return this.refresh(project);
  }

  private async read(project: string): Promise<PrState> {
    const prev = this.states.get(project);
    let next: PrState;
    let failed = false;
    if (!this.allowed(project)) next = this.blank(project, 'no-git');
    else {
      const where = await whereIs(project, this.deps.git ?? runGit);
      if (!where.ok) next = { ...this.blank(project, where.status), line: where.why };
      else {
        const res = await (this.deps.gh ?? runGh)(viewArgs(where.branch, where.repo, PR_FIELDS));
        if (this.stopped || !enabledProjects(this.ctx).includes(project)) return this.stateOf(project); // stopped, or turned off while gh was answering
        if (res.ok && res.stdout.length > MAX_JSON_BYTES) {
          failed = true;
          next = { ...this.blank(project, 'error'), branch: where.branch, repo: where.repo, line: "GitHub's answer for this pull request was too big to read, so it is not shown." };
        } else if (!res.ok) {
          const status: PrStatus = res.kind === 'not-installed' ? 'no-gh' : res.kind === 'not-signed-in' ? 'not-signed-in' : res.kind === 'no-pr' ? 'no-pr' : 'error';
          failed = status === 'error';
          next = { ...this.blank(project, status), branch: where.branch, repo: where.repo, defaultBranch: where.defaultBranch };
          // A state that was fine keeps showing while gh has a bad moment, but only for the same branch of the same repository: after a
          // switch, the old branch's pull request is not this one (Fix failing checks would line up a job for the wrong branch).
          if (failed && keepsPrev(prev, where)) next = { ...prev!, at: this.now() };
        } else {
          const pr = parsePrView(res.stdout);
          if (pr && !ownBranchPr(pr, where.repo, where.branch)) {
            // gh found a pull request, but not one from this repository's own branch (a fork's branch of the same name): not this one.
            next = { ...this.blank(project, 'no-pr'), branch: where.branch, repo: where.repo, defaultBranch: where.defaultBranch, line: 'No pull request from this branch of this repository.' };
          } else if (!pr) { failed = true; next = { ...this.blank(project, 'error'), branch: where.branch, repo: where.repo }; if (keepsPrev(prev, where)) next = { ...prev!, at: this.now() }; }
          else {
            const counts = countChecks(pr.checks);
            const { checks, ...info } = pr;
            next = {
              project, name: this.nameOf(project), status: 'ok', branch: where.branch, repo: where.repo, defaultBranch: where.defaultBranch, pr: info, counts,
              failing: checks.filter((c) => c.state === 'failing').map((c) => ({ name: c.name, workflow: c.workflow, link: c.link })),
              line: summaryLine(pr), at: this.now(),
            };
            this.syncErrors(project, pr);
          }
        }
      }
    }
    if (this.stopped || !enabledProjects(this.ctx).includes(project)) return next; // nothing is kept or announced for a stopped or unwatched project
    const fails = failed ? (this.due.get(project)?.fails ?? 0) + 1 : 0;
    const wait = failed ? Math.min(MAX_BACKOFF_MS, BASE_MS * 2 ** fails) : QUIET.has(next.status) ? QUIET_MS : BASE_MS;
    this.due.set(project, { at: this.now() + wait, fails });
    const changed = !prev || prev.status !== next.status || prev.line !== next.line || prev.branch !== next.branch;
    this.states.set(project, next);
    if (changed) this.ctx.bus.broadcast({ t: 'pull-requests', project });
    return next;
  }

  /**
   * Failing checks → Error inbox rows, kept per project, pull request and check. A new row (or a new count) for each failing run.
   * A row is marked fixed only when that very check is in this read and passing or skipped, or when the pull request is merged or
   * closed; a check that is pending, or absent from the read (a re-run in progress), leaves its row alone. Only the rows of the
   * pull request just read are looked at: another pull request on the project (a branch switched away from) is not settled by it.
   */
  private syncErrors(project: string, pr: PrInfo): void {
    const rows = ciRows(this.ctx);
    const inbox = errorInbox(this.ctx);
    const prefix = prPrefix(project, pr.number);
    const open = pr.state === 'OPEN';
    let dirty = false;
    // Checks are grouped by name first (two jobs can share one): a name fails if any check with it fails, and passes only when every
    // check with it passes or is skipped. A failing name is recorded once, with the first failing check's link in a fixed order, so
    // the same read gives the same row from one pass to the next.
    const groups = new Map<string, { failing: Array<{ workflow: string; link: string }>; unsettled: boolean }>();
    for (const c of pr.checks) {
      const g = groups.get(c.name) ?? { failing: [], unsettled: false };
      if (c.state === 'failing') g.failing.push({ workflow: c.workflow, link: c.link });
      else if (c.state === 'pending') g.unsettled = true;
      groups.set(c.name, g);
    }
    if (open) {
      for (const [name, g] of groups) {
        if (!g.failing.length) continue;
        const first = [...g.failing].sort((x, y) => (x.link < y.link ? -1 : x.link > y.link ? 1 : x.workflow < y.workflow ? -1 : x.workflow > y.workflow ? 1 : 0))[0];
        const key = rowKey(project, pr.number, name);
        const row = rows[key];
        if (row && row.link === first.link) continue;
        const sample = [`Pull request #${pr.number}: ${pr.title}`, `Check: ${first.workflow ? `${first.workflow} / ` : ''}${name}`, first.link ? `Run: ${first.link}` : ''].filter(Boolean).join('\n');
        const r = inbox.record({ source: 'ci', project: this.nameOf(project), level: 'error', message: oneLine(`Check failed: ${name}`, 200), ...(pr.url ? { url: pr.url } : {}), sample });
        rows[key] = { id: r.id, link: first.link };
        dirty = true;
      }
    }
    for (const [key, row] of Object.entries(rows)) {
      if (!key.startsWith(prefix)) continue;
      const g = groups.get(key.slice(prefix.length));
      // Settled only by a name that is in this read with no check failing or running; a closed pull request settles all of its rows.
      if (open && (!g || g.failing.length || g.unsettled)) continue;
      inbox.setStatus(row.id, 'fixed');
      delete rows[key];
      dirty = true;
    }
    if (dirty) saveCiRows(this.ctx, rows);
  }

  /** The strip was turned off for the project: its rows are marked fixed (nothing will settle them any more) and its state forgotten. */
  closeProject(project: string): void {
    const rows = ciRows(this.ctx);
    const inbox = errorInbox(this.ctx);
    let dirty = false;
    for (const [key, row] of Object.entries(rows)) {
      if (!key.startsWith(`${project}\n`)) continue;
      inbox.setStatus(row.id, 'fixed');
      delete rows[key];
      dirty = true;
    }
    if (dirty) saveCiRows(this.ctx, rows);
    this.states.delete(project);
    this.due.delete(project);
  }

  /** One pass: every watched project that is due, three at a time. A pass that is still running makes the next one wait; a stopped one ends. */
  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      const now = this.now();
      const watched = enabledProjects(this.ctx);
      for (const p of [...this.states.keys()]) if (!watched.includes(p)) { this.states.delete(p); this.due.delete(p); }
      const dueNow = watched.filter((project) => { const d = this.due.get(project); return !d || d.at <= now; });
      for (let i = 0; i < dueNow.length && !this.stopped; i += CONCURRENCY) {
        await Promise.all(dueNow.slice(i, i + CONCURRENCY).map((project) => this.refresh(project).catch(() => undefined)));
      }
    } finally { this.ticking = false; }
  }

  start(): () => void {
    this.stopped = false;
    void this.tick();
    const t = setInterval(() => { void this.tick(); }, TICK_MS);
    t.unref();
    return () => { this.stopped = true; clearInterval(t); this.states.clear(); this.due.clear(); };
  }
}

const poller = new WeakMap<Ctx, PullRequests>();
export function pullRequests(ctx: Ctx, deps?: ConstructorParameters<typeof PullRequests>[1]): PullRequests {
  let p = poller.get(ctx);
  if (!p) { p = new PullRequests(ctx, deps); poller.set(ctx, p); }
  return p;
}
export const forgetPullRequests = (ctx: Ctx): void => { poller.delete(ctx); };
export { MESSAGES };
