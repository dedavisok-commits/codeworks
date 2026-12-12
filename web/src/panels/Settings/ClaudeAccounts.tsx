import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { accountName, accountsMeta, loadAccounts, useAccounts, type AccountInfo } from '../../win/parts/AccountTag';
import { openSheet } from '../../win/parts/actions';
import { hasView } from '../../win/docking';
import { activeSheet, addWindowTo, useWorkbook } from '../../win/workbook';

type Id = '1' | '2';
type Default = Id | 'room';
/** The longest name the server accepts (server/src/services/accounts.ts ACCOUNT_NAME_MAX). */
const NAME_MAX = 24;

/**
 * Open the sign-in session's tab with a Terminal window, so the owner can finish the login there.
 * The worksheet opens as the project's saved layout; when that has no Terminal window, one is added.
 */
async function openSignin(r: { tmux: string; sessionId: string; cwd: string }) {
  await openSheet({ sessionId: r.sessionId, tmux: r.tmux, cwd: r.cwd });
  const sheet = useWorkbook.getState().sheets.find((x) => x.sessionId === r.sessionId) ?? activeSheet();
  if (sheet && sheet.sessionId === r.sessionId && !hasView(sheet.layout, 'terminal')) addWindowTo(r.sessionId, 'terminal', 'link');
}

const planText = (plan?: string) => (plan ? ` (${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan)` : '');

/**
 * Settings › Claude accounts. Everything it shows comes from GET /api/accounts, the
 * same answer every window's account names come from, so a rename shows everywhere at once.
 */
