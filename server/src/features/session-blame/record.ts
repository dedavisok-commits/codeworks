import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import type { CwEvent } from '../../lib/events.js';
import { profile } from '../../profile/index.js';
import { launchFolder } from '../../services/bridgeCaller.js';
import { topLevel } from '../../services/gitops.js';
import { safeGitFor } from '../../lib/safeGit.js';
import { isAutomaticFolder } from '../../services/lastUsed.js';
import { dropCutLine, maskLabel, maskText, stepLabel } from '../work-journal/record.js';
import { journalProject } from '../work-journal/service.js';
import { ENTRIES, capMoments, saveMoment } from '../work-journal/store.js';

/**
 * Session blame's recorder: when a session's own Bash step prints a git commit line ("[branch abc1234] message"),
 * a short, masked copy of that moment goes into the saved-moments store (the work journal's table, `wanted_by` =
 * 'session-blame', features/work-journal/store.ts): the commit's full hash, its branch and message, the prompt that opened
 * the turn and the last few step labels before it. Copied at the time, since CodeWorks' event log is pruned after 30 days and
 * Claude Code deletes its own logs; kept 180 days.
 *
 * The link is exact: the commit line came out of that session's own commit-making git step, and git confirms it (the hash
 * resolves, its subject is the printed message, its committer time is inside the turn), so a commit line merely printed
 * (git log's output, a quoted message) is never taken for one. A commit made at a plain terminal, by a hook or outside
 * CodeWorks has no such step and stays "no session known". Git runs through lib/safeGit.ts. Nothing is kept for sessions on other boxes, hidden
 * sessions, automatic sessions nobody types in, folders outside a project, or folders the work journal's own gate
 * (journalProject) doesn't accept. Every text is
 * masked whole (redact, line by line) before it is cut. Only the recorder writes here: no route lets a session save a link.
 */

