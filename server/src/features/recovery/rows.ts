import fs from 'node:fs';
import type { Ctx } from '../../ctx.js';
import type { SessionView } from '../../lib/state.js';
import { accountById, accounts } from '../../services/accounts.js';
import { limitsOf, type Limits } from '../../services/accountLimits.js';
import { isDesk } from '../../services/idleHolds.js';
import { parseUptime } from '../../services/system.js';
import { transcriptFor } from '../../services/transcripts.js';
import { sizeOf } from './tail.js';

/** One session in the Recovery list: what is known of it, nothing guessed ("unknown" where the status was not kept). */
export interface Row {
  id: string;
  label: string;
  project: string;
  folder: string;
  lastActiveAt: number;
  lostAt: number;
  /** What it was doing when it was lost: working, needs_input, idle, failed or unknown. */
  was: string;
  bytes: number | null;
  /** Tokens its first request would send again, from its last reply; null when the file doesn't say. */
  tokens: number | null;
  account: '1' | '2';
  /** A Claude session opened it as a helper: listed, never ticked by Resume all. */
  helper: boolean;
  /** Its conversation file is gone: it can't be resumed. */
  noConversation: boolean;
  /** Other sessions running in the same folder now (their names). */
  folderBusy: string[];
}

export interface Listing {
  rows: Row[];
  /** When this server started (a reboot), and why the sessions are thought lost. */
  bootAt: number | null;
  cause: 'reboot' | 'tmux';
  /** Each Claude account's use now, with the name the owner gave it: its 5-hour window, else its weekly one, else null. */
  usage: Array<{ id: '1' | '2'; name: string; window: '5-hour' | 'weekly' | null; percent: number | null }>;
  totalTokens: number;
  /** Rows whose size is known (their tokens are in the total). */
  counted: number;
}

/** A reboot is a loss within this long after the server started. */
const BOOT_WINDOW_MS = 20 * 60_000;

export function bootAtNow(read: () => string = () => fs.readFileSync('/proc/uptime', 'utf8')): number | null {
  try { const up = parseUptime(read()); return up > 0 ? Date.now() - up * 1000 : null; } catch { return null; }
}

export function listing(ctx: Ctx, o: { showHidden?: boolean; bootAt?: number | null } = {}): Listing {
  const all = ctx.sessions.list();
  const running = all.filter((v) => v.tmux && v.status !== 'done');
  const rows: Row[] = [];
  for (const v of all) {
    if (!v.lost || v.tmux || v.host) continue; // other boxes keep their own tmux
    if (v.hidden && !o.showHidden) continue;
    if (isDesk(ctx, v)) continue; // always-on background sessions are never listed or resumed from here
    const file = transcriptFor(ctx, v.id);
    const size = file ? sizeOf(file) : null;
    const folder = ctx.sessions.resumeOptionsOf(v.id)?.project ?? v.cwd;
    rows.push({
      id: v.id, label: ctx.sessions.nameOf(v.id) ?? v.name ?? v.id.slice(0, 8), project: v.project, folder,
      lastActiveAt: v.lastEventAt, lostAt: v.lost.at, was: wasOf(v.lost.was), bytes: size?.bytes ?? null, tokens: size?.tokens ?? null,
      account: v.account === '2' ? '2' : '1', helper: !!ctx.sessions.starterOf(v.id), noConversation: !file,
      folderBusy: running.filter((r) => r.id !== v.id && (r.cwd === folder)).map((r) => ctx.sessions.nameOf(r.id) ?? r.tmux ?? r.id.slice(0, 8)),
    });
  }
  rows.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  const bootAt = o.bootAt === undefined ? bootAtNow() : o.bootAt;
  const newest = rows.reduce((m, r) => Math.max(m, r.lostAt), 0);
  const known = rows.filter((r) => r.tokens !== null && !r.noConversation);
  return {
    rows, bootAt,
    cause: bootAt !== null && newest >= bootAt && newest - bootAt < BOOT_WINDOW_MS ? 'reboot' : 'tmux',
    usage: usageNow(ctx),
    totalTokens: known.reduce((s, r) => s + (r.tokens ?? 0), 0), counted: known.length,
  };
}

const WAS = new Set(['working', 'needs_input', 'idle', 'failed']);
function wasOf(s: SessionView['status'] | string | undefined): string { return typeof s === 'string' && WAS.has(s) ? s : 'unknown'; }

/** A reading's window, unless it has already reset (its percent is then last window's, not what is left now). */
function liveWindow(w: { percent?: number; resetsAt?: string | number } | null | undefined, now: number): number | null {
  if (!w || typeof w.percent !== 'number') return null;
  const at = typeof w.resetsAt === 'string' ? Date.parse(w.resetsAt) : typeof w.resetsAt === 'number' ? w.resetsAt : NaN;
  return Number.isFinite(at) && at <= now ? null : Math.round(w.percent);
}

/** The accounts this server has (the second only when it exists), each with its current 5-hour use, else its weekly use, else nothing. */
export function usageNow(ctx: Ctx, now = Date.now()): Listing['usage'] {
  const ids = accounts().map((a) => a.id).filter((i): i is '1' | '2' => i === '1' || i === '2');
  return (ids.length ? ids : (['1'] as const)).map((id) => {
    const l = limitsOf(ctx, id) as Limits | null;
    const five = liveWindow(l?.fiveHour as never, now);
    const week = five === null ? liveWindow(l?.week as never, now) : null;
    return { id, name: accountById(id).name, window: five !== null ? '5-hour' as const : week !== null ? 'weekly' as const : null, percent: five ?? week };
  });
}
