import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { when } from '../../panels/Files/restoreWords';
import type { SlotProps } from '../types';
import './dbRestore.css';

/**
 * Database restore points (server: server/src/features/db-restore/). Two parts of the Restore points tab:
 * DatabaseCopies (slot restore.section) says which declared databases are copied with each point and, at home, takes the
 * restore login; PointDatabase (slot restore.point) shows a point's copies, compares row counts then and now, and puts a
 * database back. Copies never come to the browser: only table names and row counts do.
 */

interface Copy { point: string; db: string; database: string; at: number; bytes?: number; tables?: Record<string, number>; notInnodb?: string[]; skipped?: string; sameAs?: string; objectsNote?: string }
interface State {
  folder: string;
  enabled: boolean;
  refused?: string;
  own?: boolean;
  databases: Array<{ id: string; database: string; login: 'own' | { user: string } | null }>;
  copies: Record<string, Copy[]>;
  busy?: string | null;
  /** The scratch login: its user, 'auto' (a clean server makes it), or null (home: not set yet). */
  scratch?: { user: string } | 'auto' | null;
  /** The grant a home scratch login needs for this project. */
  scratchTarget?: string;
  /** How long copies are kept (with their point; Data and retention's restore point hours). */
  keepHours?: number;
}
const enc = encodeURIComponent;
const mb = (n = 0) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.ceil(n / 1024))} KB`);

/** The project's copy state (one fetch per reload of the tab). */
function useCopies(folder: string, seq: number): { state: State | null; error: string; reload: () => void } {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState('');
  const asked = useRef(0);
  const load = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const s = await api<Partial<State>>(`/api/db-restore?folder=${enc(folder)}`);
      if (mine !== asked.current) return;
      setState({ folder, enabled: !!s.enabled, refused: s.refused, own: s.own, databases: Array.isArray(s.databases) ? s.databases : [], copies: s.copies && typeof s.copies === 'object' ? s.copies : {}, busy: s.busy ?? null, scratch: s.scratch ?? null, scratchTarget: s.scratchTarget, keepHours: typeof s.keepHours === 'number' && s.keepHours > 0 ? s.keepHours : undefined });
      setError('');
    } catch (e) { if (mine === asked.current) setError((e as Error).message); }
  }, [folder]);
  useEffect(() => { void load(); }, [load, seq]);
  return { state, error, reload: () => void load() };
}

export function DatabaseCopies({ folder, seq }: SlotProps['restore.section']) {
  const { state, error, reload } = useCopies(folder, seq);
  const [form, setForm] = useState<{ id: string; user: string; password: string } | null>(null);
  const [scratchForm, setScratchForm] = useState<{ user: string; password: string } | null>(null);
  const [msg, setMsg] = useState('');
  if (error) return <div className="files-banner warn" role="status">{error}</div>;
  if (!state || state.refused || !state.databases.length) return null;
  const save = async () => {
    if (!form) return;
    try {
      await api('/api/db-restore/login', { body: { folder, id: form.id, user: form.user, password: form.password } });
      setForm(null); setMsg('Saved: the next points copy this database.'); reload();
    } catch (e) { setMsg((e as Error).message); }
  };
  const saveScratch = async () => {
    if (!scratchForm) return;
    try {
      await api('/api/db-restore/scratch-login', { body: { folder, user: scratchForm.user, password: scratchForm.password } });
      setScratchForm(null); setMsg('Saved: put-backs prove each copy in a scratch database with this login.'); reload();
    } catch (e) { setMsg((e as Error).message); }
  };
  return (
    <section className="dbr-copies" aria-label="Database copies" data-testid="db-copies">
      <b>⛁ Database copies</b>
      <span className="sub">Each point taken by hand, before a database change, and (for a small database that changed) with a prompt, keeps a copy of {state.databases.length === 1 ? 'this database' : 'these databases'}. {state.keepHours ?? 48}-hour safety copies, not backups.</span>
      {!state.enabled && <span className="sub">Restore points are off for this project, so no copies are made.</span>}
      <ul className="dbr-list">
        {state.databases.map((d) => (
          <li key={d.id}>
            <span className="mono">{d.database}</span>{' · '}
            {d.login === 'own' ? 'copied with this server\'s own MariaDB login' : d.login ? `restore login ${d.login.user}` : <span className="dbr-warn">no restore login yet: no copies</span>}
            {!state.own && <button className="btn sm ghost" onClick={() => setForm({ id: d.id, user: '', password: '' })} data-testid={`dbr-login-${d.id}`}>{d.login ? 'Change login' : 'Set restore login'}</button>}
          </li>
        ))}
      </ul>
      {!state.own && (
        <span className="sub" data-testid="dbr-scratch">
          Scratch login (proves a copy before the real database is touched; rights on the scratch databases only): {state.scratch && state.scratch !== 'auto' ? state.scratch.user : <span className="dbr-warn">not set yet: no put-back</span>}
          {' '}<button className="btn sm ghost" onClick={() => setScratchForm({ user: '', password: '' })} data-testid="dbr-scratch-set">{state.scratch ? 'Change' : 'Set scratch login'}</button>
        </span>
      )}
      {scratchForm && (
        <div className="dbr-form">
          <label>Scratch login <input value={scratchForm.user} onChange={(e) => setScratchForm({ ...scratchForm, user: e.target.value })} autoComplete="off" data-testid="dbr-scratch-user" /></label>
          <label>Password <input type="password" value={scratchForm.password} onChange={(e) => setScratchForm({ ...scratchForm, password: e.target.value })} autoComplete="new-password" data-testid="dbr-scratch-password" /></label>
          <button className="btn sm primary" disabled={!scratchForm.user || !scratchForm.password} onClick={() => void saveScratch()} data-testid="dbr-scratch-save">Save</button>
          <button className="btn sm" onClick={() => setScratchForm(null)}>Cancel</button>
          <span className="sub">This project's own scratch login: give it <span className="mono">GRANT ALL PRIVILEGES ON {state.scratchTarget ?? '…'} TO …</span> and nothing else (no role, no other database). CodeWorks refuses one that can reach anything more.</span>
        </div>
      )}
      {form && (
        <div className="dbr-form">
          <label>Login <input value={form.user} onChange={(e) => setForm({ ...form, user: e.target.value })} autoComplete="off" data-testid="dbr-user" /></label>
          <label>Password <input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} autoComplete="new-password" data-testid="dbr-password" /></label>
          <button className="btn sm primary" disabled={!form.user || !form.password} onClick={() => void save()} data-testid="dbr-save">Save</button>
          <button className="btn sm" onClick={() => setForm(null)}>Cancel</button>
          <span className="sub">It needs rights to copy and to write this database (Help says what to grant; CodeWorks checks them and says what is missing). Every Claude session can read a stored login.</span>
        </div>
      )}
      {msg && <span className="sub" role="status">{msg}</span>}
    </section>
  );
}

interface Compare { database: string; then: Record<string, number>; now: Record<string, number>; added: string[]; gone: string[]; notInnodb: string[] }
interface PutBack { database: string; undoId: string; undoAt?: number; tables: Record<string, number>; dropped: string[]; files?: { restored: unknown[]; failed?: Array<{ path: string; why: string }>; left?: Array<{ path: string; why: string }>; undoId?: string } | null; filesError?: string }

export function PointDatabase({ folder, point, seq, reload }: SlotProps['restore.point']) {
  const { state } = useCopies(folder, seq);
  const [open, setOpen] = useState<{ copy: Copy; cmp: Compare | null; drop: string[]; files: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const copies = state?.copies[point.id] ?? [];
  if (!state || !copies.length) return null;
  const ask = async (copy: Copy) => {
    setOpen({ copy, cmp: null, drop: [], files: false }); setMsg(null);
    try {
      const cmp = await api<Compare>(`/api/db-restore/compare?folder=${enc(folder)}&point=${enc(point.id)}&id=${enc(copy.db)}`);
      setOpen((o) => (o && o.copy === copy ? { ...o, cmp } : o));
    } catch (e) { setOpen(null); setMsg({ text: (e as Error).message, kind: 'error' }); }
  };
  const go = async () => {
    if (!open) return;
    const o = open;
    setOpen(null); setBusy(true);
    try {
      const r = await api<PutBack>('/api/db-restore/restore', { body: { folder, point: point.id, id: o.copy.db, dropNew: o.drop, files: o.files } });
      const undo = `To undo it, pick the point "Before a restore" of ${r.undoAt ? when(r.undoAt) : 'just now'} (${r.undoId}) and put its database back.`;
      // The files' own put-back can leave some out (failed, or left alone on purpose): name each, as the Rewind tab does.
      const failed = Array.isArray(r.files?.failed) ? r.files.failed : [];
      const left = Array.isArray(r.files?.left) ? r.files.left : [];
      const list = (xs: Array<{ path: string; why: string }>) => xs.map((f) => `${f.path} (${f.why})`).join('; ');
      const filesNote = r.files && (failed.length || left.length)
        ? `${failed.length ? ` ${failed.length} file${failed.length === 1 ? '' : 's'} could not be put back: ${list(failed)}.` : ''}${left.length ? ` Left alone: ${list(left)}.` : ''}`
          + (r.files.undoId ? ` The files' own undo is the point "Before a restore" (${r.files.undoId}).` : '')
        : '';
      setMsg({
        text: `Put back the database ${r.database} from this point${r.dropped.length ? `, and removed ${r.dropped.join(', ')}` : ''}${r.files ? (filesNote ? ', and some of the files' : ', and the files') : ''}. ${undo}`
          + filesNote + (r.filesError ? ` The files were not put back: ${r.filesError}` : ''),
        kind: r.filesError || filesNote ? 'error' : 'info',
      });
      reload();
    } catch (e) { setMsg({ text: (e as Error).message, kind: 'error' }); }
    setBusy(false);
  };
  const rows = open?.cmp ? [...new Set([...Object.keys(open.cmp.then), ...Object.keys(open.cmp.now)])].sort() : [];
  return (
    <section className="dbr-point" aria-label="Database at this point" data-testid="db-point">
      {copies.map((c) => (
        <div key={c.db} className="dbr-row">
          <span className="grow">⛁ <span className="mono">{c.database}</span>{c.skipped ? <span className="sub"> · {c.skipped}</span> : <span className="sub"> · {Object.keys(c.tables ?? {}).length} tables, {mb(c.bytes)} copied{c.sameAs ? ' (unchanged since an earlier copy: the same files)' : ''}{c.objectsNote ? ` · ${c.objectsNote}` : ''}</span>}</span>
          {(!c.skipped || c.sameAs) && <button className="btn sm danger" disabled={busy || !!state.busy} title={state.busy ?? undefined} onClick={() => void ask(c)} data-testid={`dbr-ask-${c.db}`}>Put back the database…</button>}
        </div>
      ))}
      {state.busy && <span className="sub">{state.busy}</span>}
      {busy && <div className="sub">Putting the database back…</div>}
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" aria-label="Close" onClick={() => setMsg(null)}>×</button></div>}
      {open && (
        <div className="modal-backdrop" role="dialog" aria-label="Put back the database">
          <div className="modal" data-testid="dbr-confirm">
            <header>Put back the database {open.copy.database}?</header>
            <div className="body">
              <p style={{ marginTop: 0 }}>Every table in the copy goes back to how it was at the point of {when(point.at)}. <b>Anything added or changed in those tables since is lost</b> (a fresh copy of the database as it is now is taken first, so this can be undone). A live site using the database can still write while it is put back.</p>
              {!open.cmp ? <p>Counting rows…</p> : (
                <table className="dbr-table">
                  <thead><tr><th scope="col">Table</th><th scope="col">Rows then</th><th scope="col">Rows now</th></tr></thead>
                  <tbody>
                    {rows.map((t) => (
                      <tr key={t} className={open.cmp!.then[t] !== open.cmp!.now[t] ? 'dbr-diff' : undefined}>
                        <td className="mono">{t}</td>
                        <td>{t in open.cmp!.then ? open.cmp!.then[t] : 'not there'}</td>
                        <td>{t in open.cmp!.now ? open.cmp!.now[t] : 'gone'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {open.cmp && open.cmp.added.length > 0 && (
                <fieldset className="dbr-new">
                  <legend>New since the point: kept unless you tick them</legend>
                  {open.cmp.added.map((t) => (
                    <label key={t}><input type="checkbox" checked={open.drop.includes(t)} onChange={(e) => setOpen({ ...open, drop: e.target.checked ? [...open.drop, t] : open.drop.filter((x) => x !== t) })} data-testid={`dbr-drop-${t}`} /> remove <span className="mono">{t}</span></label>
                  ))}
                </fieldset>
              )}
              {open.cmp && open.cmp.notInnodb.length > 0 && <p className="muted">Not InnoDB, so their copy may not be consistent: {open.cmp.notInnodb.join(', ')}.</p>}
              <label><input type="checkbox" checked={open.files} onChange={(e) => setOpen({ ...open, files: e.target.checked })} data-testid="dbr-files" /> Put back the project's files from this point too</label>
              <p className="muted" style={{ marginBottom: 0 }}>The server's own snapshots, if it has any, may not cover the projects: this point's copies may be the only undo.</p>
            </div>
            <footer>
              <button className="btn" onClick={() => setOpen(null)}>Cancel</button>
              <button className="btn danger" disabled={!open.cmp} onClick={() => void go()} data-testid="dbr-go">Put back the database</button>
            </footer>
          </div>
        </div>
      )}
    </section>
  );
}
