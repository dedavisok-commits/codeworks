import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import type { WindowProps } from '../types';
import { InProject, NotOnBox } from '../../win/views/shared';
import './database.css';

/**
 * The Database window (server: server/src/features/database/ and services/databases.ts). Only the
 * databases the project declares (.codeworks/databases.json) are listed, never a server's full list. Pick one, see its
 * tables and their first rows, run a read-only query, or draw the layout for the Flowchart window. Values that look
 * secret show as dots until "Show hidden values" is ticked.
 */

type Engine = 'mariadb' | 'sqlite';
interface Decl { id: string; engine: Engine; database?: string; file?: string; login?: { user: string; created: boolean; at: number } | null; ready?: boolean; why?: string }
interface Listing { folder: string; declarations: Decl[]; problems: string[]; canCreateLogin: boolean }
interface Result { columns: string[]; rows: Array<Array<string | null>>; truncated: boolean; masked: number; statements: number }
const enc = encodeURIComponent;
const ROW_CHOICES = [50, 200, 1000];
const where = (d: Decl) => (d.engine === 'mariadb' ? `MariaDB database ${d.database}` : `SQLite file ${d.file}`);

export default function DatabaseWindow({ session }: WindowProps) {
  if (session.host) return <NotOnBox text="The Database window isn't available for sessions on another box yet." />;
  return <InProject session={session} what="The Database window" launched>{(p) => <Databases key={p} folder={p} />}</InProject>;
}

export function Databases({ folder }: { folder: string }) {
  const [list, setList] = useState<Listing | null>(null);
  const [pick, setPick] = useState<string>('');
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const [declaring, setDeclaring] = useState(false);
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, kind: 'error' });

  const load = useCallback(async () => {
    try {
      const got = await api<Partial<Listing>>(`/api/database?folder=${enc(folder)}`);
      const l: Listing = { folder, canCreateLogin: got.canCreateLogin === true, declarations: Array.isArray(got.declarations) ? got.declarations : [], problems: Array.isArray(got.problems) ? got.problems : [] };
      setList(l);
      setPick((cur) => (l.declarations.some((d) => d.id === cur) ? cur : l.declarations[0]?.id ?? ''));
    } catch (e) { fail(e); }
  }, [folder]);
  useEffect(() => { void load(); }, [load]);

  const decl = list?.declarations.find((d) => d.id === pick) ?? null;
  return (
    <div className="db-win" data-testid="database-window">
      <div className="db-head">
        <label className="db-pick">
          <span>Database</span>
          <select aria-label="Database" value={pick} onChange={(e) => setPick(e.target.value)} disabled={!list?.declarations.length} data-testid="db-pick">
            {!list?.declarations.length && <option value="">None declared</option>}
            {list?.declarations.map((d) => <option key={d.id} value={d.id}>{d.id} ({where(d)})</option>)}
          </select>
        </label>
        <button className="btn sm" onClick={() => setDeclaring(true)} disabled={!list} data-testid="db-declare">Declare databases…</button>
        <button className="btn sm ghost" onClick={() => void load()} aria-label="Refresh">⟳ Refresh</button>
      </div>
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" aria-label="Close" onClick={() => setMsg(null)}>×</button></div>}
      {list && list.problems.length > 0 && <div className="files-banner warn" role="status" data-testid="db-problems">Not read from .codeworks/databases.json: {list.problems.join('; ')}</div>}
      {!list ? <div className="empty">Loading…</div> : !decl ? (
        <div className="empty" data-testid="db-none">
          <h3>No databases declared</h3>
          <p>This window shows only the databases this project declares, never the server's whole list. Press <b>Declare databases…</b> and name one: a MariaDB database by its name, or an SQLite file in the project.</p>
        </div>
      ) : decl.why ? (
        <div className="empty" data-testid="db-why"><p>{decl.why}</p></div>
      ) : !decl.ready ? (
        <LoginSetup folder={folder} decl={decl} canCreate={list.canCreateLogin} done={(t) => { setMsg({ text: t, kind: 'info' }); void load(); }} fail={fail} />
      ) : (
        <Browse key={`${decl.id}:${decl.engine}:${decl.database ?? decl.file}`} folder={folder} decl={decl} fail={fail} say={(t) => setMsg({ text: t, kind: 'info' })} forget={async () => {
          try { await api('/api/database/login/forget', { body: { folder, id: decl.id } }); await load(); } catch (e) { fail(e); }
        }} />
      )}
      {declaring && list && <Declare folder={folder} list={list.declarations} close={() => setDeclaring(false)} saved={() => { setDeclaring(false); void load(); }} />}
    </div>
  );
}

