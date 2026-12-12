import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { DiffEditor } from '@monaco-editor/react';
import { api } from '../../lib/api';
import { Slot } from '../../features/Slot';
import { NEVER_RECORDED, when } from './restoreWords';

/**
 * The Changes window's Restore points tab (the feature "Restore points for project folders under ~";
 * server: services/restorePoints.ts). ~ isn't covered by the system snapshots, so CodeWorks
 * records a project's files when a prompt is sent, a checklist step is ticked, or "Take a point now" is pressed, and
 * keeps them 48 hours. Pick a point to see which files differ from now, click a file to compare, and put back one file
 * or everything; a fresh point is always taken first, so a restore can be undone.
 */

type Reason =
  | 'prompt'
  | 'step'
  | 'before-restore'
  | 'manual'
  | 'starter'
  | 'migration'
  | 'risk';
interface Pt { id: string; at: number; reason: Reason; text: string; changed: number | null; skipped?: string; lateMs?: number }
interface Listing { folder: string; enabled: boolean; refused?: string; points: Pt[]; note?: string }
type Status = 'changed' | 'removed-since' | 'added-since';
/** leftAlone: why putting it back leaves this file as it is (it isn't recorded now, or wasn't then). */
interface Change { path: string; status: Status; leftAlone?: string }
interface Compare { path: string; then: string; now: string; binary?: boolean; tooLarge?: boolean; link?: boolean; language: string; status: Status | 'same' }
interface Result { restored: Array<{ path: string; action: string }>; left?: Array<{ path: string; why: string }>; failed: Array<{ path: string; why: string }>; same: string[]; undoId: string }
interface Confirm { id: string; at: number; items: Change[]; all: boolean; undo?: boolean }

const enc = encodeURIComponent;
const REASON: Record<Reason, { icon: string; word: string }> = {
  prompt: { icon: '✎', word: 'Prompt' },
  step: { icon: '✓', word: 'Step ticked' },
  'before-restore': { icon: '↺', word: 'Before a restore' },
  manual: { icon: '●', word: 'Taken by hand' },
  starter: { icon: '⚑', word: 'The starter' },
  migration: { icon: '⛁', word: 'Before a database change' },
  risk: { icon: '⚠', word: 'Before a risky action' },
};
/** What a file's status means, said plainly, and what putting it back does to it. */
const STATUS: Record<Status, { letter: string; cls: string; word: string; action: string }> = {
  changed: { letter: 'M', cls: 'M', word: 'changed since', action: 'written back to how it was' },
  'removed-since': { letter: 'D', cls: 'D', word: 'deleted since', action: 're-created' },
  'added-since': { letter: 'A', cls: 'A', word: 'new since', action: 'deleted (it is new since then)' },
};

export { NEVER_RECORDED, when } from './restoreWords';