export default function ClaudeAccounts() {
  const accounts = useAccounts();
  const meta = accountsMeta();
  const [drafts, setDrafts] = useState<Partial<Record<Id, string>>>({});
  const [errors, setErrors] = useState<Partial<Record<Id | 'default' | 'check', string>>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  /** Accounts a Sign in was pressed for: their login state is read afresh every 10 seconds until it shows signed in. */
  const [signing, setSigning] = useState<Id[]>([]);
  const [loaded, setLoaded] = useState(false);
  const fail = (k: Id | 'default' | 'check', e: unknown) => setErrors((x) => ({ ...x, [k]: (e as Error).message || 'That did not work.' }));
  const clear = (k: Id | 'default' | 'check') => setErrors((x) => ({ ...x, [k]: undefined }));

  useEffect(() => { void loadAccounts(true).then(() => setLoaded(true)); }, []);
  // After a Sign in: look again every 10 seconds (the server's own check runs that often too; for up to 10 minutes) so the card shows the new login without a click.
  useEffect(() => {
    if (!signing.length) return;
    const h = setInterval(() => void loadAccounts(true), 10_000);
    const t = setTimeout(() => setSigning([]), 10 * 60_000);
    return () => { clearInterval(h); clearTimeout(t); };
  }, [signing.length]);
  // An account that shows as signed in needs no more watching.
  useEffect(() => {
    setSigning((cur) => (cur.some((id) => accounts.find((a) => a.id === id)?.loggedIn === true) ? cur.filter((id) => accounts.find((a) => a.id === id)?.loggedIn !== true) : cur));
  }, [accounts]);

  const checkAgain = useCallback(async () => {
    setChecking(true); clear('check');
    try { await loadAccounts(true); } catch (e) { fail('check', e); } finally { setChecking(false); }
  }, []);
  const saveName = async (a: AccountInfo) => {
    setBusy(`name:${a.id}`); clear(a.id);
    try {
      await api(`/api/accounts/${a.id}/name`, { method: 'PUT', body: { name: drafts[a.id] ?? a.name } });
      setDrafts((d) => ({ ...d, [a.id]: undefined }));
      await loadAccounts(true);
    } catch (e) { fail(a.id, e); } finally { setBusy(null); }
  };
  const signIn = async (a: AccountInfo) => {
    setBusy(`signin:${a.id}`); clear(a.id);
    try {
      const r = await api<{ tmux: string; sessionId: string; cwd: string }>(`/api/accounts/${a.id}/signin`, { method: 'POST', body: {} });
      setSigning((cur) => (cur.includes(a.id) ? cur : [...cur, a.id]));
      await openSignin(r);
    } catch (e) { fail(a.id, e); } finally { setBusy(null); }
  };
  const pick = async (d: Default) => {
    setBusy('default'); clear('default');
    try { await api('/api/accounts/default', { method: 'PUT', body: { default: d } }); await loadAccounts(true); } catch (e) { fail('default', e); } finally { setBusy(null); }
  };

  const two = accounts.length > 1;
  const current: Default = meta.default ?? '1';
  const preferredName = meta.preferred ? accountName(meta.preferred, accounts) : undefined;
  return (
    <section className="card set-card" data-card="accounts">
      <h3>Claude accounts</h3>
      <p className="sub">Name your Claude accounts whatever you like, see whether each is signed in, and pick the one new sessions start on. A name only changes what CodeWorks shows; the account itself stays the same.</p>
      {!accounts.length ? <div className="muted">{loaded ? "This server didn't say which Claude accounts it has." : 'Loading…'}</div> : (
        <>
          {accounts.map((a) => {
            const draft = drafts[a.id];
            const dirty = draft !== undefined && draft.trim() !== a.name;
            return (
              <div key={a.id} className="set-row" data-account={a.id}>
                <label className="lbl" htmlFor={`acct-name-${a.id}`}>{a.id === '1' ? 'First account' : 'Second account'}</label>
                <input id={`acct-name-${a.id}`} aria-label={`Name of account ${a.id}`} value={draft ?? a.name} maxLength={NAME_MAX} style={{ width: 200, maxWidth: '100%' }}
                  onChange={(e) => setDrafts((d) => ({ ...d, [a.id]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter' && dirty && !busy) void saveName(a); }} />
                <button className="btn sm primary" aria-label={`Save name of account ${a.id}`} disabled={!dirty || !!busy} onClick={() => void saveName(a)}>Save</button>
                <span className={`status ${a.loggedIn ? 'working' : 'failed'}`} data-testid={`acct-state-${a.id}`}>
                  {a.loggedIn ? `Signed in${planText(a.plan)}` : 'Not signed in'}
                </span>
                <button className="btn sm" aria-label={`Sign in to ${a.name}`} disabled={!!busy} onClick={() => void signIn(a)}
                  title={a.loggedIn ? 'Opens a session on this account with /login typed in, to log in again' : 'Opens a session on this account, ready for you to log in'}>Sign in</button>
                {errors[a.id] && <div className="set-err" role="alert" style={{ flexBasis: '100%' }}>{errors[a.id]}</div>}
              </div>
            );
          })}
          <div className="set-row">
            <span className="lbl" style={{ minWidth: 180 }} />
            <button className="btn sm" disabled={checking} onClick={() => void checkAgain()}>{checking ? 'Checking…' : 'Check again'}</button>
            <span className="muted" style={{ fontSize: 12 }}>{signing.length ? 'Waiting for the login to finish; this looks again every 10 seconds.' : 'CodeWorks checks about once a minute by itself.'}</span>
            {errors.check && <div className="set-err" role="alert" style={{ flexBasis: '100%' }}>{errors.check}</div>}
          </div>
          {two && (
            <div className="set-row" role="radiogroup" aria-label="New sessions start on">
              <span className="lbl" style={{ minWidth: 180, fontWeight: 600, fontSize: 13 }}>New sessions start on</span>
              {([['1', accountName('1', accounts)], ['2', accountName('2', accounts)], ['room', 'Whichever has more room left']] as Array<[Default, string]>).map(([v, text]) => (
                <label key={v} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <input type="radio" name="default-account" value={v} checked={current === v} disabled={!!busy} onChange={() => void pick(v)} /> {text}
                </label>
              ))}
              <span className="muted" style={{ flexBasis: '100%', fontSize: 12 }} data-testid="acct-preferred">
                {preferredName ? `Right now that means ${preferredName}. ` : ''}You can still pick another account each time you start a session.
                {current === 'room' ? ' "More room" compares the higher of each account\'s 5-hour and weekly usage; a tie, or an account with no reading yet, goes to the first account.' : ''}
              </span>
              {errors.default && <div className="set-err" role="alert" style={{ flexBasis: '100%' }}>{errors.default}</div>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
