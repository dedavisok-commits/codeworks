import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { lazyPage } from '../../lib/lazyPage';
import { useApp } from '../../store/app';
import type { SlotProps } from '../types';

const CopyDiff = lazyPage(() => import('./CopyDiff'));

export interface CopyState { name: string; path: string; project: string; branch: string; base: string; from: string | null; at: number; exists: boolean; commits: number; toMerge?: number; uncommitted: number; sessions: string[]; projectSessions: string[]; by?: 'session'; problem?: string }
interface CopyFile { path: string; status: string; from?: string }
interface Removal { folder: string; uncommitted: string[]; branch: string; keepBranch: boolean; into: string | null; ignored: string[]; ignoredCount: number; sessions: string[]; token: string }
interface MergeResult { merged: boolean; into: string; already?: boolean; conflict?: string[]; commit?: string }

const enc = encodeURIComponent;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the copy's session is asked to do after a clash (shown to the person first; sent through Up next). */
export function settleText(c: Pick<CopyState, 'branch' | 'path'>, into: string, files: string[]): string {
  return `Merging your own copy (${c.branch}) into ${into} clashed in ${files.length ? files.join(', ') : 'some files'}, so the merge was undone and the project is as it was. ` +
    `In your copy (${c.path}), bring ${into} in (git merge ${into}), settle each clash keeping both sides' intent, run the tests, and commit. Then tell me, and I'll merge again from the Changes window.`;
}

/**
 * The Changes window's "Own copy" tab (slot changes.tab): the project's own copies, the session's own first. For one copy:
 * its files against where it started (click one for both versions side by side), Merge into the project's branch, and
 * Remove. Remove first shows exactly what goes and what is kept; Merge and Remove work only from the person's own browser.
 */