/** A MariaDB database with no login yet: create the read-only one (clean edition, after showing its SQL), or name one. */
function LoginSetup({ folder, decl, canCreate, done, fail }: { folder: string; decl: Decl; canCreate: boolean; done: (t: string) => void; fail: (e: unknown) => void }) {
  const [plan, setPlan] = useState<{ user: string; sql: string; hash: string } | null>(null);
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const askPlan = async () => { try { setPlan(await api('/api/database/login/plan', { body: { folder, id: decl.id } })); } catch (e) { fail(e); } };
  const create = async () => {
    if (!plan) return;
    setBusy(true);
    try { await api('/api/database/login/create', { body: { folder, id: decl.id, hash: plan.hash } }); setPlan(null); done(`Created the read-only login ${plan.user} for ${decl.database}.`); } catch (e) { fail(e); }
    setBusy(false);
  };
  const save = async () => {
    setBusy(true);
    try { await api('/api/database/login', { body: { folder, id: decl.id, user, password } }); setPassword(''); done(`Signed in to ${decl.database} as ${user}.`); } catch (e) { fail(e); }
    setBusy(false);
  };
  return (
    <div className="db-login" data-testid="db-login">
      <h3>How CodeWorks signs in to {decl.database}</h3>
      {canCreate && (
        <section>
          <p>Recommended: a login of its own that can only read this one database (SELECT and SHOW VIEW on {decl.database}, nothing else). You see the exact SQL first.</p>
          <button className="btn sm primary" disabled={busy} onClick={() => void askPlan()} data-testid="db-plan">Create a read-only login…</button>
        </section>
      )}
      <section>
        <p>{canCreate ? 'Or name a login that already exists.' : 'Name a login that already exists. CodeWorks never creates logins on this server.'} The password is kept by CodeWorks only, never shown again and never put in the project. Use a login that can only read: this window asks the server for read-only, but a login's own rights decide.</p>
        <div className="db-form">
          <label>Login <input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" data-testid="db-user" /></label>
          <label>Password <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" data-testid="db-password" /></label>
          <button className="btn sm" disabled={busy || !user || !password} onClick={() => void save()} data-testid="db-save-login">Sign in</button>
        </div>
      </section>
      {plan && (
        <div className="modal-backdrop" role="dialog" aria-label="Create a read-only login">
          <div className="modal" data-testid="db-plan-box">
            <header>Create a read-only login?</header>
            <div className="body">
              <p style={{ marginTop: 0 }}>CodeWorks runs exactly this, with this server account's own MariaDB login, and keeps the new password itself:</p>
              <pre className="db-sql">{plan.sql}</pre>
            </div>
            <footer>
              <button className="btn" onClick={() => setPlan(null)}>Cancel</button>
              <button className="btn primary" disabled={busy} onClick={() => void create()} data-testid="db-plan-go">Create the login</button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}

/** Tables, rows, the query box and Draw layout, for one declared database that can be read. */
function Browse({ folder, decl, fail, say, forget }: { folder: string; decl: Decl; fail: (e: unknown) => void; say: (t: string) => void; forget: () => void }) {
  const [tables, setTables] = useState<Array<{ name: string; type: string }> | null>(null);
  const [table, setTable] = useState<string | null>(null);
  const [mode, setMode] = useState<'rows' | 'query'>('rows');
  const [sql, setSql] = useState('');
  const [rows, setRows] = useState(200);
  const [unmask, setUnmask] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState('');
  /** Each run's number: an answer that comes back after a newer run started is ignored. */
  const runSeq = useRef(0);

  useEffect(() => {
    void (async () => {
      try { const r = await api<{ tables?: Array<{ name: string; type: string }> }>(`/api/database/tables?folder=${enc(folder)}&id=${enc(decl.id)}`); setTables(Array.isArray(r.tables) ? r.tables : []); } catch (e) { fail(e); setTables([]); }
    })();
  }, [folder, decl.id]);

  const ask = async (kind: 'rows' | 'query', path: string, body: Record<string, unknown>) => {
    const mine = ++runSeq.current;
    setMode(kind); setResult(null); setBusy(kind);
    try {
      const r = await api<Result>(path, { body });
      if (mine === runSeq.current) setResult(r);
    } catch (e) { if (mine === runSeq.current) fail(e); }
    if (mine === runSeq.current) setBusy('');
  };
  const open = (name: string, show = unmask) => { setTable(name); void ask('rows', '/api/database/rows', { folder, id: decl.id, table: name, unmask: show, maxRows: rows }); };
  const run = (show = unmask) => void ask('query', '/api/database/query', { folder, id: decl.id, sql, unmask: show, maxRows: rows });
  const reveal = (v: boolean) => {
    setUnmask(v);
    if (mode === 'rows' && table) open(table, v);
    else if (mode === 'query' && sql.trim() && result) run(v);
  };
  const draw = async () => {
    setBusy('layout');
    try {
      const r = await api<{ path: string; tables: number; cut: boolean }>('/api/database/layout', { body: { folder, id: decl.id } });
      say(`Drew ${r.tables} table${r.tables === 1 ? '' : 's'} into ${r.path}${r.cut ? ' (only part of the database: the drawing stops at 512 KB)' : ''}. Open it in the Flowchart window.`);
    } catch (e) { fail(e); }
    setBusy('');
  };

  return (
    <div className="db-main">
      <div className="db-side">
        <div className="db-side-head">
          <span className="sub">{where(decl)}{decl.login ? ` · signed in as ${decl.login.user}` : ''}</span>
          <div className="db-side-buttons">
            <button className="btn sm" disabled={!!busy} onClick={() => void draw()} data-testid="db-layout">Draw layout</button>
            {decl.login && <button className="btn sm ghost" onClick={forget} data-testid="db-forget">Forget login</button>}
          </div>
        </div>
        <div className="db-tables" role="list" aria-label="Tables">
          {!tables ? <div className="empty">Loading…</div> : !tables.length ? <div className="empty">No tables.</div> : tables.map((x) => (
            <button key={x.name} role="listitem" disabled={!!busy} className={`db-table${table === x.name && mode === 'rows' ? ' sel' : ''}`} onClick={() => open(x.name)} data-testid={`db-table-${x.name}`}>
              <span className="ellipsis">{x.name}</span>{x.type === 'view' && <span className="sub"> view</span>}
            </button>
          ))}
        </div>
      </div>
      <div className="db-view">
        <div className="db-query">
          <textarea aria-label="Query" placeholder="SELECT * FROM … (read-only)" value={sql} onChange={(e) => setSql(e.target.value)} rows={3} data-testid="db-sql"
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && sql.trim() && !busy) { e.preventDefault(); run(); } }} />
          <div className="db-query-bar">
            <button className="btn sm primary" disabled={!!busy || !sql.trim()} onClick={() => run()} data-testid="db-run">Run</button>
            <label>Rows <select aria-label="Rows" value={rows} onChange={(e) => setRows(Number(e.target.value))}>{ROW_CHOICES.map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
            <label><input type="checkbox" checked={unmask} onChange={(e) => reveal(e.target.checked)} data-testid="db-unmask" /> Show hidden values</label>
          </div>
        </div>
        {busy === 'rows' || busy === 'query' ? <div className="empty">Running…</div> : result ? <Grid r={result} unmask={unmask} /> : (
          <div className="empty"><p>Pick a table on the left to see its first rows, or type a query and press Run (Ctrl+Enter). This window only reads.</p></div>
        )}
      </div>
    </div>
  );
}

function Grid({ r, unmask }: { r: Result; unmask: boolean }) {
  return (
    <div className="db-result" data-testid="db-result">
      <div className="sub db-result-note">
        {r.rows.length} row{r.rows.length === 1 ? '' : 's'}{r.truncated ? ' (more not shown: the row limit)' : ''}
        {r.masked > 0 && !unmask ? ` · ${r.masked} value${r.masked === 1 ? '' : 's'} hidden (they look like passwords or keys)` : ''}
        {r.statements > 1 ? ` · ${r.statements} result sets: the last is shown` : ''}
      </div>
      {r.columns.length === 0 ? <div className="empty">No rows.</div> : (
        <div className="db-grid-wrap">
          <table className="db-grid">
            <thead><tr>{r.columns.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
            <tbody>{r.rows.map((row, i) => <tr key={i}>{row.map((v, j) => <td key={j} className={v === null ? 'db-null' : undefined}>{v === null ? 'NULL' : v}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The project's declarations: add or remove one. Written to .codeworks/databases.json (names only, never a password). */
function Declare({ folder, list, close, saved }: { folder: string; list: Decl[]; close: () => void; saved: () => void }) {
  const [engine, setEngine] = useState<Engine>('mariadb');
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  // One change at a time, made by the server to the file as it is now (never a rewrite from this list).
  const change = async (op: { add: Record<string, string> } | { remove: string }) => {
    try { await api('/api/database/declarations', { method: 'PUT', body: { folder, ...op } }); saved(); } catch (e) { setErr((e as Error).message); }
  };
  const add = () => void change({ add: engine === 'mariadb' ? { id, engine, database: name } : { id, engine, file: name } });
  return (
    <div className="modal-backdrop" role="dialog" aria-label="Declare databases">
      <div className="modal" data-testid="db-declare-box">
        <header>Databases this project declares</header>
        <div className="body">
          {list.length ? (
            <ul className="db-decl-list">
              {list.map((d) => <li key={d.id}><span className="mono">{d.id}</span>: {where(d)} <button className="btn sm ghost" onClick={() => void change({ remove: d.id })} data-testid={`db-remove-${d.id}`}>Remove</button></li>)}
            </ul>
          ) : <p>None yet.</p>}
          <div className="db-form">
            <label>Kind <select aria-label="Kind" value={engine} onChange={(e) => setEngine(e.target.value as Engine)}><option value="mariadb">MariaDB</option><option value="sqlite">SQLite file</option></select></label>
            <label>Name in this window <input value={id} onChange={(e) => setId(e.target.value.toLowerCase())} placeholder="shop" data-testid="db-new-id" /></label>
            <label>{engine === 'mariadb' ? 'Database' : 'File in the project'} <input value={name} onChange={(e) => setName(e.target.value)} placeholder={engine === 'mariadb' ? 'shop' : 'data/app.db'} data-testid="db-new-name" /></label>
          </div>
          {err && <p className="db-err" role="alert">{err}</p>}
          <p className="muted" style={{ marginBottom: 0 }}>Saved in the project's .codeworks/databases.json: names only, never a password. Type the database's exact name: CodeWorks never lists what the server holds.</p>
        </div>
        <footer>
          <button className="btn" onClick={close}>Close</button>
          <button className="btn primary" disabled={!id || !name} onClick={add} data-testid="db-add">Add</button>
        </footer>
      </div>
    </div>
  );
}
