import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { openLink } from '../../lib/links';
import { useApp } from '../../store/app';
import type { SlotProps } from '../types';

export interface LaneDatabase { id: string; source: string; name: string; structureOnly: boolean; state: 'making' | 'ready' | 'failed'; why?: string; notes: string[] }
export interface EnvRewrite { file: string; keys: Array<{ key: string; from: string; to: string }>; copied: boolean; skipped?: string }
export interface Lane { copy: string; name: string; project: string; port: number; at: number; listening?: boolean; database?: LaneDatabase; env?: EnvRewrite[]; projectGone?: boolean }
export interface LanesAnswer {
  project: string;
  clean: boolean;
  login: { user: string } | 'auto' | null;
  loginTarget: string;
  databases: Array<{ id: string; database: string; readWith: 'own' | 'restore' | 'declared' | null }>;
  copies: Array<{ copy: string; name: string; branch: string; lane: Lane | null }>;
  gone: Lane[];
  settings: { portFrom: number; portTo: number; maxDbMb: number; maxLanes: number };
}
interface EnvFile { file: string; bytes: number; inProject: boolean; inCopy: boolean; tracked?: boolean; namesDatabase: boolean | null; keys: string[] }

const enc = encodeURIComponent;
const list = <T,>(x: unknown): T[] => (Array.isArray(x) ? x as T[] : []);

/** Open a copy's site the way links from a terminal open: through the preview, in a window or a tab as Settings says. */
export function openSite(port: number): void {
  const st = useApp.getState().settings as { hostname?: string; linkTarget?: 'window' | 'tab' } | null;
  openLink(`http://127.0.0.1:${port}/`, st?.hostname || location.hostname, st?.linkTarget ?? 'window');
}

/**
 * The Changes window's "Copy site" tab (slot changes.tab): each own copy of the project with its own port and its own copy
 * of a declared database, the `.env` files by name, and Take away. Sites whose copy is gone (merged and removed)
 * are listed apart and wait for Take away: nothing is dropped by itself. Everything that changes a database or a file
 * works only from the person's own browser (the server checks).
 */
