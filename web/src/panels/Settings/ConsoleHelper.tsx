import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { IS_CLEAN } from '../../profile';
import type { ConsoleGoogle, ConsoleSettings, ConsoleSite } from '../../win/parts/consoleJobs';

/**
 * Settings › Console helper: the one Google login the helper signs in with, and the list of developer
 * console sites it knows. The password is saved once and never shown again: the server never sends it back, and the box
 * stays empty after Save (dots show that one is saved). Where the helper finds its way around each site is kept by the
 * server, per site, and shows nowhere here.
 */

const NONE: ConsoleGoogle = { email: '', hasPassword: false, signedIn: false };

/** Whether `u` is a web address the server will take (http or https). */
export const isWebAddress = (u: string) => {
  try { const p = new URL(u.trim()); return p.protocol === 'http:' || p.protocol === 'https:'; } catch { return false; }
};

/** The status line beside Save: whether the helper's Chrome is signed in to Google now. */
export const signInLine = (g: ConsoleGoogle) => (g.signedIn ? 'Signed in ✓' : 'Not signed in');

export default function ConsoleHelper() {
  const [google, setGoogle] = useState<ConsoleGoogle>(NONE);
  const [sites, setSites] = useState<ConsoleSite[] | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const n = ++seq.current;
    try {
      const r = await api<Partial<ConsoleSettings>>('/api/console/settings');
      if (n !== seq.current) return;
      const g = r?.google;
      setGoogle({ email: typeof g?.email === 'string' ? g.email : '', hasPassword: g?.hasPassword === true, signedIn: g?.signedIn === true });
      setEmail(typeof g?.email === 'string' ? g.email : '');
      setSites(Array.isArray(r?.sites) ? r.sites.filter((x): x is ConsoleSite => !!x && typeof x.name === 'string' && typeof x.url === 'string') : []);
      setUnavailable(false);
    } catch (e) {
      if (n !== seq.current) return;
      if ((e as { status?: number }).status === 404) setUnavailable(true); else setError((e as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  /** Run one change; show what went wrong in the server's own words, or `ok` when it worked. */
  const run = async (what: () => Promise<unknown>, ok: string): Promise<boolean> => {
    setBusy(true); setError(''); setSaid('');
    try { await what(); setSaid(ok); await load(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(false); }
  };
  const saveLogin = () => run(async () => {
    await api('/api/console/google', { method: 'PUT', body: { email: email.trim(), ...(password ? { password } : {}) } });
    setPassword('');
  }, 'Saved. The helper signs in with it the next time a job needs Google.');
  const removeLogin = () => run(async () => { await api('/api/console/google', { method: 'PUT', body: { clear: true } }); setPassword(''); setEmail(''); }, 'The saved login is removed.');
  const saveSites = (next: ConsoleSite[], ok: string) => run(async () => { await api('/api/console/sites', { method: 'PUT', body: { sites: next } }); }, ok);
  const addSite = async () => {
    const site = { name: name.trim(), url: address.trim() };
    if (!site.name || !isWebAddress(site.url)) { setError('Give the site a name and a web address that starts with http:// or https://.'); return; }
    if (await saveSites([...(sites ?? []), site], `${site.name} added.`)) { setName(''); setAddress(''); }
  };
  const dirty = email.trim() !== google.email || password !== '';

  return (
    <section className="card set-card" data-card="console-helper">
      <h3>Console helper</h3>
      <p className="sub">{IS_CLEAN
        ? "When a session asks to set something up on a developer console website, Claude does it in CodeWorks' browser, after you approve the plan once. You sign in to each site yourself in that browser."
        : "When a session asks to set something up on a developer console website, Claude does it in CodeWorks' browser with this Google login, after you approve the plan once. The password is saved once and never shown again."}</p>
      {unavailable ? (
        <div className="set-row muted" data-part="console-unavailable">This CodeWorks has no console helper yet.</div>
      ) : (
        <>
          {!IS_CLEAN && (
            <>
              <div className="set-row">
                <label className="lbl" htmlFor="console-email">Google email</label>
                <input id="console-email" type="email" autoComplete="off" value={email} placeholder="name@gmail.com" style={{ width: 320, maxWidth: '100%' }} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="set-row">
                <label className="lbl" htmlFor="console-password">Google password</label>
                <input id="console-password" type="password" autoComplete="new-password" value={password} placeholder={google.hasPassword ? '••••••••••••' : 'Password'} style={{ width: 320, maxWidth: '100%' }} onChange={(e) => setPassword(e.target.value)} />
                <span className="muted" style={{ fontSize: 12 }}>{google.hasPassword ? 'A password is saved. Type a new one only to replace it.' : ''}</span>
              </div>
              <div className="set-row">
                <button className="btn primary" disabled={busy || !email.trim() || (!google.hasPassword && !password) || !dirty} onClick={() => void saveLogin()} data-part="console-save">Save</button>
                {(google.email || google.hasPassword) && <button className="btn" disabled={busy} onClick={() => void removeLogin()} data-part="console-remove-login">Remove login</button>}
                <span className={google.signedIn ? 'set-ok' : 'muted'} style={{ fontSize: 12, margin: 0 }} data-part="console-signin">{signInLine(google)}</span>
              </div>
              <div className="set-row muted" style={{ fontSize: 12 }}>Google may ask you to tap Yes on your phone the first time it signs in.</div>
            </>
          )}

          <div className="set-guard">
            <h4>Sites</h4>
            <p className="sub">The console websites the helper knows. A session can also give it any other web address.</p>
            {sites === null ? <div className="muted">Loading the sites…</div> : (
              <div className="set-list" data-part="console-sites">
                {sites.map((site, i) => (
                  <div key={`${site.name}-${i}`} className="set-row" data-part="console-site">
                    <span style={{ minWidth: 180, fontWeight: 600, fontSize: 13 }}>{site.name}</span>
                    <span className="muted" style={{ fontSize: 12, overflowWrap: 'anywhere', flex: '1 1 auto' }}>{site.url}</span>
                    <button className="btn sm ghost" disabled={busy} aria-label={`Remove ${site.name}`} title={`Remove ${site.name} from the list`} onClick={() => void saveSites(sites.filter((_, k) => k !== i), `${site.name} removed.`)}>✕</button>
                  </div>
                ))}
                {sites.length === 0 && <div className="muted">No sites yet. Add one below.</div>}
              </div>
            )}
            <div className="set-row">
              <input aria-label="Site name" placeholder="Name" value={name} style={{ width: 180 }} onChange={(e) => setName(e.target.value)} />
              <input aria-label="Site address" placeholder="https://…" value={address} style={{ width: 320, maxWidth: '100%' }} onChange={(e) => setAddress(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void addSite()} />
              <button className="btn" disabled={busy || !name.trim() || !address.trim()} onClick={() => void addSite()} data-part="console-add-site">+ Add</button>
            </div>
          </div>
          {error && <div className="set-err" role="alert">{error}</div>}
          {said && !error && <div className="set-ok" role="status">{said}</div>}
        </>
      )}
    </section>
  );
}
