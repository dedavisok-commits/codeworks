import { accounts, type AccountId, type LoginState } from './accounts.js';
import type { LimitWindow } from './accountLimits.js';

/**
 * Which Claude account new sessions start on. kv 'defaultAccount' is '1', '2' or 'room'; `preferred` is the account
 * that choice means right now, and is what a start without an account, and every start page's first pick, uses.
 */
export type DefaultAccount = AccountId | 'room';
export const isDefaultAccount = (x: unknown): x is DefaultAccount => x === '1' || x === '2' || x === 'room';
export const readDefaultAccount = (kv: { get<T>(k: string, d: T): T }): DefaultAccount => {
  const v = kv.get<unknown>('defaultAccount', '1');
  return isDefaultAccount(v) ? v : '1';
};

/** How full an account is: the higher of its 5-hour and weekly percentages; null while it has no reading. */
export function usedPercent(l: { fiveHour: LimitWindow; week: LimitWindow } | null | undefined): number | null {
  if (!l) return null;
  const p = [l.fiveHour?.percent, l.week?.percent].filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return p.length ? Math.max(...p) : null;
}

export interface ChoiceDeps {
  kv: { get<T>(k: string, d: T): T };
  limits: (id: AccountId) => { fiveHour: LimitWindow; week: LimitWindow } | null;
  login: (id: AccountId) => Promise<LoginState>;
  /** Whether claude2 exists on this box (tests replace it). */
  hasSecond?: () => boolean;
}

/**
 * The account the default resolves to now. A signed-out claude2 is never preferred; when Main is signed out and claude2
 * isn't, claude2 is. "Room left": between two signed-in accounts, the one whose higher percentage is lower; a tie or a
 * missing reading on either side falls back to Main, so a guess is never made from half the numbers.
 */
export async function preferredAccount(d: ChoiceDeps): Promise<AccountId> {
  const choice = readDefaultAccount(d.kv);
  const hasSecond = (d.hasSecond ?? (() => accounts().length > 1))();
  if (!hasSecond) return '1';
  const second = (await d.login('2')).loggedIn;
  if (choice === '2') return second ? '2' : '1';
  // Main, as before this setting: unless Main is signed out and claude2 isn't (the start pages always did that).
  if (choice === '1') return second && !(await d.login('1')).loggedIn ? '2' : '1';
  // 'room'
  if (!second) return '1';
  const main = (await d.login('1')).loggedIn;
  if (!main) return '2';
  const a = usedPercent(d.limits('1'));
  const b = usedPercent(d.limits('2'));
  if (a === null || b === null) return '1';
  return b < a ? '2' : '1';
}
