import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from '../../ctx.js';
import { boardProblem, readBoard } from '../../lib/planFile.js';
import { isTestFolder } from '../../lib/testRuns.js';
import { readPlain } from '../../services/waiting.js';
import { tokenUsage, type TokenUsage } from '../../services/tokenUsage.js';
import { settingsNow } from './settings.js';

/**
 * The Portfolio board's rows: one per project, from what CodeWorks already keeps (the project scanner's reading of the
 * plan file, STATUS.md and git, which refreshes every 30 s), the project's Plan board file (a cheap read, cached by its time), the
 * token slots, and the sessions' last events. No git call and no transcript read happens per request. CodeWorks' own
 * test folder is not a row at all (counted in `leftOut`, never named), checked on its path and its
 * real path before anything in it is read, as Home's Needs you list does. Plain files stay the truth: nothing is stored.
 */
export const DAY = 86_400_000;
export const MAX_BOARD_BYTES = 256 * 1024;

export interface PortfolioRow {
  name: string;
  path: string;
  /** STATUS.md's phase, or null (never invented). */
  phase: string | null;
  /** Unticked steps in PLAN.md (null: the project has no plan file). */
  openSteps: number | null;
  /** Cards in the Plan board's Planned and Building columns (null: no board file, or it is unreadable). */
  planned: number | null;
  building: number | null;
  /** Why the board isn't counted ('none': no file; 'unreadable'), else null. */
  boardNote: 'none' | 'unreadable' | null;
  /** The last commit's time, or null (not a git repository, or no commit). It is the commit's time, not a release date. */
  lastCommit: number | null;
  /** The newest of: folder change, last commit, plan or board file change, a session's last event. null: nothing known. */
  lastActivity: number | null;
  /** New tokens (input, cache writes, output) in the last 7 days, this box's logs only. Not a share of the plan's limit. */
  weekTokens: number;
  sessions: number;
  /** Nothing for more than `quietDays` days (false when no activity is known: unknown is not quiet). */
  quiet: boolean;
}
export interface Portfolio { rows: PortfolioRow[]; leftOut: number; quietDays: number; at: number; note: string }

export const NOTE = 'Read from each project\'s own files and git, never typed in. "Last commit" is a commit\'s time, not a release date. "Tokens this week" are new tokens (input, cache writes and output) from the last 7 days, not a share of your plan\'s limit and not money. Projects the test folder keeps out are not listed.';

interface Scanned { name: string; path: string; phase?: string; plan?: { file: string; done: number; total: number }; lastCommit?: { ts: number }; lastActivity?: number }

export class PortfolioBoard {
  /** Tests swap it. */
  usage: TokenUsage = tokenUsage;
  clock: () => number = Date.now;
  private boards = new Map<string, { mtimeMs: number; planned: number; building: number; bad: boolean }>();
  constructor(private ctx: Ctx) {}

  private boardOf(real: string): { planned: number | null; building: number | null; mtimeMs: number | null; note: PortfolioRow['boardNote'] } {
    const file = path.join(real, '.codeworks', 'plan', 'board.md');
    let st: fs.Stats;
    try { st = fs.lstatSync(file); } catch { this.boards.delete(real); return { planned: null, building: null, mtimeMs: null, note: 'none' }; }
    if (!st.isFile()) return { planned: null, building: null, mtimeMs: null, note: 'unreadable' };
    const have = this.boards.get(real);
    if (have && have.mtimeMs === st.mtimeMs) return have.bad ? { planned: null, building: null, mtimeMs: st.mtimeMs, note: 'unreadable' } : { planned: have.planned, building: have.building, mtimeMs: st.mtimeMs, note: null };
    const r = readPlain(file, MAX_BOARD_BYTES, real);
    if (!r) { this.boards.set(real, { mtimeMs: st.mtimeMs, planned: 0, building: 0, bad: true }); return { planned: null, building: null, mtimeMs: st.mtimeMs, note: 'unreadable' }; }
    try {
      if (boardProblem(r.text)) throw new Error('not a board');
      const b = readBoard(r.text);
      this.boards.set(real, { mtimeMs: r.mtimeMs, planned: b.planned.length, building: b.building.length, bad: false });
      return { planned: b.planned.length, building: b.building.length, mtimeMs: r.mtimeMs, note: null };
    } catch {
      this.boards.set(real, { mtimeMs: r.mtimeMs, planned: 0, building: 0, bad: true });
      return { planned: null, building: null, mtimeMs: r.mtimeMs, note: 'unreadable' };
    }
  }

  async build(now = this.clock()): Promise<Portfolio> {
    const quietDays = settingsNow(this.ctx).quietDays;
    const projects = (this.ctx.snapshot.projects ?? []) as Scanned[];
    const kept: Array<{ p: Scanned; real: string }> = [];
    const outPaths: string[] = [];
    let leftOut = 0;
    for (const p of projects) {
      if (!p || typeof p.path !== 'string' || typeof p.name !== 'string') continue;
      // Checked before anything in the folder is read.
      if (isTestFolder(p.path)) { leftOut++; outPaths.push(p.path); continue; }
      let real: string;
      try { real = fs.realpathSync(p.path); } catch { continue; }
      if (isTestFolder(real)) { leftOut++; outPaths.push(p.path, real); continue; }
      kept.push({ p, real });
    }
    // Left-out folders are passed too, so a left-out project nested in a kept one takes its own numbers (and they are dropped), never the outer row's.
    const week = await this.usage.weekByProject([...kept.map((k) => k.p.path), ...outPaths], now);
    const sessions = this.ctx.sessions.list().filter((v) => !v.host);
    const rows: PortfolioRow[] = kept.map(({ p, real }) => {
      const board = this.boardOf(real);
      let planMtime = 0;
      if (p.plan?.file && !p.plan.file.includes('..') && !path.isAbsolute(p.plan.file)) { try { planMtime = fs.lstatSync(path.join(real, p.plan.file)).mtimeMs; } catch { /* gone */ } }
      const mine = sessions.filter((v) => typeof v.cwd === 'string' && (v.cwd === p.path || v.cwd.startsWith(`${p.path}/`)));
      const times = [p.lastActivity ?? 0, p.lastCommit?.ts ?? 0, board.mtimeMs ?? 0, planMtime, ...mine.map((v) => v.lastEventAt ?? 0)].filter((t) => Number.isFinite(t) && t > 0);
      const lastActivity = times.length ? Math.max(...times) : null;
      const phase = typeof p.phase === 'string' && p.phase.trim() ? p.phase.trim().slice(0, 120) : null;
      return {
        name: p.name, path: p.path, phase,
        openSteps: p.plan ? Math.max(0, p.plan.total - p.plan.done) : null,
        planned: board.planned, building: board.building, boardNote: board.note,
        lastCommit: p.lastCommit?.ts ?? null, lastActivity,
        weekTokens: week.get(p.path) ?? 0,
        sessions: mine.filter((v) => v.status !== 'done' && v.status !== 'failed').length,
        quiet: lastActivity !== null && now - lastActivity > quietDays * DAY,
      };
    });
    rows.sort((a, b) => a.name.localeCompare(b.name));
    return { rows, leftOut, quietDays, at: now, note: NOTE };
  }
}

const made = new WeakMap<Ctx, PortfolioBoard>();
export const boardFor = (ctx: Ctx): PortfolioBoard => { let b = made.get(ctx); if (!b) { b = new PortfolioBoard(ctx); made.set(ctx, b); } return b; };
