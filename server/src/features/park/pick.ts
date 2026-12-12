import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { folderMates } from '../../services/folderMates.js';
import { gitStr, parseStatus } from '../../services/gitops.js';
import { isDesk } from '../../services/idleHolds.js';
import { scanRootsOf } from '../../services/projects.js';
import { handoffHold } from '../../services/upNext.js';

/** A session Park will ask: with what the sheet shows before the owner presses. */
export interface Candidate {
  id: string; label: string; project: string; folder: string; status: SessionView['status'];
  /** A git repository, how many files changed (read only), and whether the commit request is safe to make. */
  repo: boolean; changed: number | null; commit: boolean; commitWhy: string | null;
  /** Other sessions running in the same folder. */
  mates: string[];
}
/** A session Park leaves alone, and why. Desks and test sessions are not listed at all. */
export interface Left { id: string; label: string; project: string; why: 'other-box' | 'helper' | 'needs-you' | 'handed-off' | 'asleep' | 'parked' | 'background'; text: string }
export interface Picked { ask: Candidate[]; leave: Left[] }

export const LEFT_TEXT: Record<Left['why'], string> = {
  'other-box': 'It runs on another box, which CodeWorks does not park from here (not covered).',
  helper: 'A Claude session opened it as a helper; helpers close by themselves when they finish.',
  'needs-you': 'It is waiting for your answer, so a request would never reach it. Answer it first (Needs you).',
  'handed-off': 'A handoff is under way in it, or waiting for you (written but not cleared yet).',
  asleep: 'It is asleep: its conversation is saved and nothing is running.',
  parked: 'It is already parked.',
  background: 'Background work is running in it (a subagent, a background command or a scheduled wake-up); parking could cut it off.',
};

export const WORKING_FOLDER_CAP = 40;
export const NOT_CHECKED_TEXT = `Git was not checked for this one (it is read for the first ${WORKING_FOLDER_CAP} sessions only), so only a handoff is asked for.`;

/** Git ran but failed or ran out of time: the folder's facts are unknown, which is not the same as "not a git repository". */
export const NOT_READ_TEXT = "CodeWorks could not read this folder's git state (git failed or took too long), so only a handoff is asked for.";

/** The folder a git status runs in: only a real folder inside what CodeWorks started the session in. */
async function gitFacts(folder: string): Promise<{ repo: boolean; changed: number | null; unread?: true }> {
  if (!path.isAbsolute(folder)) return { repo: false, changed: null };
  try {
    if (!(await gitStr(folder, ['rev-parse', '--show-toplevel'])).trim()) return { repo: false, changed: null };
  } catch (e) {
    // git killed for time or output is a failed read, not an answer; any other refusal means no repository here.
    const x = e as { killed?: boolean; code?: unknown };
    return x.killed || x.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? { repo: false, changed: null, unread: true } : { repo: false, changed: null };
  }
  try {
    return { repo: true, changed: parseStatus(await gitStr(folder, ['status', '--porcelain=v1', '-z', '-b'])).files.length };
  } catch { return { repo: false, changed: null, unread: true }; }
}

/**
 * Which sessions Park would ask and which it leaves alone. Rules, in this order: desks (always-on background sessions), test
 * sessions and ended sessions are never listed; hidden ones only with `showHidden`; then the reasons to leave one alone.
 * `parked`: ids already in the park list. `gitCap`: how many sessions git is read for (tests set a small one).
 */
export async function pickSessions(ctx: Ctx, o: { showHidden?: boolean; parked?: ReadonlySet<string>; git?: boolean; gitCap?: number } = {}): Promise<Picked> {
  const all = ctx.sessions.list();
  const now = Date.now();
  const roots = scanRootsOf(ctx.settings.get());
  const ask: Candidate[] = [];
  const leave: Left[] = [];
  const label = (v: SessionView) => ctx.sessions.nameOf(v.id) ?? v.name ?? v.tmux ?? v.id.slice(0, 8);
  for (const v of all) {
    if (v.test || isDesk(ctx, v)) continue;
    if (v.hidden && !o.showHidden) continue;
    const running = (!!v.tmux && v.status !== 'done') || !!v.asleep;
    if (!running) continue;
    const left = (why: Left['why']) => leave.push({ id: v.id, label: label(v), project: v.project, why, text: LEFT_TEXT[why] });
    if (v.host) { left('other-box'); continue; }
    if (v.asleep) { left('asleep'); continue; }
    if (o.parked?.has(v.id)) { left('parked'); continue; }
    if (ctx.sessions.starterOf(v.id)) { left('helper'); continue; }
    if (v.source !== 'codeworks') continue; // not started by CodeWorks: nothing of ours to ask it through
    if (v.status === 'needs_input' || v.needs) { left('needs-you'); continue; }
    if (ctx.sessions.backgroundWork(v.id).length) { left('background'); continue; } // as Restart and Sleep do
    if (handoffHold(v.handoff, now)) { left('handed-off'); continue; }
    const folder = ctx.sessions.resumeOptionsOf(v.id)?.project ?? v.cwd;
    const withGit = o.git !== false; // the counts on Home skip git and the folder scan: they are for the sheet, a person's request
    const mates = !withGit ? [] : folderMates({ db: ctx.db, sessions: all, roots, cwd: folder, except: [v.id] }).mates.filter((m) => !m.host).map((m) => m.name ?? m.tmux ?? m.id.slice(0, 8));
    // Past the cap git is not run: the folder's facts are unknown, which is not the same as "not a git repository".
    const checked = withGit && ask.length < (o.gitCap ?? WORKING_FOLDER_CAP);
    const { unread, ...git } = checked ? await gitFacts(folder) : { repo: false, changed: null, unread: undefined };
    const commit = git.repo && mates.length === 0;
    ask.push({
      id: v.id, label: label(v), project: v.project, folder, status: v.status, ...git, commit, mates,
      commitWhy: commit || !withGit ? null : !checked ? NOT_CHECKED_TEXT : unread ? NOT_READ_TEXT : !git.repo ? 'The folder is not a git repository, so only a handoff is asked for.' : 'Another session works in this folder, so switching branches would change its files; only a handoff is asked for.',
    });
  }
  return { ask, leave };
}
