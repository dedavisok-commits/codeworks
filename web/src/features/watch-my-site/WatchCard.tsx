import { useCallback, useEffect, useState } from 'react';
import { ago } from '../../components/StatusPill';
import { api } from '../../lib/api';
import { hostOf, isWatch, words, type JobRow, type SiteRow, type Watch } from './types';

const EVERY = [1, 5, 15, 30, 60];
const PERIODS = [60, 360, 1440, 10080];

const siteLine = (s: SiteRow): string => {
  if (s.state === 'up') return `Answering since ${ago(s.since)} ago`;
  if (s.state === 'down') return `Not answering since ${ago(s.since)} ago${s.lastError ? ` (${s.lastError})` : ''}`;
  return s.lastCheck ? `Not sure yet (${s.fails} failed check${s.fails === 1 ? '' : 's'} so far)` : 'Not checked yet';
};
const jobLine = (j: JobRow): string => (j.late
  ? `Late: did not check in${j.lateSince ? `, since ${ago(j.lateSince)} ago` : ''}`
  : j.lastBeat ? `On time, last heard ${ago(j.lastBeat)} ago` : 'Waiting for its first heartbeat');

/**
 * System pane card (slot system.card): the web addresses and scheduled jobs the owner asked CodeWorks to watch. Nothing is asked
 * until an address is added here. It says plainly that it checks from inside this server.
 */
export default function WatchCard() {
  const [w, setW] = useState<Watch | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [siteName, setSiteName] = useState('');
  const [every, setEvery] = useState(5);
  const [jobName, setJobName] = useState('');
  const [period, setPeriod] = useState(1440);
  const [made, setMade] = useState<{ name: string; token: string; cronLine: string } | null>(null);
  const load = useCallback(async () => {
    try { const v = await api<unknown>('/api/watch-my-site'); if (isWatch(v)) { setW(v); setErr(''); } else setErr('The list came back in a shape this page does not know.'); } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => clearInterval(t);
  }, [load]);
  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    try { await f(); setErr(''); await load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const addSite = () => act(async () => {
    await api('/api/watch-my-site/sites', { method: 'POST', body: { url, name: siteName, everyMin: every } });
    setUrl(''); setSiteName('');
  });
  const addJob = () => act(async () => {
    const r = await api<{ job: { name: string }; token: string; cronLine: string }>('/api/watch-my-site/jobs', { method: 'POST', body: { name: jobName, periodMin: period } });
    setMade({ name: r.job.name, token: r.token, cronLine: r.cronLine });
    setJobName('');
  });
  const copy = (text: string) => { void navigator.clipboard?.writeText(text).catch(() => setErr("The browser didn't allow the copy: select the line and copy it.")); };

  return (
    <div className="card sys-card" style={{ gridColumn: '1 / -1' }} data-card="watch-my-site" role="region" aria-label="Watch my site">
      <h4><span>Watch my site</span></h4>
      {err && <div role="alert" style={{ color: 'var(--error)', fontSize: 12 }}>{err}</div>}
      <div style={{ fontSize: 12 }} className="muted">
        Add a web address and CodeWorks asks it every few minutes whether it answers; it counts it as down after 3 failed checks in a row. Add a scheduled job and it gets a private heartbeat address to call when it finishes. Nothing is asked until you add it. The check is made from inside this server, so a visitor outside may see something different, and if the whole server is down nothing is checked and nothing is told.
      </div>

      <h5 style={{ margin: '10px 0 4px' }}>Sites</h5>
      {!w ? <span className="muted">Loading…</span> : w.sites.length === 0 ? <span className="muted">No site is being watched.</span> : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }} data-testid="watch-sites">
          {w.sites.map((s) => (
            <li key={s.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', padding: '2px 0' }}>
              <strong>{s.name || hostOf(s.url)}</strong>
              <span style={{ color: s.state === 'down' ? 'var(--error)' : undefined }}>{siteLine(s)}</span>
              <span className="muted" style={{ fontSize: 12 }}>{s.url} · every {words(s.everyMin)}</span>
              <button className="btn sm" disabled={busy} aria-label={`Stop watching ${s.name || hostOf(s.url)}`} onClick={() => void act(async () => { await api(`/api/watch-my-site/sites/${s.id}`, { method: 'DELETE' }); })}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void addSite(); }} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6, alignItems: 'end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>Web address
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/" size={34} maxLength={500} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>Name (optional)
          <input value={siteName} onChange={(e) => setSiteName(e.target.value)} size={16} maxLength={60} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>Ask every
          <select value={every} onChange={(e) => setEvery(Number(e.target.value))}>{EVERY.map((m) => <option key={m} value={m}>{words(m)}</option>)}</select>
        </label>
        <button className="btn sm" type="submit" disabled={busy || !url.trim()}>Watch this address</button>
      </form>

      <h5 style={{ margin: '12px 0 4px' }}>Scheduled jobs</h5>
      {w && w.jobs.length === 0 && <span className="muted">No job has a heartbeat.</span>}
      {w && w.jobs.length > 0 && (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }} data-testid="watch-jobs">
          {w.jobs.map((j) => (
            <li key={j.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', padding: '2px 0' }}>
              <strong>{j.name}</strong>
              <span style={{ color: j.late ? 'var(--error)' : undefined }}>{jobLine(j)}</span>
              <span className="muted" style={{ fontSize: 12 }}>expected every {words(j.periodMin)}, {words(j.graceMin)} of grace</span>
              <button className="btn sm" disabled={busy} aria-label={`Remove the heartbeat of ${j.name}`} onClick={() => void act(async () => { await api(`/api/watch-my-site/jobs/${j.id}`, { method: 'DELETE' }); })}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => { e.preventDefault(); void addJob(); }} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6, alignItems: 'end' }}>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>Job name
          <input value={jobName} onChange={(e) => setJobName(e.target.value)} placeholder="Nightly backup" size={22} maxLength={60} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12 }}>It runs every
          <select value={period} onChange={(e) => setPeriod(Number(e.target.value))}>{PERIODS.map((m) => <option key={m} value={m}>{words(m)}</option>)}</select>
        </label>
        <button className="btn sm" type="submit" disabled={busy || !jobName.trim()}>Give it a heartbeat</button>
      </form>
      {made && (
        <div role="status" data-testid="watch-made" style={{ marginTop: 8, padding: 8, border: '1px solid var(--border)', borderRadius: 4 }}>
          <div><strong>{made.name}</strong>: add this to the end of the job's command in its crontab. It starts with <code>&amp;&amp;</code>, so it calls in only when the job succeeded: a job that fails stays silent and turns up late. It is shown once; CodeWorks keeps only a fingerprint of it. If you lose it, remove the job and make it again.</div>
          <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontSize: 12, margin: '6px 0' }}>{made.cronLine}</pre>
          <button className="btn sm" onClick={() => copy(made.cronLine)}>Copy the line</button>{' '}
          <button className="btn sm" onClick={() => setMade(null)}>Done, hide it</button>
        </div>
      )}

      {w && w.log.length > 0 && (
        <>
          <h5 style={{ margin: '12px 0 4px' }}>Recent</h5>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 12 }} className="muted" data-testid="watch-log">
            {w.log.slice(0, 6).map((l, i) => <li key={`${l.at}-${i}`}>{ago(l.at)} ago: {l.text}</li>)}
          </ul>
        </>
      )}
    </div>
  );
}