export default function RestorePoints({ folder, tabs, theme, fontSize, refreshSeq }: { folder: string; tabs: ReactNode; theme: string; fontSize: number; refreshSeq: number }) {
  const [list, setList] = useState<Listing | null>(null);
  const [sel, setSel] = useState<Pt | null>(null);
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [cmp, setCmp] = useState<Compare | null>(null);
  const [cmpPath, setCmpPath] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  /** Goes up at each reload of the list: a feature's section (slot restore.section) reloads with it. */
  const [seq, setSeq] = useState(0);
  const folderRef = useRef(folder);
  folderRef.current = folder;
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, kind: 'error' });

  const load = useCallback(async () => {
    if (!folder) return;
    try {
      const l = await api<Listing>(`/api/restore?folder=${enc(folder)}`);
      if (folderRef.current === folder) { setList(l); setSeq((n) => n + 1); }
    } catch (e) { fail(e); }
  }, [folder]);
  useEffect(() => { setList(null); setSel(null); setChanges(null); setCmp(null); setCmpPath(null); setResult(null); setMsg(null); void load(); }, [folder, load]);

  const loadChanges = useCallback(async (p: Pt) => {
    setChanges(null); setCmp(null); setCmpPath(null);
    try { setChanges((await api<{ changes: Change[] }>(`/api/restore/changes?folder=${enc(folder)}&id=${p.id}`)).changes); } catch (e) { fail(e); setChanges([]); }
  }, [folder]);
  const pick = (p: Pt) => { if (p.skipped) return; setSel(p); void loadChanges(p); };

  const showFile = async (p: Pt, rel: string) => {
    setCmpPath(rel); setCmp(null);
    try { setCmp(await api<Compare>(`/api/restore/file?folder=${enc(folder)}&id=${p.id}&path=${enc(rel)}`)); } catch (e) { fail(e); }
  };

  // The window's ⟳ Refresh reloads the list, and the open point's files.
  const lastSeq = useRef(refreshSeq);
  useEffect(() => {
    if (refreshSeq === lastSeq.current) return;
    lastSeq.current = refreshSeq;
    void load();
    if (sel) void loadChanges(sel);
  }, [refreshSeq, load, loadChanges, sel]);

  const toggle = async (on: boolean) => {
    setBusy('switch');
    try { await api('/api/restore/enabled', { method: 'PUT', body: { folder, on } }); await load(); } catch (e) { fail(e); }
    setBusy('');
  };
  const takeNow = async () => {
    setBusy('take');
    try {
      const r = await api<{ id?: string; skipped?: string }>('/api/restore/point', { body: { folder } });
      setMsg({ text: r.id ? 'Took a restore point of the files as they are now.' : r.skipped ?? 'No point was taken.', kind: 'info' });
      await load();
    } catch (e) { fail(e); }
    setBusy('');
  };

  /** Open the confirm dialog: for one file, or everything that differs from point `id`. */
  /** `undo`: the files the restore put back (an undo puts back only those, never everything else since). */
  const ask = async (p: { id: string; at: number }, only?: Change, undo?: string[]) => {
    if (only) { setConfirm({ id: p.id, at: p.at, items: [only], all: false }); return; }
    try {
      let items = (await api<{ changes: Change[] }>(`/api/restore/changes?folder=${enc(folder)}&id=${p.id}`)).changes;
      if (undo) items = items.filter((i) => undo.includes(i.path));
      if (!items.length) { setMsg({ text: 'Nothing to put back: the files are already the same as at that point.', kind: 'info' }); return; }
      setConfirm({ id: p.id, at: p.at, items, all: !undo, undo: !!undo });
    } catch (e) { fail(e); }
  };
  const doRestore = async () => {
    if (!confirm) return;
    const c = confirm;
    setConfirm(null); setBusy('restore');
    try {
      // Always exactly the files the dialog listed, with what it said about each: the server touches only those, and
      // reports any that changed meanwhile (a file made while the dialog was open is never deleted unseen).
      const r = await api<Result>('/api/restore', { body: { folder, id: c.id, paths: c.items.map((i) => ({ path: i.path, status: i.status })) } });
      setResult(r);
      await load();
      const fresh = sel && !c.undo ? sel : null;
      if (fresh) void loadChanges(fresh);
      else { setSel(null); setChanges(null); setCmp(null); setCmpPath(null); }
    } catch (e) { fail(e); }
    setBusy('');
  };

  const refused = list?.refused;
  const doable = confirm ? confirm.items.filter((i) => !i.leftAlone).length : 0;
  const points = list?.points ?? [];

  return (
    <div className="files-main restore" data-testid="restore-points">
      <div className="files-side">
        {tabs}
        <div className="restore-head">
          {refused ? (
            <div className="restore-refused" data-testid="restore-refused">Restore points can't be switched on for this project: {refused}</div>
          ) : (
            <>
              <label className="restore-switch" title="Record this project's files each time you send a prompt and each time a checklist step is ticked">
                <input type="checkbox" checked={!!list?.enabled} disabled={!list || busy === 'switch'} onChange={(e) => void toggle(e.target.checked)} data-testid="restore-switch" />
                <span>Restore points for this project: <b>{list?.enabled ? 'On' : 'Off'}</b></span>
              </label>
              <button className="btn sm" disabled={!list || !!busy} onClick={() => void takeNow()} data-testid="restore-take">Take a point now</button>
            </>
          )}
        </div>
        {list && !refused && <Slot name="restore.section" props={{ folder, seq, reload: () => void load() }} />}
        <div className="files-list">
          {!list && !msg && <div className="empty">Loading…</div>}
          {list && !refused && !points.length && (
            <div className="empty"><h3>No restore points yet</h3>{list.enabled ? 'One is taken each time you send a prompt, each time a checklist step is ticked, or when you press Take a point now.' : 'Switch them on above, and CodeWorks keeps a copy of this project\'s files each time you send a prompt or a step is ticked, for 48 hours.'}</div>
          )}
          {list?.note && <div className="files-banner info">{list.note}</div>}
          {points.map((p) => (
            <div key={p.id} className={`files-row restore-pt${sel?.id === p.id ? ' sel' : ''}${p.skipped ? ' skipped' : ''}`} onClick={() => pick(p)} data-testid={`point-${p.id}`}
              title={p.skipped ? p.skipped : `${REASON[p.reason].word}: ${p.text}`}>
              <span className="restore-icon" aria-hidden>{REASON[p.reason].icon}</span>
              <span className="restore-pt-body">
                <span className="sub">{when(p.at)} · {REASON[p.reason].word}</span>
                <span className="ellipsis">{p.text || '(no text)'}</span>
                <span className="sub">{p.skipped ? p.skipped : p.changed === null ? '' : p.changed === 0 ? 'Same as now' : (p.changed === 1 ? '1 file differs from now' : `${p.changed} files differ from now`)}</span>
                {p.lateMs ? <span className="sub restore-late">Taken {Math.round(p.lateMs / 1000)} s after the prompt: Claude may already have started on it.</span> : null}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="files-view">
        {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" onClick={() => setMsg(null)}>×</button></div>}
        {result && (
          <div className="files-banner info" role="status" data-testid="restore-result">
            <span>
              Put back {result.restored.length} file{result.restored.length === 1 ? '' : 's'}.
              {result.failed.length > 0 && <> {result.failed.length} could not be put back: {result.failed.map((f) => `${f.path} (${f.why})`).join('; ')}.</>}
              {(result.left?.length ?? 0) > 0 && <> Left alone: {result.left!.map((f) => `${f.path} (${f.why})`).join('; ')}</>}
            </span>
            {result.restored.length > 0 && <button className="btn sm" onClick={() => void ask({ id: result.undoId, at: Date.now() }, undefined, result.restored.map((x) => x.path))} data-testid="restore-undo">Undo this restore</button>}
            <button className="btn sm ghost" onClick={() => setResult(null)}>×</button>
          </div>
        )}
        {!sel && (
          <div className="empty" style={{ margin: 'auto', maxWidth: 480 }}>
            <h3>Restore points</h3>
            <p>A restore point is a copy of this project's files, taken each time you send a prompt and each time a checklist step is ticked, and kept for 48 hours. Your git branches and commits are never touched.</p>
            <p>Pick a point on the left to see which files are different now. Click a file to compare it, then put back that file, or everything.</p>
          </div>
        )}
        {sel && (
          <>
            <div className="files-head">
              <b className="grow ellipsis" title={sel.text}>{REASON[sel.reason].word} · {when(sel.at)}</b>
              <button className="btn sm danger" disabled={!changes?.length || !!busy} onClick={() => void ask(sel)} data-testid="restore-all">Put back everything</button>
            </div>
            <Slot name="restore.point" props={{ folder, point: { id: sel.id, at: sel.at, reason: sel.reason, text: sel.text }, seq, reload: () => void load() }} />
            <div className={`restore-files${cmpPath ? ' short' : ''}`}>
              {!changes ? <div className="empty">Loading…</div> : !changes.length ? <div className="empty">The files are the same now as at this point.</div> : changes.map((c) => (
                <div key={c.path} className={`files-row${cmpPath === c.path ? ' sel' : ''}`} onClick={() => void showFile(sel, c.path)} data-testid={`restore-file-${c.path}`}>
                  <span className={`st ${STATUS[c.status].cls}`}>{STATUS[c.status].letter}</span>
                  <span className="ellipsis grow">{c.path}</span>
                  <span className="sub" title={c.leftAlone}>{STATUS[c.status].word}{c.leftAlone ? ' · left alone' : ''}</span>
                </div>
              ))}
            </div>
            {cmpPath && (
              <>
                <div className="files-head">
                  <b className="mono ellipsis grow">{cmpPath}</b>
                  <span className="muted">left: at the point · right: now</span>
                  {changes?.find((c) => c.path === cmpPath) && (
                    <button className="btn sm" disabled={!!busy} onClick={() => void ask(sel, changes.find((c) => c.path === cmpPath))} data-testid="restore-one">Put back this file</button>
                  )}
                </div>
                {!cmp && <div className="empty">Loading…</div>}
                {cmp && (cmp.binary || cmp.tooLarge) && <div className="empty">{cmp.binary ? 'Binary file: no side-by-side comparison, but it can still be put back.' : 'Too large to compare here (over 512 KB), but it can still be put back.'}</div>}
                {cmp && !cmp.binary && !cmp.tooLarge && (
                  <div className="files-editor" data-testid="restore-diff">
                    <DiffEditor
                      original={cmp.then} modified={cmp.now} language={cmp.language} theme={theme}
                      originalModelPath={`restore-then:${sel.id}:${cmp.path}`} modifiedModelPath={`restore-now:${sel.id}:${cmp.path}`}
                      keepCurrentOriginalModel keepCurrentModifiedModel
                      options={{ readOnly: true, renderSideBySide: true, automaticLayout: true, minimap: { enabled: false }, fontSize, originalEditable: false }}
                    />
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>

      {confirm && (
        <div className="modal-backdrop" role="dialog" aria-label="Put back files">
          <div className="modal" data-testid="restore-confirm">
            <header>{confirm.undo ? 'Undo the restore?' : confirm.all ? 'Put back everything?' : 'Put back this file?'}</header>
            <div className="body">
              <p style={{ marginTop: 0 }}>
                {confirm.undo ? 'These files go back to how they were just before the restore' : `These files go back to how they were at the point of ${when(confirm.at)}`}.
                CodeWorks first takes a fresh restore point of the files as they are now, so you can undo this.
              </p>
              <ul className="restore-confirm-list">
                {confirm.items.map((i) => <li key={i.path} className={i.leftAlone ? 'muted' : undefined}><span className="mono">{i.path}</span>: {i.leftAlone ? `left alone. ${i.leftAlone.replace(/, so it was left alone\.$/, '.')}` : STATUS[i.status].action}</li>)}
              </ul>
              <p className="muted" style={{ marginBottom: 0 }}>{NEVER_RECORDED}</p>
            </div>
            <footer>
              <button className="btn" onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn danger" disabled={!doable} onClick={() => void doRestore()} data-testid="restore-confirm-go">Put back {doable} file{doable === 1 ? '' : 's'}</button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
