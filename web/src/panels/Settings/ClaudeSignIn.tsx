import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useFeatureOn } from '../../features/state';
import AccountKind, { KIND_TEXT, type LoginMode } from '../../features/school-signin/AccountKind';

/** GET /api/claude-login/status (server/src/services/claudeLogin.ts). */
export interface ClaudeLoginStatus { running: boolean; url?: string; mode?: LoginMode; signedIn: boolean; email?: string; plan?: string }

const planText = (plan?: string) => (plan ? ` (${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan)` : '');

/** Only Anthropic's own sign-in address is shown as a link (the server checks it too). */
const safeUrl = (u: string | undefined): string | undefined => {
  if (!u) return undefined;
  try { const x = new URL(u); return x.protocol === 'https:' ? x.toString() : undefined; } catch { return undefined; }
};

/**
 * Sign in to Claude on a clean server: the steps both the Welcome page (web/src/shell/Welcome.tsx) and Settings use.
 * start() runs Claude Code's own sign-in on the server and gives back the address of Anthropic's sign-in page; the owner
 * signs in there, pastes the code it shows, and confirm() hands it over. status says who is signed in.
 */
export function useClaudeSignIn() {
  const [status, setStatus] = useState<ClaudeLoginStatus | null>(null);
  const [url, setUrl] = useState<string | undefined>();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'' | 'start' | 'code' | 'logout' | 'check'>('');
  const [error, setError] = useState('');
  // Which sign-in to start: the Claude account one unless the School sign-in path's choice (Settings only) says Console.
  const [mode, setMode] = useState<LoginMode>('claudeai');
  // The kind of the sign-in now waiting (its address is shown): from the server's status, or from the start just made.
  const [urlMode, setUrlMode] = useState<LoginMode>('claudeai');

  const refresh = useCallback(async () => {
    try {
      const s = await api<ClaudeLoginStatus>('/api/claude-login/status');
      setStatus(s);
      setUrl(s.running ? safeUrl(s.url) : undefined);
      // Only the two known kinds count: an answer with something else (or none) never breaks the card.
      if (s.running && (s.mode === 'claudeai' || s.mode === 'console')) { setMode(s.mode); setUrlMode(s.mode); }
      return s;
    } catch (e) { setError((e as Error).message); return null; }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  /** The Claude account sign-in sends no mode, exactly as before; only the Console choice names one. */
  const start = async (m: LoginMode = mode) => {
    setBusy('start'); setError(''); setCode('');
    try { const r = await api<{ url: string }>('/api/claude-login/start', { body: m === 'console' ? { mode: 'console' } : {} }); setUrl(safeUrl(r.url)); setUrlMode(m); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const confirm = async () => {
    setBusy('code'); setError('');
    try {
      const r = await api<{ ok: boolean; error?: string }>('/api/claude-login/code', { body: { code } });
      if (!r.ok) setError(r.error ?? 'That code was not accepted.');
      setUrl(undefined); setCode('');
      await refresh();
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  /** Switch account: sign out, then start a new sign-in. */
  const switchAccount = async (m: LoginMode = mode) => {
    setBusy('logout'); setError('');
    try { await api('/api/claude-login/logout', { body: {} }); await refresh(); } catch (e) { setError((e as Error).message); setBusy(''); return; }
    await start(m);
  };
  return { status, url, code, setCode, busy, error, start, confirm, switchAccount, refresh, mode, setMode, urlMode };
}

export const signedInText = (s: ClaudeLoginStatus | null) =>
  !s ? 'Checking…' : s.signedIn ? `Signed in as ${s.email ?? 'a Claude account'}${planText(s.plan)}` : 'Not signed in';

/**
 * Settings › Sign in to Claude (clean edition only): who Claude Code on this server is signed in as, and
 * Sign in, or Switch account (sign out, then in again with another account).
 */
export default function ClaudeSignIn() {
  const c = useClaudeSignIn();
  const signedIn = !!c.status?.signedIn;
  // School sign-in path (feature school-signin): the account-kind choice, only while it is on. Off, the card
  // starts the Claude account sign-in as it always did (the server refuses the Console one then too).
  const school = useFeatureOn('school-signin');
  const { mode: picked, setMode } = c;
  useEffect(() => { if (!school && picked !== 'claudeai') setMode('claudeai'); }, [school, picked, setMode]);
  // While an address is shown, its words follow the sign-in that is waiting (the server's), not the choice.
  const kind = KIND_TEXT[c.urlMode];
  return (
    <section className="card set-card" data-card="claude-signin">
      <h3>Sign in to Claude</h3>
      <p className="sub">Claude Code on this server works with your own Claude account. Sign in here, or switch to another account.</p>
      <div className="set-row">
        <span className="lbl" style={{ minWidth: 180, fontWeight: 600, fontSize: 13 }}>Claude account</span>
        <span className={`status ${signedIn ? 'working' : 'failed'}`} data-testid="claude-signin-state">{signedInText(c.status)}</span>
        {!c.url && (
          <button className="btn sm primary" disabled={!!c.busy} onClick={() => { const m: LoginMode = school ? picked : 'claudeai'; void (signedIn ? c.switchAccount(m) : c.start(m)); }} data-testid="claude-signin-start">
            {c.busy === 'start' || c.busy === 'logout' ? 'Starting…' : signedIn ? 'Switch account' : 'Sign in to Claude'}
          </button>
        )}
      </div>
      {school && !c.url && <AccountKind value={picked} onChange={c.setMode} disabled={!!c.busy} />}
      {c.url && (
        <div className="set-row" style={{ display: 'grid', gap: 8 }}>
          <div>1. <a href={c.url} target="_blank" rel="noopener noreferrer" data-testid="claude-signin-link">{kind.page}</a> and sign in with {kind.account}.</div>
          <div>2. Copy the code it shows, paste it here, and press Confirm.</div>
          <form style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); if (c.code.trim() && !c.busy) void c.confirm(); }}>
            <input aria-label="Code from the Claude sign-in page" placeholder="Paste the code here" value={c.code} onChange={(e) => c.setCode(e.target.value)} style={{ width: 320, maxWidth: '100%' }} autoComplete="off" spellCheck={false} />
            <button className="btn sm primary" type="submit" disabled={!c.code.trim() || !!c.busy}>{c.busy === 'code' ? 'Checking…' : 'Confirm'}</button>
          </form>
        </div>
      )}
      {c.error && <div className="set-err" role="alert">{c.error}</div>}
    </section>
  );
}
