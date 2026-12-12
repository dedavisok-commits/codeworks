import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { claudeInventory } from '../../services/commands.js';
import { claudeVersionCached } from '../../services/claudeVersion.js';
import { contextGauge } from '../../services/contextGauge.js';
import { sessionTools } from '../../services/sessionTools.js';
import { boxOfView } from '../../services/remote/sessionBox.js';
import { handsOffOf, slugOf } from '../../services/tempSpace.js';
import { transcriptFor } from '../../services/transcripts.js';
import { tokenUsage, type TokenUsage } from '../../services/tokenUsage.js';
import { cacheRow, contextRows, ranked, selfStartedRow, useRows, DAY, type WhereRow } from './rows.js';

/**
 * Gathers one session's figures from what CodeWorks already keeps (the /context rows from the bridge mod, the session's own
 * transcript through sessionTools, the 5-minute token slots, the recorded prompts) and hands them to the checkers in rows.ts.
 * Reads the session's own transcript only for one session's list (transcripts.ts transcriptFor, read in bounded chunks by the scanner); the all-sessions list never reads a transcript. Nothing is stored; rows are worked out when asked.
 */
export interface Inventory { plugins: Array<{ name: string }> }
export interface WhereReport {
  sessionId: string;
  rows: WhereRow[];
  /** Claude Code's version the figures were read under (null when not known yet). */
  version: string | null;
  note: string;
  /** Why some rows are missing, in words (a session on another box, no /context reading yet, ...). */
  limits: string[];
  at: number;
}
export interface AllRow { sessionId: string; project: string; hidden: boolean; tokens: number; top: WhereRow[] }

export const ALL_MAX = 30;
export const NOTE = 'All figures are approximate and advisory. Shares can overlap, so they may add up to more than 100%. Nothing here runs by itself: a fix is a command to read and copy.';

export class UsageWhere {
  /** Tests swap these; the real ones are the defaults. */
  usage: TokenUsage = tokenUsage;
  inventoryOf: (cwd: string) => Promise<Inventory | null> = (cwd) => claudeInventory(cwd).catch(() => null);
  constructor(private ctx: Ctx) {}

  /** Only the times of a session's events of one kind (never their text). */
  private times(id: string, kind: string): number[] {
    return this.ctx.events.query({ session: id, kind, limit: 2000 }).map((e) => e.ts);
  }

  /**
   * One session's rows. `light` (the all-sessions list): no transcript read and no plugin list, only the context, cache and
   * self-started rows, which come from figures already in memory.
   */
  async report(v: SessionView, light = false, now = Date.now()): Promise<WhereReport> {
    const limits: string[] = [];
    const rows: WhereRow[] = [];
    const box = boxOfView(v);
    const crows = box ? null : contextGauge(this.ctx).breakdown(v.id)?.rows ?? null;
    if (box) {
      limits.push('No rows for a session on another box: its rules, connectors and plugins are on that box, and its tokens are not counted here.');
      return { sessionId: v.id, rows: [], version: claudeVersionCached(), note: NOTE, limits, at: now };
    }
    if (!crows) limits.push("No /context reading for this session yet (it comes from the CodeWorks bridge after a turn), so the rules and connector size rows are missing.");
    rows.push(...contextRows(crows));
    if (!light) {
      const file = transcriptFor(this.ctx, v.id);
      if (!file) limits.push('This session has no transcript yet, so which connectors and plugins it used is not known.');
      else {
        const proj = ((this.ctx.snapshot.projects ?? []) as Array<{ path: string }>).find((p) => v.cwd === p.path || v.cwd.startsWith(p.path + '/'));
        const dir = proj?.path ?? v.cwd;
        const report = sessionTools.report(file, dir, v.account);
        const inventory = light ? null : await this.inventoryOf(dir);
        if (!light && !inventory) limits.push("Claude Code's plugin list could not be read, so unused plugins are not listed.");
        rows.push(...useRows({ servers: report.servers, skillsUsed: report.skillsUsed, agentsUsed: report.agentsUsed, builtinUsed: report.builtinUsed, inventory, contextRows: crows }));
      }
    }
    const slots = await this.usage.slotsOfSession(v.id);
    const cache = cacheRow(slots, now);
    if (cache) rows.push(cache);
    const self = selfStartedRow(slots, this.times(v.id, 'prompt'), this.times(v.id, 'stop'), now);
    if (self) rows.push(self);
    return { sessionId: v.id, rows: ranked(rows), version: claudeVersionCached(), note: NOTE, limits, at: now };
  }

  /**
   * Every session running on this box that CodeWorks started, biggest first by new tokens in the last 24 hours. Desks and tests are
   * left out, and so are hidden sessions unless `hidden` (Show hidden is on): they go before the cut to ALL_MAX, so hidden ones never
   * crowd the shown ones out. `more` counts the sessions past the cut.
   */
  async all(now = Date.now(), hidden = false): Promise<{ sessions: AllRow[]; more: number; version: string | null; note: string; at: number }> {
    const by = await this.usage.newTokensBySessionSince(now - DAY);
    const picked: Array<{ v: SessionView; tokens: number }> = [];
    for (const v of this.ctx.sessions.list()) {
      if (boxOfView(v)) continue;
      if (handsOffOf(v, v.id, slugOf(v.cwd || ''), this.ctx.sessions)) continue;
      if (v.hidden && !hidden) continue;
      const tokens = by.get(v.id) ?? 0;
      if (tokens > 0) picked.push({ v, tokens });
    }
    picked.sort((a, b) => b.tokens - a.tokens || a.v.id.localeCompare(b.v.id));
    const out: AllRow[] = [];
    for (const { v, tokens } of picked.slice(0, ALL_MAX)) {
      await new Promise((r) => setImmediate(r)); // let the server breathe between sessions
      let top: WhereRow[] = [];
      try { top = (await this.report(v, true, now)).rows.slice(0, 3); } catch { /* the line still shows its tokens */ }
      out.push({ sessionId: v.id, project: v.project, hidden: !!v.hidden, tokens, top });
    }
    return { sessions: out, more: Math.max(0, picked.length - ALL_MAX), version: claudeVersionCached(), note: NOTE, at: now };
  }
}

const made = new WeakMap<Ctx, UsageWhere>();
export const whereFor = (ctx: Ctx): UsageWhere => { let w = made.get(ctx); if (!w) { w = new UsageWhere(ctx); made.set(ctx, w); } return w; };