export default function CopyTab({ cwd, session }: SlotProps['changes.tab']) {
  const project = session.ownCopy?.project ?? cwd;
  const sessions = useApp((s) => s.sessions);
  const [copies, setCopies] = useState<CopyState[] | null>(null);
  const [pick, setPick] = useState<string>(session.ownCopy?.path ?? '');
  const [files, setFiles] = useState<CopyFile[] | null>(null);
  const [file, setFile] = useState<{ path: string; original: string; modified: string; binary: boolean; tooLarge: boolean } | null>(null);
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const [clash, setClash] = useState<{ into: string; files: string[] } | null>(null);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [busy, setBusy] = useState(false);
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, kind: 'error' });

  const load = useCallback(async () => {
    if (!project) return;
    try {
      const r = await api<{ copies: CopyState[] }>(`/api/own-copies?project=${enc(project)}`);
      setCopies(r.copies);
      setPick((p) => (p && r.copies.some((c) => c.path === p) ? p : r.copies[0]?.path ?? ''));
    } catch (e) { setCopies([]); fail(e); }
  }, [project]);
  useEffect(() => { void load(); }, [load]);
  const copy = copies?.find((c) => c.path === pick) ?? null;
  const loadFiles = useCallback(async () => {
    setFiles(null); setFile(null);
    if (!pick) return;
    try { setFiles((await api<{ files: CopyFile[] }>(`/api/own-copies/compare?copy=${enc(pick)}`)).files); } catch (e) { setFiles([]); fail(e); }
  }, [pick]);
  useEffect(() => { setClash(null); void loadFiles(); }, [loadFiles]);

  const open = async (p: string) => {
    try { setFile({ path: p, ...(await api<{ original: string; modified: string; binary: boolean; tooLarge: boolean }>(`/api/own-copies/diff?copy=${enc(pick)}&path=${enc(p)}`)) }); } catch (e) { fail(e); }
  };
  const refresh = async () => { setMsg(null); await load(); await loadFiles(); };

  const merge = async () => {
    if (!copy) return;
    const others = copy.projectSessions.length ? `\n\nSessions running in the project itself now: ${copy.projectSessions.join(', ')}. The merge changes their files under them; tell them, or merge when they are done.` : '';
    if (!window.confirm(`Merge the ${plural(copy.toMerge ?? copy.commits, 'commit')} on ${copy.branch} into the branch the project folder has checked out${copy.from ? ` (it was ${copy.from} when the copy was made)` : ''}? This makes a merge commit in the project. Work not committed in the copy is not merged.${others}`)) return;
    setBusy(true); setMsg(null); setClash(null);
    try {
      const r = await api<MergeResult>('/api/own-copies/merge', { body: { copy: copy.path } });
      if (r.conflict) setClash({ into: r.into, files: r.conflict });
      else setMsg({ text: r.already ? `Nothing to merge: everything on ${copy.branch} is already in ${r.into}.` : `Merged ${copy.branch} into ${r.into}.`, kind: 'info' });
      await load();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const askRemove = async () => {
    if (!copy) return;
    setMsg(null);
    try { setRemoval(await api<Removal>(`/api/own-copies/removal?copy=${enc(copy.path)}`)); } catch (e) { fail(e); }
  };
  const remove = async () => {
    if (!copy || !removal) return;
    setBusy(true);
    try {
      const r = await api<{ keptBranch: string | null; savedCommit: string | null }>('/api/own-copies/remove', { body: { copy: copy.path, token: removal.token } });
      setRemoval(null);
      setMsg({ text: `Removed the copy's folder.${r.savedCommit ? ' Its uncommitted work was saved as a commit first.' : ''}${r.keptBranch ? ` Its work is kept on branch ${r.keptBranch}.` : ' Its branch went too: everything on it is in the project.'}`, kind: 'info' });
      setPick('');
      await load();
    } catch (e) { setRemoval(null); fail(e); } finally { setBusy(false); }
  };
  const settle = async () => {
    if (!copy || !clash) return;
    const text = settleText(copy, clash.into, clash.files);
    const target = sessions.find((s) => s.tmux && copy.sessions.includes(s.tmux));
    if (!target) { setMsg({ text: 'No session runs in this copy now. Start one there (New session, the copy\'s folder) and ask it to settle the clash.', kind: 'error' }); return; }
    if (!window.confirm(`Line this up in ${target.tmux}'s Up next? It is sent as a normal message when the session is free:\n\n${text}`)) return;
    try {
      const r = await api<{ job: { id: string } }>(`/api/sessions/${enc(target.id)}/up-next`, { body: { text } });
      setMsg({ text: `Lined up in ${target.tmux}'s Up next as ${r.job.id}.`, kind: 'info' });
      setClash(null);
    } catch (e) { fail(e); }
  };

  return (
    <div className="own-copies" data-testid="own-copies-tab" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 8, minHeight: 0, flex: 1, overflow: 'auto' }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <b>Own copies</b>
        {copies && copies.length > 0 && (
          <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Own copy" data-testid="own-copy-pick">
            {copies.map((c) => <option key={c.path} value={c.path}>{c.branch}{c.path === session.ownCopy?.path ? ' (this session\'s)' : ''}</option>)}
          </select>
        )}
        <span style={{ flex: 1 }} />
        <button className="btn sm" onClick={() => void refresh()}>⟳ Refresh</button>
      </div>
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" onClick={() => setMsg(null)} aria-label="Close">×</button></div>}
      {!copies ? <div className="empty">Loading…</div> : !copies.length ? (
        <div className="empty" data-testid="own-copies-none"><h3>No own copies</h3>Start a session with <b>Work in its own copy</b> ticked in New session: it gets a copy of this project on a branch of its own.</div>
      ) : copy && (
        <>
          <div className="muted" data-testid="own-copy-state">
            {copy.path} · branch {copy.branch} · {plural(copy.commits, 'commit')} since it was made{copy.commits && copy.toMerge !== undefined && copy.toMerge !== copy.commits ? (copy.toMerge ? ` (${copy.toMerge} not in the project yet)` : ' (all in the project)') : ''}{copy.uncommitted ? ` · ${plural(copy.uncommitted, 'file')} not committed` : ''}
            {copy.sessions.length ? ` · running here: ${copy.sessions.join(', ')}` : ''}{copy.by === 'session' ? ' · made for a Claude session' : ''}{!copy.exists && !copy.problem ? ' · its folder is gone' : ''}
          </div>
          {copy.problem && <div className="files-banner warn" role="alert" data-testid="own-copy-problem">{copy.problem}</div>}
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn sm primary" disabled={busy || !copy.exists || !(copy.toMerge ?? copy.commits)} title={!copy.commits ? 'Nothing committed in the copy yet' : (copy.toMerge ?? copy.commits) ? undefined : 'Everything on its branch is already in the project'} onClick={() => void merge()} data-testid="own-copy-merge">Merge into the project</button>
            <button className="btn sm" disabled={busy} onClick={() => void askRemove()} data-testid="own-copy-remove">Remove the copy…</button>
          </div>
          {clash && (
            <div className="files-banner warn" role="alert" data-testid="own-copy-clash" style={{ display: 'block' }}>
              The merge clashed in {clash.files.join(', ') || 'some files'}, so it was undone: the project is as it was.
              <div className="muted" style={{ marginTop: 4 }}>A project whose git settings name a merge program of its own (a merge driver) always clashes here on those files: CodeWorks never runs a program a repository names.</div>
              <div style={{ marginTop: 6 }}><button className="btn sm" onClick={() => void settle()} data-testid="own-copy-settle">Ask the copy's session to settle it (Up next)…</button></div>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, minHeight: 0, flex: 1 }}>
            <div style={{ minWidth: 200, maxWidth: 320, overflow: 'auto' }} data-testid="own-copy-files">
              {!files ? <div className="empty">Loading…</div> : !files.length ? <div className="empty">No changes since the copy was made.</div> : files.map((f) => (
                <div key={f.path} className={`files-row${file?.path === f.path ? ' sel' : ''}`} onClick={() => void open(f.path)} role="button" tabIndex={0}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void open(f.path); } }}>
                  <span className={`st ${f.status === '?' ? 'q' : f.status}`}>{f.status}</span><span className="ellipsis">{f.from ? `${f.from} → ${f.path}` : f.path}</span>
                </div>
              ))}
            </div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
              {!file ? <div className="empty">Click a file: where the copy started on the left, the copy now on the right.</div>
                : file.binary ? <div className="empty">Binary file: no text diff.</div>
                  : file.tooLarge ? <div className="empty">File too large to diff here.</div>
                    : <Suspense fallback={<div className="empty">Loading diff…</div>}><CopyDiff original={file.original} modified={file.modified} path={`${pick}/${file.path}`} /></Suspense>}
            </div>
          </div>
        </>
      )}
      {removal && copy && <RemoveDialog removal={removal} busy={busy} onCancel={() => setRemoval(null)} onRemove={() => void remove()} />}
    </div>
  );
}

