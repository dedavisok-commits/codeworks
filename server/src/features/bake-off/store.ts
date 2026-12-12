import crypto from 'node:crypto';
import path from 'node:path';
import type { KV } from '../../lib/db.js';

/**
 * The Bake-off's record, kept in CodeWorks' own store (kv `bakeoffs`), never in the project: a lane's
 * session can edit its own copy, never its own score. One bake-off: one task, tried in two or three own copies,
 * each with its own model, effort and optional extra line, all from one base commit; the judge command's result per lane is
 * CodeWorks' own run, never a session's claim.
 */

export interface JudgeResult {
  /** 'pass' (exit 0), 'fail' (it ran and failed), 'not-run' (could not start: why). */
  state: 'pass' | 'fail' | 'not-run';
  exitCode: number | null;
  timedOut: boolean;
  /** What the output says beyond the exit code: a test summary that passed, a build error. */
  reading: 'tests passed' | 'build failed' | null;
  /** The last lines of output, masked then cut. */
  tail: string;
  durationMs: number;
  at: number;
  /** The command it ran (as the person typed it). */
  command: string;
  sandboxed: boolean;
  why?: string;
  /** The copy's HEAD commit when it ran ('' when unknown): a later commit makes this result stale. */
  head?: string;
}
export interface Lane {
  /** The own copy's folder and name. */
  copy: string;
  name: string;
  branch: string;
  /** CodeWorks' session id and tmux name of the lane's session. */
  sessionId: string;
  tmux: string;
  model: string;
  effort: string;
  /** The extra line added to the task for this lane, or ''. */
  note: string;
  judge?: JudgeResult;
  /** The person chose to keep this copy after the bake-off (it stays; nothing more is done). */
  kept?: boolean;
}
export interface BakeOff {
  id: string;
  project: string;
  task: string;
  /** The commit every lane started from. */
  base: string;
  lanes: Lane[];
  /** The judge command as typed when the bake-off started (the project's remembered one at that moment), or null. */
  judge: string | null;
  at: number;
  /** The account every lane started on. */
  account?: '1' | '2';
  /** The copy that was landed (merged into the project), and when. */
  landed?: { copy: string; at: number; commit?: string; into: string };
}

export const KV_KEY = 'bakeoffs';
export const JUDGE_KEY = 'bakeoff:judge';
/** Bake-offs kept per project (the oldest go first). */
export const MAX_KEPT = 30;
/** Bake-offs kept in all (the oldest go first). */
export const MAX_ALL = 200;

export const newId = () => crypto.randomBytes(6).toString('hex');
const isRecord = (x: unknown): x is BakeOff => {
  const b = x as Record<string, unknown>;
  return !!b && typeof b === 'object' && typeof b.id === 'string' && /^[0-9a-f]{12}$/.test(b.id) && typeof b.project === 'string' && path.isAbsolute(b.project)
    && typeof b.task === 'string' && Array.isArray(b.lanes) && typeof b.at === 'number';
};
export function all(kv: KV): BakeOff[] {
  const raw = kv.get<unknown[]>(KV_KEY, []);
  return (Array.isArray(raw) ? raw : []).filter(isRecord);
}
export const ofProject = (kv: KV, project: string): BakeOff[] => all(kv).filter((b) => b.project === project).sort((a, b) => b.at - a.at);
export const byId = (kv: KV, id: unknown): BakeOff | undefined => (typeof id === 'string' ? all(kv).find((b) => b.id === id) : undefined);
export function put(kv: KV, b: BakeOff): void {
  const rest = all(kv).filter((x) => x.id !== b.id);
  const mine = [b, ...rest.filter((x) => x.project === b.project).sort((x, y) => y.at - x.at)].slice(0, MAX_KEPT);
  kv.set(KV_KEY, [...rest.filter((x) => x.project !== b.project), ...mine].sort((x, y) => y.at - x.at).slice(0, MAX_ALL));
}
export function eraseProject(kv: KV, project: string): void {
  kv.set(KV_KEY, all(kv).filter((b) => b.project !== project));
  const j = kv.get<Record<string, string>>(JUDGE_KEY, {});
  if (j && typeof j === 'object' && project in j) { const { [project]: _gone, ...rest } = j; kv.set(JUDGE_KEY, rest); }
}

/** The judge command remembered for a project (the last one the person typed), or null. */
export function judgeOf(kv: KV, project: string): string | null {
  const j = kv.get<Record<string, unknown>>(JUDGE_KEY, {});
  const v = j && typeof j === 'object' ? j[project] : undefined;
  return typeof v === 'string' && v ? v : null;
}
export function rememberJudge(kv: KV, project: string, command: string | null): void {
  const j = { ...(kv.get<Record<string, string>>(JUDGE_KEY, {}) ?? {}) };
  if (command) j[project] = command; else delete j[project];
  kv.set(JUDGE_KEY, j);
}
