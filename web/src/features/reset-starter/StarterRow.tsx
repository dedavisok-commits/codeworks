import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { NEVER_RECORDED, when } from '../../panels/Files/restoreWords';
import type { SlotProps } from '../types';
import './starter.css';

/**
 * Reset to starter's row in the Restore points tab (slot restore.section; server:
 * server/src/features/reset-starter/ and services/restorePoints.ts). The starter is a pinned restore point: the files
 * the assignment began with, kept until it is marked again. Reset to starter puts the project back to it, after copying
 * every file it overwrites or deletes into .codeworks/reset/<date-time>/. The teacher's setting can turn the button off.
 */

type Status = 'changed' | 'removed-since' | 'added-since';
interface Change { path: string; status: Status; leftAlone?: string }
interface Info {
  folder: string;
  enabled: boolean;
  refused?: string;
  starter: { id: string; at: number; text: string; changed: number | null } | null;
  allowed: boolean;
  allowedWhy?: string;
  /** The starter came with a course assignment: reset to it, never replace or remove it. */
  starterFixed?: boolean;
  aside?: string;
  asideBytes?: number;
}
interface Result { restored: Array<{ path: string; action: string }>; left?: Array<{ path: string; why: string }>; failed: Array<{ path: string; why: string }>; aside: string | null }