/** Exactly what Remove does, before it does it. Esc or Cancel closes it; nothing is removed until Remove the copy is pressed. */
function RemoveDialog({ removal, busy, onCancel, onRemove }: { removal: Removal; busy: boolean; onCancel(): void; onRemove(): void }) {
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => { box.current?.focus(); }, []);
  const running = removal.sessions.length > 0;
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={box} tabIndex={-1} className="modal" role="dialog" aria-modal="true" aria-label="Remove the own copy" style={{ maxWidth: 640, outline: 'none' }}
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }} data-testid="own-copy-remove-dialog">
        <header>Remove the own copy?</header>
        <div className="body">
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            <li>The folder <span className="mono">{removal.folder}</span> is removed (through git).</li>
            {removal.uncommitted.length > 0 && <li>{plural(removal.uncommitted.length, 'file')} not committed there {removal.uncommitted.length === 1 ? 'is' : 'are'} first saved as a commit on {removal.branch}: {removal.uncommitted.slice(0, 10).map((l) => l.slice(3)).join(', ')}{removal.uncommitted.length > 10 ? ', …' : ''}.</li>}
            <li>Its own <span className="mono">.codeworks</span> folder (the session's step checklist, and files sent to it) goes with the folder.</li>
            <li>{removal.keepBranch ? <>Its branch is kept, renamed <span className="mono">cw-kept/{removal.branch.replace(/^cw\//, '')}</span>, so nothing committed is lost.</> : <>Its branch {removal.branch} goes too: everything on it is already in {removal.into ?? 'the project'}.</>}</li>
            {removal.ignoredCount > 0 && <li>Files git ignores go with the folder, not kept anywhere ({removal.ignoredCount}): {removal.ignored.join(', ')}{removal.ignoredCount > removal.ignored.length ? ', …' : ''}</li>}
          </ul>
          {running && <p className="files-banner warn" role="alert">A session is still running in this copy ({removal.sessions.join(', ')}). End it first.</p>}
        </div>
        <footer>
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className="btn danger" disabled={busy || running} onClick={onRemove} data-testid="own-copy-remove-go">Remove the copy</button>
        </footer>
      </div>
    </div>
  );
}