export default function CopySite({ cwd, session }: SlotProps['changes.tab']) {
  const project = session.ownCopy?.project ?? cwd;
  const [data, setData] = useState<LanesAnswer | null>(null);
  const [pick, setPick] = useState(session.ownCopy?.path ?? '');
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const [busy, setBusy] = useState(false);
  // null: not chosen yet (the first database is put in); '' is None (the port only), which a reload keeps.
  const [picked, setDb] = useState<string | null>(null);
  const db = picked ?? '';
  const [structureOnly, setStructureOnly] = useState(false);
  const [env, setEnv] = useState<EnvFile[] | null>(null);
  const [login, setLogin] = useState({ user: '', password: '' });
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, kind: 'error' });

  const load = useCallback(async () => {
    if (!project) return;
    try {
      const r = await api<LanesAnswer>(`/api/lanes?project=${enc(project)}`);
      const copies = list<LanesAnswer['copies'][number]>(r?.copies);
      setData({ ...r, copies, gone: list<Lane>(r?.gone), databases: list(r?.databases) });
      setPick((p) => (p && copies.some((c) => c.copy === p) ? p : copies[0]?.copy ?? ''));
      setDb((d) => d ?? (list<{ id: string }>(r?.databases)[0]?.id || null));
    } catch (e) { setData(null); fail(e); }
  }, [project]);
  useEffect(() => { void load(); }, [load]);
  const copy = data?.copies.find((c) => c.copy === pick) ?? null;
  const lane = copy?.lane ?? null;
  const making = !!data && [...data.copies.map((c) => c.lane), ...data.gone].some((l) => l?.database?.state === 'making');
  useEffect(() => {
    if (!making) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [making, load]);
  const loadEnv = useCallback(async () => {
    setEnv(null);
    if (!pick) return;
    try { setEnv(list<EnvFile>((await api<{ files: EnvFile[] }>(`/api/lanes/env?copy=${enc(pick)}`))?.files)); } catch { setEnv([]); }
  }, [pick]);
  useEffect(() => { void loadEnv(); }, [loadEnv]);

  const act = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); await load(); } };
  const make = () => act(async () => {
    if (!copy) return;
    const r = await api<{ lane: Lane; databaseError?: string }>('/api/lanes/make', { body: { copy: copy.copy, database: db || null, structureOnly } });
    setMsg(r.databaseError ? { text: `The copy has port ${r.lane?.port} now, but its database wasn't made: ${r.databaseError}`, kind: 'error' }
      : { text: `The copy has port ${r.lane?.port} now${db ? ', and its database is being copied' : ''}. Sessions started in it from now on get PORT.`, kind: 'info' });
  });
  const dbReady = lane?.database?.state === 'ready';
  const copyEnv = () => act(async () => {
    const what = dbReady
      ? `Put the project's .env files into this copy, pointed at its own database ${lane?.database?.name}? A file the copy has is changed there; one only the project has is copied in. Only the database name keys change. A file that would still name a live database, or that git tracks, is left out. The project's own files are not changed.`
      : "Put the project's .env files into this copy? The copy has no database of its own ready, so a file with a database name in it is left out (never pointed at the live one). A file git tracks is left out too. The project's own files are not changed.";
    if (!copy || !window.confirm(what)) return;
    const r = await api<{ env: EnvRewrite[] }>('/api/lanes/env', { body: { copy: copy.copy } });
    const all = list<EnvRewrite>(r?.env);
    const changed = all.filter((x) => x.copied || x.keys.length);
    const left = all.filter((x) => x.skipped);
    const done = changed.length ? `Done: ${changed.map((x) => `${x.file}${x.copied ? ' (copied in)' : ''}${x.keys.length ? `: ${x.keys.map((k) => `${k.key} ${k.from} → ${k.to}`).join(', ')}` : ''}`).join('; ')}.` : 'Nothing was written.';
    setMsg({ text: `${done}${left.length ? ` Left out: ${left.map((x) => `${x.file} (${x.skipped})`).join('; ')}.` : ''}`, kind: left.length ? 'error' : 'info' });
    await loadEnv();
  });
  const takeAway = (l: Lane) => act(async () => {
    const want = l.database?.name ?? String(l.port);
    const typed = window.prompt(`Take this copy's site away? ${!l.database ? '' : l.projectGone ? `Its project folder is gone, so no last copy can be made: its database ${l.database.name} is dropped with none kept; ` : `Its database ${l.database.name} is copied once more (kept 48 hours, then deleted) and then dropped; `}port ${l.port} is freed. Type ${want} to go on.`);
    if (typed === null) return;
    // A site whose project folder is gone: the question above already said its database goes with no last copy.
    const body = { copy: l.copy, confirm: typed.trim(), ...(l.projectGone && l.database ? { withoutCopy: true } : {}) };
    let r: { kept: string | null };
    try { r = await api<{ kept: string | null }>('/api/lanes/take-away', { body }); } catch (e) {
      // A database too big for a last copy: dropped without one only on a second yes.
      if (!(e instanceof ApiError) || e.status !== 413 || !window.confirm(`${e.message}\n\nDrop ${want} now WITHOUT a last copy? Its rows can't be brought back.`)) throw e;
      r = await api<{ kept: string | null }>('/api/lanes/take-away', { body: { ...body, withoutCopy: true } });
    }
    setMsg({ text: `Taken away${r.kept ? `. A last copy of its database is kept 48 hours: ${r.kept}` : l.database ? ', without a last copy of its database.' : '.'}`, kind: 'info' });
  });
  const saveLogin = () => act(async () => {
    await api('/api/lanes/login', { body: { project, user: login.user, password: login.password } });
    setLogin({ user: '', password: '' });
    setMsg({ text: 'The copy-database login works and is stored.', kind: 'info' });
  });

  return (
    <div className="lanes" data-testid="lanes-tab" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8, minHeight: 0, flex: 1, overflow: 'auto' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <b>Copy sites</b>
        {data && data.copies.length > 0 && (
          <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Own copy" data-testid="lanes-pick">
            {data.copies.map((c) => <option key={c.copy} value={c.copy}>{c.branch}{c.lane ? ` (port ${c.lane.port})` : ''}</option>)}
          </select>
        )}
        <span style={{ flex: 1 }} />
        <button className="btn sm" onClick={() => void load()}>⟳ Refresh</button>
      </div>
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" onClick={() => setMsg(null)} aria-label="Close">×</button></div>}
      {!data ? <div className="empty">Loading…</div> : !data.copies.length && !data.gone.length ? (
        <div className="empty" data-testid="lanes-none"><h3>No own copies</h3>Start a session with <b>Work in its own copy</b> ticked in New session; then give the copy its own site here.</div>
      ) : (
        <>
          {copy && !lane && (
            <div style={{ display: 'grid', gap: 6 }} data-testid="lanes-make">
              <span className="muted">This copy shares the project's port and database. Give it its own port (from {data.settings.portFrom} to {data.settings.portTo}){data.databases.length ? ' and its own copy of a database' : ''}.</span>
              {data.databases.length > 0 && (
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  Database
                  <select value={db} onChange={(e) => setDb(e.target.value)} aria-label="Database to copy" data-testid="lanes-db">
                    <option value="">None (the port only)</option>
                    {data.databases.map((d) => <option key={d.id} value={d.id}>{d.database}{d.readWith ? '' : ' (no login to read it yet)'}</option>)}
                  </select>
                  <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={structureOnly} onChange={(e) => setStructureOnly(e.target.checked)} /> Structure only (no rows)</label>
                </label>
              )}
              {db && !data.login && !data.clean && (
                <div className="files-banner warn" style={{ display: 'block' }} data-testid="lanes-login">
                  A copy's database is made with a login whose only rights are on this project's copy databases. Make it as a MariaDB administrator (Help: Own site per copy has the lines), with the grant on <span className="mono">{data.loginTarget}</span>, then store it here:
                  <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                    <input aria-label="Login name" placeholder="login name" value={login.user} onChange={(e) => setLogin({ ...login, user: e.target.value })} />
                    <input aria-label="Password" type="password" placeholder="password" value={login.password} onChange={(e) => setLogin({ ...login, password: e.target.value })} />
                    <button className="btn sm" disabled={busy || !login.user || !login.password} onClick={() => void saveLogin()}>Try and store it</button>
                  </div>
                </div>
              )}
              <div><button className="btn sm primary" disabled={busy || (!!db && !data.login && !data.clean)} onClick={() => void make()} data-testid="lanes-make-go">Give it its own site</button></div>
            </div>
          )}
          {copy && lane && <LaneCard lane={lane} busy={busy} onTakeAway={() => void takeAway(lane)} />}
          {copy && (
            <div data-testid="lanes-env">
              <b>Settings files (.env)</b>
              {!env ? <div className="empty">Loading…</div> : !env.length ? <div className="muted">Neither the project nor the copy has a .env file at its top.</div> : (
                <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
                  {env.map((f) => (
                    <li key={f.file}><span className="mono">{f.file}</span> · {f.bytes} bytes · {f.inCopy ? 'in the copy' : 'only in the project'}
                      {f.tracked ? ' · tracked, not changed' : ''}{f.namesDatabase ? ' · names a database' : ''}{f.keys.length ? ` · keys: ${f.keys.slice(0, 12).join(', ')}${f.keys.length > 12 ? ', …' : ''}` : ''}</li>
                  ))}
                </ul>
              )}
              <span className="muted">Contents are never shown. A copy made by CodeWorks starts without the files git ignores, so the copy's site may need them.</span>
              {env && env.length > 0 && <div style={{ marginTop: 4 }}><button className="btn sm" disabled={busy} onClick={() => void copyEnv()} data-testid="lanes-env-go">{dbReady ? "Put them in the copy, pointed at its database…" : 'Put the ones that name no database in the copy…'}</button></div>}
            </div>
          )}
          {data.gone.length > 0 && (
            <div data-testid="lanes-gone">
              <b>Sites whose copy is gone</b>
              <div className="muted">Their copy was removed (or its folder can't be seen). Nothing is dropped by itself: take each away when you are sure.</div>
              {data.gone.map((l) => <LaneCard key={l.copy} lane={l} busy={busy} onTakeAway={() => void takeAway(l)} />)}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function LaneCard({ lane, busy, onTakeAway }: { lane: Lane; busy: boolean; onTakeAway(): void }) {
  const d = lane.database;
  return (
    <div className="files-banner info" style={{ display: 'block' }} role="group" aria-label={`Copy site ${lane.name}`} data-testid="lanes-card">
      {lane.projectGone && <div className="muted">Its project folder <span className="mono">{lane.project}</span> is gone or no longer a project.</div>}
      <div><b>{lane.name}</b> · port <span className="mono">{lane.port}</span> {lane.listening ? '(something listens there now)' : '(nothing listens there yet: start the copy\'s server on it)'}</div>
      {d && <div>Database <span className="mono">{d.name}</span>, a copy of {d.source}{d.structureOnly ? ' (structure only)' : ''}: {d.state === 'ready' ? 'ready' : d.state === 'making' ? 'being copied…' : `not made: ${d.why ?? ''}`}</div>}
      {d?.notes?.map((n) => <div key={n} className="muted">{n}</div>)}
      {lane.env?.filter((e) => e.keys.length).map((e) => <div key={e.file} className="muted">{e.file}: {e.keys.map((k) => `${k.key} ${k.from} → ${k.to}`).join(', ')}</div>)}
      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
        <button className="btn sm" disabled={!lane.listening} onClick={() => openSite(lane.port)} data-testid="lanes-open">Open its site</button>
        <button className="btn sm" disabled={busy || d?.state === 'making'} onClick={onTakeAway} data-testid="lanes-take-away">Take it away…</button>
      </div>
    </div>
  );
}