export const OWNER = 'session-blame';
/** How long a saved moment is kept. */
export const KEEP_DAYS = 180;
/** Step labels kept from just before the commit. */
const STEPS_KEPT = 5;
/** Events looked back over for the prompt that opened the turn. */
const LOOK_BACK = 400;
const COMMIT_LINE = /^\[(detached HEAD|[^\]\s]+)(?: \(root-commit\))? ([0-9a-f]{7,40})\] (.*)$/;
/** A git command that makes commits (not git log, show or anything that only prints one). */
const MAKES_COMMITS = /(^|[\s;&|(])git\b[^\n;&|]*?\s(commit|merge|cherry-pick|revert|rebase|am|pull)(\s|$)/;
/** The most saved moments one project keeps; past it, its oldest go. */
export const MAX_PER_PROJECT = 20_000;
/** A commit counts as this turn's when git says it was made between the turn's prompt and the step, give or take this (git keeps whole seconds). */
const TURN_SLACK_MS = 2000;

export interface BlameDetail {
  hash: string;
  branch: string;
  /** The commit's author time (git keeps it through an amend, a rebase or a squash's first commit). */
  authorAt?: number;
  /** The prompt that opened the turn, masked, and when it was sent. */
  prompt: string;
  promptAt: number | null;
  /** The last step labels before the commit (the commit's own step last), masked. */
  steps: string[];
  mode?: string;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const realOr = (p: string) => { try { return fs.realpathSync(p); } catch { return ''; } };
const inside = (p: string, root: string) => p === root || p.startsWith(root + path.sep);

/** The project a session's event belongs to, or null (not recorded). The same exclusions as the work journal's recorder. */
export function blameProject(ctx: Ctx, e: CwEvent): string | null {
  if (e.host || !e.session_id) return null;
  const v = ctx.sessions.get(e.session_id);
  if (v && (v.hidden || ctx.sessions.isHidden(v))) return null;
  const prefix = profile().automaticSessionPrefix;
  const name = ctx.sessions.nameOf(e.session_id) ?? v?.name ?? '';
  if (prefix && name.startsWith(prefix)) return null;
  const payload = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as { cwd?: unknown };
  const dir = (v ? launchFolder(v) || v.cwd : '') || str(payload.cwd);
  if (!dir || isAutomaticFolder(dir)) return null;
  return journalProject(ctx, dir);
}

/** The commit lines a git command printed: branch, short hash, message. */
export function commitLinesOf(stdout: string): Array<{ branch: string; short: string; message: string }> {
  const out: Array<{ branch: string; short: string; message: string }> = [];
  for (const l of dropCutLine(stdout).split('\n')) { const m = COMMIT_LINE.exec(l); if (m) out.push({ branch: m[1], short: m[2], message: m[3] }); }
  return out;
}

/** The prompt that opened the turn and the last step labels before event `id`, from CodeWorks' own event log (masked). */
export function turnBefore(ctx: Ctx, sessionId: string, id: number): { prompt: string; promptAt: number | null; steps: string[]; mode?: string } {
  const rows = ctx.db.prepare('SELECT ts, kind, payload FROM events WHERE session_id = ? AND id <= ? ORDER BY id DESC LIMIT ?').all(sessionId, id, LOOK_BACK) as Array<{ ts: number; kind: string; payload: string }>;
  const steps: string[] = [];
  for (const r of rows) {
    let p: Record<string, unknown> = {};
    try { p = JSON.parse(r.payload) as Record<string, unknown>; } catch { /* not JSON */ }
    if (r.kind === 'prompt') {
      const prompt = str(p.prompt);
      if (!prompt.trim() || prompt.startsWith('<task-notification>')) continue;
      return { prompt: maskText(prompt, 1500), promptAt: r.ts, steps: steps.reverse(), ...(str(p.permission_mode) ? { mode: str(p.permission_mode) } : {}) };
    }
    if ((r.kind === 'post_tool_use' || r.kind === 'tool_failure') && steps.length < STEPS_KEPT && str(p.tool_name)) {
      const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
      steps.push(stepLabel(str(p.tool_name), input, str(p.cwd)));
    }
  }
  return { prompt: '', promptAt: null, steps: steps.reverse() };
}

/** Is this commit already saved for this project? */
const saved = (ctx: Ctx, project: string, hash: string) =>
  !!ctx.db.prepare(`SELECT 1 FROM ${ENTRIES} WHERE wanted_by = ? AND project = ? AND kind = 'commit' AND json_extract(detail, '$.hash') = ? LIMIT 1`).get(OWNER, project, hash);

/**
 * Save the commits one event shows, if any. Returns how many were saved. Only a commit-making git command counts; a printed
 * commit line (git log's or show's output, a quoted message) is saved only when git itself confirms it: the hash resolves to
 * a commit, its subject is the printed message, and its committer time falls inside this turn. `isStopped`: the feature was
 * turned off meanwhile (checked again just before saving).
 */
export async function recordCommits(ctx: Ctx, e: CwEvent, isStopped: () => boolean = () => false): Promise<number> {
  if (e.kind !== 'post_tool_use') return 0;
  const p = (e.payload && typeof e.payload === 'object' ? e.payload : {}) as Record<string, unknown>;
  if (str(p.tool_name) !== 'Bash') return 0;
  const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
  if (!MAKES_COMMITS.test(str(input.command))) return 0;
  const res = (p.tool_response && typeof p.tool_response === 'object' ? p.tool_response : {}) as Record<string, unknown>;
  const lines = commitLinesOf(str(res.stdout));
  if (!lines.length) return 0;
  const project = blameProject(ctx, e);
  if (!project) return 0;
  // Where the command ran: its real folder must be the project or inside it before git runs.
  const ran = realOr(str(p.cwd) || project);
  if (!ran || !inside(ran, project)) return 0;
  const top = await topLevel(ran);
  const realTop = top ? realOr(top) : '';
  if (!realTop || !inside(realTop, project)) return 0;
  const git = await safeGitFor(realTop);
  if (!git) return 0;
  const turn = turnBefore(ctx, e.session_id, e.id);
  const from = (turn.promptAt ?? e.ts - 3_600_000) - TURN_SLACK_MS;
  const to = e.ts + TURN_SLACK_MS;
  let n = 0;
  for (const c of lines) {
    const rp = await git(['rev-parse', '--verify', '--quiet', `${c.short}^{commit}`]);
    const hash = rp.stdout.trim();
    if (rp.code !== 0 || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(hash)) continue;
    const info = await git(['log', '-1', '--no-show-signature', '--format=%s%x1f%ct%x1f%at', hash]);
    const [subject, ct, at] = info.stdout.replace(/\n$/, '').split('\x1f');
    const committed = Number(ct) * 1000;
    if (info.code !== 0 || subject !== c.message || !Number.isFinite(committed) || committed < from || committed > to) continue;
    if (saved(ctx, project, hash)) continue;
    const detail: Record<string, unknown> = {
      hash, branch: maskLabel(c.branch, 80), prompt: turn.prompt, promptAt: turn.promptAt, steps: turn.steps,
      ...(Number.isFinite(Number(at)) ? { authorAt: Number(at) * 1000 } : {}), ...(turn.mode ? { mode: maskLabel(turn.mode, 40) } : {}),
    } satisfies BlameDetail as unknown as Record<string, unknown>;
    const text = maskLabel(c.message, 200);
    if (isStopped()) return n;
    saveMoment(ctx.db, OWNER, { project, session: e.session_id, ts: e.ts, kind: 'commit', text, detail });
    n++;
  }
  if (n) await capMoments(ctx.db, OWNER, project, MAX_PER_PROJECT);
  return n;
}

/** The recorder's work still under way (tests wait for it with blameIdle). */
const pending = new Set<Promise<unknown>>();
export async function blameIdle(): Promise<void> { while (pending.size) await Promise.all([...pending]); }

/** The service: listens while on; the function it returns stops it. Never disturbs the event's own handling. */
export function startBlame(ctx: Ctx): () => void {
  let stopped = false;
  const listener = (e: CwEvent) => {
    if (stopped || e.kind !== 'post_tool_use') return;
    const job = recordCommits(ctx, e, () => stopped).catch((err: Error) => { console.error(`CodeWorks session blame: a commit wasn't saved: ${err.message}`); });
    pending.add(job);
    void job.finally(() => pending.delete(job));
  };
  ctx.bus.on('event', listener);
  return () => { stopped = true; ctx.bus.off('event', listener); };
}