const enc = encodeURIComponent;
/** What a reset does to each file, said plainly. */
export const RESET_ACTION: Record<Status, string> = {
  changed: 'put back to the starter (your version is kept in the side folder)',
  'added-since': 'deleted (it is new since the starter; your version is kept in the side folder)',
  'removed-since': 're-created from the starter',
};
const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.ceil(n / 1024))} KB`);

export function StarterRow({ folder, seq, reload }: SlotProps['restore.section']) {
  const [info, setInfo] = useState<Info | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'reset'; id: string; items: Change[] } | { kind: 'replace' } | { kind: 'remove'; id: string } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, kind: 'error' });

  const load = useCallback(async () => {
    try { setInfo(await api<Info>(`/api/reset-starter?folder=${enc(folder)}`)); } catch (e) { fail(e); }
  }, [folder]);
  useEffect(() => { void load(); }, [load, seq]);
  useEffect(() => { setMsg(null); setResult(null); setConfirm(null); }, [folder]);

  const mark = async (replace: boolean) => {
    setConfirm(null); setBusy('mark');
    try {
      await api('/api/reset-starter/mark', { body: { folder, replace } });
      setMsg({ text: `The project's files as they are now are its starter.${info && !info.enabled ? ' Restore points are on for this project now, so the starter can be compared with your files.' : ''}`, kind: 'info' });
      reload();
    } catch (e) { fail(e); }
    setBusy('');
  };
  const remove = async (id: string) => {
    setConfirm(null); setBusy('remove');
    try {
      await api('/api/reset-starter/remove', { body: { folder, id } });
      setMsg({ text: 'The starter is removed. Mark the files again to have one.', kind: 'info' });
      reload();
    } catch (e) { fail(e); }
    setBusy('');
  };
  const askReset = async () => {
    const s = info?.starter;
    if (!s) return;
    try {
      const items = (await api<{ changes: Change[] }>(`/api/restore/changes?folder=${enc(folder)}&id=${enc(s.id)}`)).changes;
      if (!items.length) { setMsg({ text: 'Nothing to reset: the files are the same as the starter.', kind: 'info' }); return; }
      setConfirm({ kind: 'reset', id: s.id, items });
    } catch (e) { fail(e); }
  };
  const doReset = async () => {
    if (!confirm || confirm.kind !== 'reset') return;
    const c = confirm;
    setConfirm(null); setBusy('reset');
    try {
      // Exactly the files the box listed, with what it said about each: one that changed meanwhile is left alone.
      setResult(await api<Result>('/api/reset-starter/reset', { body: { folder, id: c.id, paths: c.items.map((i) => ({ path: i.path, status: i.status })) } }));
      reload();
    } catch (e) { fail(e); }
    setBusy('');
  };

  if (!info || info.refused) return msg ? <div className="files-banner warn" role="status">{msg.text}</div> : null;
  const s = info.starter;
  const doable = confirm?.kind === 'reset' ? confirm.items.filter((i) => !i.leftAlone).length : 0;

  return (
    <section className="restore-starter" aria-label="Starter" data-testid="reset-starter">
      <div className="restore-pt-body">
        <b>⚑ Starter</b>
        {s ? (
          <>
            <span className="sub">{when(s.at)}{s.text && s.text !== 'The starter' ? ` · ${s.text}` : ''}</span>
            <span className="sub" data-testid="reset-starter-count">
              {s.changed === null ? 'Restore points are off, so how many files differ is not worked out.' : s.changed === 0 ? 'Same as now' : s.changed === 1 ? '1 file differs from the starter' : `${s.changed} files differ from the starter`}
            </span>
          </>
        ) : (
          <span className="sub">No starter yet. Mark the files an assignment began with: they are kept until you mark again (other points go after about 48 hours).</span>
        )}
        {(info.asideBytes ?? 0) > 0 && <span className="sub">Earlier attempts are kept in {info.aside} ({size(info.asideBytes!)}).</span>}
        {info.starterFixed && info.allowed && <span className="sub" data-testid="reset-starter-fixed">This is your teacher's starting point for the assignment. You can reset to it, not replace or remove it.</span>}
        {!info.allowed && <span className="sub" data-testid="reset-starter-off">{info.allowedWhy ?? 'Resetting is turned off for this project.'}</span>}
      </div>
      {info.allowed && (
        <div className="restore-starter-buttons">
          {s && <button className="btn sm danger" disabled={!!busy} onClick={() => void askReset()} data-testid="reset-starter-reset">Reset to starter</button>}
          {!info.starterFixed && <button className="btn sm" disabled={!!busy} onClick={() => (s ? setConfirm({ kind: 'replace' }) : void mark(false))} data-testid="reset-starter-mark">Mark current files as the starter</button>}
          {s && !info.starterFixed && <button className="btn sm ghost" disabled={!!busy} onClick={() => setConfirm({ kind: 'remove', id: s.id })} data-testid="reset-starter-remove">Remove the starter</button>}
        </div>
      )}
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" aria-label="Close" onClick={() => setMsg(null)}>×</button></div>}
      {result && (
        <div className="files-banner info" role="status" data-testid="reset-starter-result">
          <span>
            Reset {result.restored.length} file{result.restored.length === 1 ? '' : 's'} to the starter.
            {result.aside ? <> Your earlier versions are in {result.aside}.</> : null}
            {result.failed.length > 0 && <> {result.failed.length} could not be reset: {result.failed.map((f) => `${f.path} (${f.why})`).join('; ')}.</>}
            {(result.left?.length ?? 0) > 0 && <> Left alone: {result.left!.map((f) => `${f.path} (${f.why})`).join('; ')}</>}
            {result.restored.length > 0 && <> To undo it, pick the newest point, Before a restore, in the list and put back everything.</>}
          </span>
          <button className="btn sm ghost" aria-label="Close" onClick={() => setResult(null)}>×</button>
        </div>
      )}

      {confirm?.kind === 'replace' && (
        <div className="modal-backdrop" role="dialog" aria-label="Replace the starter">
          <div className="modal" data-testid="reset-starter-replace">
            <header>Replace the starter?</header>
            <div className="body"><p style={{ margin: 0 }}>The files as they are now become the starter, and the starter of {s ? when(s.at) : ''} goes. Reset to starter will then put the project back to these files.</p></div>
            <footer>
              <button className="btn" onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn danger" onClick={() => void mark(true)} data-testid="reset-starter-replace-go">Replace the starter</button>
            </footer>
          </div>
        </div>
      )}
      {confirm?.kind === 'remove' && (
        <div className="modal-backdrop" role="dialog" aria-label="Remove the starter">
          <div className="modal" data-testid="reset-starter-remove-confirm">
            <header>Remove the starter?</header>
            <div className="body"><p style={{ margin: 0 }}>The starter of {s ? when(s.at) : ''} goes, and the room it takes in the restore points store is freed within about an hour. Your files and the copies kept by earlier resets stay as they are.</p></div>
            <footer>
              <button className="btn" onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn danger" onClick={() => void remove(confirm.id)} data-testid="reset-starter-remove-go">Remove the starter</button>
            </footer>
          </div>
        </div>
      )}
      {confirm?.kind === 'reset' && (
        <div className="modal-backdrop" role="dialog" aria-label="Reset to starter">
          <div className="modal" data-testid="reset-starter-confirm">
            <header>Reset to starter?</header>
            <div className="body">
              <p style={{ marginTop: 0 }}>
                These files go back to the starter. First, your version of every file that is put back or deleted is copied into a new folder,
                {' '}{info.aside ?? '.codeworks/reset'}/&lt;date and time&gt;, and CodeWorks takes a restore point, so you can undo this.
              </p>
              <ul className="restore-confirm-list">
                {confirm.items.map((i) => <li key={i.path} className={i.leftAlone ? 'muted' : undefined}><span className="mono">{i.path}</span>: {i.leftAlone ? `left alone. ${i.leftAlone.replace(/, so it was left alone\.$/, '.')}` : RESET_ACTION[i.status]}</li>)}
              </ul>
              <p className="muted">Not a clean slate: {NEVER_RECORDED.charAt(0).toLowerCase()}{NEVER_RECORDED.slice(1)}</p>
              <p className="muted" style={{ marginBottom: 0 }}>Your git history is not touched: your commits stay, and git will show the starter as a change against your last commit.</p>
            </div>
            <footer>
              <button className="btn" onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn danger" disabled={!doable} onClick={() => void doReset()} data-testid="reset-starter-go">Reset {doable} file{doable === 1 ? '' : 's'}</button>
            </footer>
          </div>
        </div>
      )}
    </section>
  );
}
