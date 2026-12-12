import type { Ctx } from '../ctx.js';
import { accounts, loginState, type AccountId } from './accounts.js';
import { usageReport, type UsageReport } from './usageReport.js';

/**
 * The 5-hour and weekly usage windows of each Claude account (the top bar's fuel gauge). A reading comes from the bridge
 * mod (live, from the session's own account) or, when no session of an account has reported lately, from that account's
 * own /usage report (the idle fallback below). Main's reading stays in `snapshot.limits` and kv 'limits' (the older
 * pages and Up next read it); claude2's is in `snapshot.limitsByAccount['2']` and kv 'limits:2'.
 */
export type LimitWindow = { percent: number; resetsAt: string } | null;
export type Limits = { at: number; fiveHour: LimitWindow; week: LimitWindow; source?: 'mod' | 'usage' };
type Credits = { since: number; windows: string[]; until: number };

const limitsKey = (a: AccountId) => (a === '2' ? 'limits:2' : 'limits');
const creditsKey = (a: AccountId) => (a === '2' ? 'credits:2' : 'credits');
/** How old a reading may be before the idle fallback asks /usage instead. */
export const STALE_MS = 10 * 60_000;

/** The last reading of `account`'s windows, or null. Main's is `snapshot.limits` (older code and tests set it directly). */
export function limitsOf(ctx: Pick<Ctx, 'snapshot'>, account: AccountId = '1'): Limits | null {
  if (account === '2') return ((ctx.snapshot.limitsByAccount as Partial<Record<AccountId, Limits | null>> | undefined)?.['2'] ?? null);
  return ((ctx.snapshot.limits as Limits | null | undefined) ?? (ctx.snapshot.limitsByAccount as Partial<Record<AccountId, Limits | null>> | undefined)?.['1'] ?? null);
}

/** The single place a reading lands: remembered, stored, shown (WebSocket), and usage credits counted from it. */
export function setLimits(ctx: Ctx, account: AccountId, l: Limits) {
  const by = ((ctx.snapshot.limitsByAccount as Partial<Record<AccountId, Limits | null>> | undefined) ??= {});
  by[account] = l;
  if (account === '1') ctx.snapshot.limits = l;
  ctx.kv.set(limitsKey(account), l); // survives a CodeWorks restart
  noteCredits(ctx, l, Date.now(), account);
  if (account === '1') ctx.bus.broadcast({ t: 'limits', limits: l }); // older pages know only Main
  ctx.bus.broadcast({ t: 'accountLimits', account, limits: l });
}

/** When CodeWorks (re)starts: each account's last reading comes back, so a restart doesn't blank the meters. */
export function restoreAccountLimits(ctx: Ctx) {
  const by: Partial<Record<AccountId, Limits | null>> = {};
  for (const a of ['1', '2'] as const) {
    const l = ctx.kv.get<Limits | null>(limitsKey(a), null);
    by[a] = l;
    if (l && !ctx.kv.get(creditsKey(a), null)) noteCredits(ctx, l, l.at ?? Date.now(), a);
  }
  ctx.snapshot.limitsByAccount = by;
  ctx.snapshot.limits = by['1'] ?? null;
}

/**
 * Past a plan limit, Claude Code keeps going on the owner's purchased usage credits. Remember when that started (the
 * first reading at 100% for a window) so the menu bar can say "using usage credits since…" until the window resets.
 * Kept per account (kv 'credits' for Main, 'credits:2' for claude2).
 */
export function noteCredits(ctx: Pick<Ctx, 'kv'>, l: { fiveHour: LimitWindow; week: LimitWindow }, now = Date.now(), account: AccountId = '1') {
  const key = creditsKey(account);
  const maxed = (['fiveHour', 'week'] as const).filter((k) => (l[k]?.percent ?? 0) >= 100 && Date.parse(l[k]?.resetsAt ?? '') > now);
  const prev = ctx.kv.get<Credits | null>(key, null);
  // A fresh reading with no window at 100% ends it at once (a plan upgrade or an early reset), not at the old reset time.
  if (!maxed.length) { if (prev) ctx.kv.set(key, null); return; }
  const until = Math.max(...maxed.map((k) => Date.parse(l[k]!.resetsAt)));
  const still = prev && prev.until > Date.now();
  ctx.kv.set(key, { since: still ? prev!.since : now, windows: maxed, until });
}

/** A /usage report as readings: "Current session" is the 5-hour window, "Current week (all models)" the weekly one. */
export function reportToLimits(r: UsageReport, now = Date.now()): Limits | null {
  const pick = (start: string): LimitWindow => {
    const w = r.windows.find((x) => x.label.toLowerCase().startsWith(start));
    return w ? { percent: w.percent, resetsAt: w.resetsAt ?? '' } : null;
  };
  const fiveHour = pick('current session');
  const week = pick('current week (all models)');
  if (!fiveHour && !week) return null;
  // A used-up window whose reset time couldn't be read is no reading at all: stored with no reset, it would end usage
  // credits and Up next's wait for the reset as if the window had come back.
  if ([fiveHour, week].some((w) => w && w.percent >= 100 && !w.resetsAt)) return null;
  return { at: now, fiveHour, week, source: 'usage' };
}

export interface AccountLimitsPollerOptions {
  /** Run /usage on an account (tests replace it). */
  run?: (account: AccountId) => Promise<UsageReport | null>;
  /** Whether an account is signed in (tests replace it). */
  signedIn?: (account: AccountId) => Promise<boolean>;
  /** Which accounts exist on this box (tests replace it). */
  accountIds?: () => AccountId[];
  now?: () => number;
  intervalMs?: number;
  firstMs?: number;
}

/**
 * Idle fallback: every 5 minutes (and 20 s after start), for each signed-in account whose last reading is older than 10
 * minutes (or missing), read its own /usage report and take the windows from it. A failed or empty report changes
 * nothing, and a live reading from the bridge mod that is newer than 10 minutes is never replaced. Returns `{ stop, tick }`.
 */
export function startAccountLimitsPoller(ctx: Ctx, o: AccountLimitsPollerOptions = {}) {
  const run = o.run ?? ((a: AccountId) => usageReport(true, 'claude', a));
  const signedIn = o.signedIn ?? (async (a: AccountId) => (await loginState(a)).loggedIn);
  const ids = o.accountIds ?? (() => accounts().map((a) => a.id));
  const now = o.now ?? Date.now;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const a of ids()) {
        try {
          const last = limitsOf(ctx, a);
          if (last && now() - last.at < STALE_MS) continue;
          if (!(await signedIn(a))) continue;
          const l = reportToLimits((await run(a)) ?? { text: '', windows: [], contributors: [], fetchedAt: 0 }, now());
          if (!l) continue;
          // A live reading may have landed while the report ran.
          const again = limitsOf(ctx, a);
          if (again && again.source !== 'usage' && now() - again.at < STALE_MS) continue;
          setLimits(ctx, a, l);
        } catch { /* this account's turn is skipped; the next tick tries again */ }
      }
    } finally { busy = false; }
  };
  const first = setTimeout(() => void tick(), o.firstMs ?? 20_000);
  const every = setInterval(() => void tick(), o.intervalMs ?? 5 * 60_000);
  first.unref(); every.unref();
  return { tick, stop: () => { clearTimeout(first); clearInterval(every); } };
}
