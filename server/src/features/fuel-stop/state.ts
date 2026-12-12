/**
 * What the Hard fuel stop keeps, in CodeWorks' own database (kv `fuel-stop:state`), never in a project folder (anything
 * in a project can be written by the session the ceiling is meant for). Ceilings are percents of the 5-hour window:
 * an account's ("everything on this account stops at 90%") and a session's ("this session may use 10 points").
 */
export type AccountId = '1' | '2';

export const STATE_KEY = 'fuel-stop:state';
/** The account ceiling when its owner hasn't set one: stop at 90% of the 5-hour window. */
export const DEFAULT_ACCOUNT_CEILING = 90;
/** The most session rules and pause records kept (the oldest go first). */
export const MAX_KEPT = 500;

export interface AccountRule {
  /** Percent of the 5-hour window to stop at, 1 to 100; null: no ceiling on this account. Absent: the default. */
  ceiling: number | null;
  /** Lifted until this time (ms): the ceiling doesn't stop anything, then it is back. */
  liftedUntil?: number;
}

export interface SessionRule {
  /** Percentage points of the 5-hour window this session may use (the account's percent rises that far from the baseline). */
  rise: number;
  account: AccountId;
  /** The account's reading when the ceiling began (taken at the first reading after, when there was none then). */
  baseline?: { percent: number; resetsAt: number };
  liftedUntil?: number;
  setAt: number;
  /**
   * Points this session already used on another account when it moved (a move never gives points back): they count against
   * `rise` on the new account until `until`, when the old account's window is over.
   */
  spent?: { points: number; until: number };
}

/** A session CodeWorks has stopped or held, shown on Needs you until the ceiling is raised or the window resets. */
export interface PausedRec {
  at: number;
  how: 'prompt' | 'turn' | 'queue';
  kind: 'account' | 'session';
  account: AccountId;
  text: string;
}

export interface FuelState {
  v: 1;
  accounts: Partial<Record<AccountId, AccountRule>>;
  sessions: Record<string, SessionRule>;
  paused: Record<string, PausedRec>;
}

export const emptyState = (): FuelState => ({ v: 1, accounts: {}, sessions: {}, paused: {} });

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isAccount = (x: unknown): x is AccountId => x === '1' || x === '2';
const pct = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= 100;
const time = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;
const sid = (x: string) => x.length > 0 && x.length <= 64;

/** The saved value read defensively: anything wrong is left out, never thrown. */
export function parseState(raw: unknown): FuelState {
  const out = emptyState();
  if (!isObj(raw)) return out;
  if (isObj(raw.accounts)) {
    for (const a of ['1', '2'] as const) {
      const r = raw.accounts[a];
      if (!isObj(r) || !(r.ceiling === null || pct(r.ceiling))) continue;
      out.accounts[a] = { ceiling: r.ceiling as number | null, ...(time(r.liftedUntil) ? { liftedUntil: r.liftedUntil } : {}) };
    }
  }
  if (isObj(raw.sessions)) {
    for (const [id, r] of Object.entries(raw.sessions).slice(0, MAX_KEPT)) {
      if (!sid(id) || !isObj(r) || !pct(r.rise) || !isAccount(r.account) || !time(r.setAt)) continue;
      const b = r.baseline;
      const baseline = isObj(b) && typeof b.percent === 'number' && b.percent >= 0 && b.percent <= 100 && time(b.resetsAt) ? { percent: b.percent, resetsAt: b.resetsAt } : undefined;
      const sp = r.spent;
      const spent = isObj(sp) && typeof sp.points === 'number' && sp.points >= 0 && sp.points <= 1000 && time(sp.until) ? { points: sp.points, until: sp.until } : undefined;
      out.sessions[id] = { rise: r.rise, account: r.account, setAt: r.setAt, ...(baseline ? { baseline } : {}), ...(spent ? { spent } : {}), ...(time(r.liftedUntil) ? { liftedUntil: r.liftedUntil } : {}) };
    }
  }
  if (isObj(raw.paused)) {
    for (const [id, r] of Object.entries(raw.paused).slice(0, MAX_KEPT)) {
      if (!sid(id) || !isObj(r) || !time(r.at) || !isAccount(r.account) || typeof r.text !== 'string') continue;
      if (r.how !== 'prompt' && r.how !== 'turn' && r.how !== 'queue') continue;
      if (r.kind !== 'account' && r.kind !== 'session') continue;
      out.paused[id] = { at: r.at, how: r.how, kind: r.kind, account: r.account, text: r.text.slice(0, 300) };
    }
  }
  return out;
}

/** The account's rule now: what was saved, else the default ceiling. */
export function accountRule(s: FuelState, a: AccountId): AccountRule {
  return s.accounts[a] ?? { ceiling: DEFAULT_ACCOUNT_CEILING };
}
