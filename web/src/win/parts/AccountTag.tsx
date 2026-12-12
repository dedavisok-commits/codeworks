import { useEffect, useRef, useState } from 'react';
import { Badge, Text, tokens } from '@fluentui/react-components';
import { api } from '../../lib/api';

/** A Claude account on this server (GET /api/accounts): '1' Main, '2' claude2. */
export interface AccountInfo { id: '1' | '2'; name: string; loggedIn: boolean; plan?: string }

/** What GET /api/accounts also says: the default start account the owner picked, and the account it means right now. */
export interface AccountsMeta { default?: '1' | '2' | 'room'; preferred?: '1' | '2' }
let cache: { at: number; p: Promise<AccountInfo[]> } | null = null;
/** The last answer, for windows that open after it came (a name shows at once) and for useAccountChoice. */
let known: { accounts: AccountInfo[]; meta: AccountsMeta } = { accounts: [], meta: {} };
const listeners = new Set<() => void>();
/** The default start account and what it means now, as of the last answer (Settings › Claude accounts shows it). */
export const accountsMeta = (): AccountsMeta => known.meta;
/**
 * The accounts, asked once a minute at most (every window that shows one shares the answer). Every window showing an
 * account name is told when the answer changes, so a rename in Settings reaches the tabs, gauge and menus at once.
 */
export function loadAccounts(force = false): Promise<AccountInfo[]> {
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.p;
  const p = api<{ accounts: AccountInfo[] } & AccountsMeta>(`/api/accounts${force ? '?refresh=1' : ''}`).then((r) => {
    const accounts = Array.isArray(r?.accounts) ? r.accounts : [];
    if (accounts.length) {
      known = { accounts, meta: { default: r.default, preferred: r.preferred === '1' || r.preferred === '2' ? r.preferred : undefined } };
      listeners.forEach((f) => f());
    }
    return accounts;
  }).catch(() => [] as AccountInfo[]);
  cache = { at: Date.now(), p };
  return p;
}
export function useAccounts(): AccountInfo[] {
  const [list, setList] = useState<AccountInfo[]>(known.accounts);
  // Asked again every minute, so an account signed in (or out) after the page opened shows without a reload.
  useEffect(() => {
    let live = true;
    const load = () => void loadAccounts().then((a) => { if (live && a.length) setList(a); });
    const heard = () => { if (live) setList(known.accounts); };
    listeners.add(heard);
    load();
    const h = setInterval(load, 60_000);
    return () => { live = false; listeners.delete(heard); clearInterval(h); };
  }, []);
  return list;
}
/**
 * The account a start page begins on: the default the owner picked in Settings › Claude accounts (`preferred`, which the
 * server works out: Main, claude2, or whichever has more room left), else Main unless Main is signed out, then the first
 * signed-in account. Main while the list is still loading. Decided once, when the list first arrives, so it never moves
 * under his hand; once he picks one it stays his pick (`initial` is a pick made for him, like a handoff's).
 */
export function useAccountChoice(accounts: AccountInfo[], initial?: '1' | '2'): ['1' | '2', (a: '1' | '2') => void] {
  const [picked, setPicked] = useState<'1' | '2' | undefined>(initial);
  const decided = useRef<'1' | '2' | undefined>(undefined);
  if (decided.current === undefined && accounts.length) {
    const pref = known.meta.preferred;
    const main = accounts.find((a) => a.id === '1');
    const usable = pref && accounts.find((a) => a.id === pref)?.loggedIn !== false && accounts.some((a) => a.id === pref);
    decided.current = usable ? pref : main?.loggedIn !== false ? '1' : accounts.find((a) => a.loggedIn)?.id ?? '1';
  }
  return [picked ?? decided.current ?? '1', setPicked];
}
/** An account's name: claude2 for '2', Main otherwise (also before the list has come). */
export const accountName = (id: '1' | '2' | undefined, list: AccountInfo[] = []) => list.find((a) => a.id === (id ?? '1'))?.name ?? (id === '2' ? 'claude2' : 'Main');

/**
 * A small "which account" label beside a session, for sessions on claude2; nothing for Main, the way BoxTag shows
 * nothing for this server's own. `plain` is the text-only form for the worksheet tabs.
 */
export function AccountTag({ account, plain }: { account?: '1' | '2'; plain?: boolean }) {
  const list = useAccounts();
  if (account !== '2') return null;
  const label = accountName('2', list);
  // The tab's own text colour (the owner's tab scheme, win.css › .cw-tab): never a colour or fade of its own.
  if (plain) return <Text size={100} data-testid="account-tag" title={`Runs on the ${label} Claude account`} style={{ color: 'inherit', whiteSpace: 'nowrap' }}>· {label}</Text>;
  return (
    <Badge appearance="outline" color="informative" size="small" data-testid="account-tag" title={`Runs on the ${label} Claude account`}
      style={{ whiteSpace: 'nowrap', marginLeft: 4, color: tokens.colorNeutralForeground2 }}>{label}</Badge>
  );
}
