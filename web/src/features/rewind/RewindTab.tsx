import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import { NEVER_RECORDED, when } from '../../panels/Files/restoreWords';
import { useFeatureOn } from '../state';
import type { SlotProps } from '../types';

/**
 * The Changes window's Rewind tab (server: server/src/features/rewind/). One list, newest first,
 * of the session's own messages, the restore points they took and the project's commits. Pick a moment to see what is
 * kept for it, then "Put the files back to here": the same confirm list as the Restore points tab, through its restore
 * (a before-restore point first, so it can be undone). Only the files move; the conversation stays, and the tab says how
 * to go back in it with Claude Code's own /rewind (no keys are pressed for it).
 */

type Kind = 'message' | 'commit' | 'step';
export interface Moment { kind: Kind; at: number; text: string; n: number; fromNewest?: number; point?: { id: string; at: number; changed: number | null; lateMs?: number }; skipped?: string; hash?: string }
export interface Rail {
  session: string; folder: string | null; enabled: boolean; refused?: string; note?: string; working: boolean; others: string[];
  messages: number | null; keepMs: number; moments: Moment[];
}
type Status = 'changed' | 'removed-since' | 'added-since';
interface Change { path: string; status: Status; leftAlone?: string }
interface Result { restored: Array<{ path: string; action: string }>; left?: Array<{ path: string; why: string }>; failed: Array<{ path: string; why: string }>; undoId: string }
interface Confirm { id: string; at: number; items: Change[]; undo?: boolean; label: string }

const enc = encodeURIComponent;
const ACTION: Record<Status, string> = { changed: 'written back to how it was', 'removed-since': 're-created', 'added-since': 'deleted (it is new since then)' };
/** 1st, 2nd, 3rd, 4th… */
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
/** A message's place, as the row says it: "1 of 4" when the whole log was read, else counted from the newest. */
export const messagePlace = (m: Moment, total: number | null) => (total !== null ? `Your message ${m.n} of ${total}` : `Your message, the ${ordinal(m.fromNewest ?? 1)} from the newest`);
const hours = (ms: number) => Math.max(1, Math.round(ms / 3_600_000));

/** What is kept for a moment's files, in plain words. */
export function filesWord(m: Moment, keepMs: number, enabled: boolean, now = Date.now()): string {
  if (m.kind === 'commit') return '';
  if (m.point) {
    const age = now - m.point.at;
    const diff = m.point.changed === null ? '' : m.point.changed === 0 ? ' · same as now' : ` · ${m.point.changed} file${m.point.changed === 1 ? '' : 's'} differ from now`;
    return `Files: copy kept from ${age < 3_600_000 ? 'less than an hour' : `${hours(age)} hour${hours(age) === 1 ? '' : 's'}`} ago${diff}`;
  }
  if (now - m.at > keepMs) return `Files: none, older than ${hours(keepMs)} hours (copies are kept ${hours(keepMs)} hours)`;
  if (m.skipped) return `Files: no copy was taken for this message. ${m.skipped}`;
  return enabled ? 'Files: no copy was taken for this message (sent while Claude was working, or restore points were off then)' : 'Files: none (restore points are off for this project)';
}

export default function RewindTab({ session }: SlotProps['changes.tab']) {
  const [rail, setRail] = useState<Rail | null>(null);
  const [sel, setSel] = useState<Moment | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, kind: 'error' });
  const copiesOn = useFeatureOn('own-copies');
  /** The fork box open for a message: whether its files come too (only when a copy of them was kept). */
  const [forking, setForking] = useState<{ m: Moment; withFiles: boolean } | null>(null);
  const forkNow = async () => {
    if (!forking || !rail?.folder) return;
    const f = forking;
    setForking(null); setBusy(true); setMsg(null);
    try {
      const r = await api<{ tmux: string; copy: { name: string; branch: string }; files: { put: boolean; written: number; failed: unknown[]; notInPoint: string[] } }>('/api/rewind/fork', { body: { session: session.id, n: f.m.n, folder: rail.folder, withFiles: f.withFiles } });
      const fl = r?.files;
      setMsg({ text: `Started ${r?.tmux ?? 'a new session'} in own copy ${r?.copy?.name ?? ''} (branch ${r?.copy?.branch ?? ''}), with a brief of the conversation up to that message.${fl?.put ? ` Its files were put back to that moment (${fl.written} written${Array.isArray(fl.failed) && fl.failed.length ? `, ${fl.failed.length} couldn't be` : ''}).` : ' Its files are as they are now.'} This session didn't move.`, kind: 'info' });
    } catch (e) { fail(e); }
    setBusy(false);
  };

  const load = useCallback(async () => {
    try {
      const r = await api<Partial<Rail> | null>(`/api/rewind?session=${enc(session.id)}`);
      // Whatever came back is read field by field: a stand-in or an older server never breaks the tab.
      const o = r && typeof r === 'object' ? r : {};
      setRail({
        session: session.id, folder: typeof o.folder === 'string' ? o.folder : null, enabled: o.enabled === true, working: o.working === true,
        others: Array.isArray(o.others) ? o.others.filter((x): x is string => typeof x === 'string') : [], messages: typeof o.messages === 'number' ? o.messages : null,
        keepMs: typeof o.keepMs === 'number' ? o.keepMs : 48 * 3_600_000, moments: Array.isArray(o.moments) ? o.moments : [],
        ...(typeof o.refused === 'string' ? { refused: o.refused } : {}), ...(typeof o.note === 'string' ? { note: o.note } : {}),
      });
    } catch (e) { fail(e); }
  }, [session.id]);
  useEffect(() => { setRail(null); setSel(null); setResult(null); setMsg(null); void load(); }, [load]);

  const turnOn = async () => {
    if (!rail?.folder) return;
    setBusy(true);
    try { await api('/api/restore/enabled', { method: 'PUT', body: { folder: rail.folder, on: true } }); await load(); } catch (e) { fail(e); }
    setBusy(false);
  };

  /** The confirm list for a point (undo: only the files the restore put back). */
  const ask = async (p: { id: string; at: number }, label: string, undo?: string[]) => {
    if (!rail?.folder) return;
    try {
      const got = (await api<{ changes?: Change[] }>(`/api/restore/changes?folder=${enc(rail.folder)}&id=${enc(p.id)}`)).changes;
      let items = Array.isArray(got) ? got : [];
      if (undo) items = items.filter((i) => undo.includes(i.path));
      if (!items.length) { setMsg({ text: 'Nothing to put back: the files are already the same as then.', kind: 'info' }); return; }
      setConfirm({ id: p.id, at: p.at, items, undo: !!undo, label });
    } catch (e) { fail(e); }
  };
  const go = async () => {
    if (!confirm) return;
    const c = confirm;
    setConfirm(null); setBusy(true); setMsg(null);
    try {
      setResult(await api<Result>('/api/rewind/restore', { body: { session: session.id, folder: rail?.folder, point: c.id, paths: c.items.map((i) => ({ path: i.path, status: i.status })) } }));
      await load();
    } catch (e) { fail(e); }
    setBusy(false);
  };

  const doable = confirm ? confirm.items.filter((i) => !i.leftAlone).length : 0;
  const canPut = !!rail && !rail.working && !rail.refused && !busy;
  const label = (m: Moment) => (m.kind === 'message' ? `just before your message ${m.fromNewest === 1 ? '(the newest)' : `(the ${ordinal(m.fromNewest ?? 1)} from the newest)`}` : m.kind === 'step' ? 'the ticked step' : 'the commit');

  return (
    <div className="rewind" data-testid="rewind" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div className="files-head">
        <b className="grow">Rewind: files only, from CodeWorks&apos; copies</b>
        <button className="btn sm" onClick={() => void load()} disabled={busy}>⟳ Reload</button>
        <button className="btn sm ghost" onClick={() => openHelp('rewind')}>How it works</button>
      </div>
      <div className="files-banner info" data-testid="rewind-what-moves">
        Putting files back changes only the project&apos;s files. The conversation stays where it is: Claude still remembers what came after. To go
        back in the conversation too, type <span className="mono">/rewind</span> in the Terminal and pick the same message there.
      </div>
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" aria-label="Close" onClick={() => setMsg(null)}>×</button></div>}
      {rail?.note && <div className="files-banner info" data-testid="rewind-note">{rail.note}</div>}
      {rail?.refused && <div className="files-banner warn" data-testid="rewind-refused">CodeWorks can&apos;t keep copies of this project&apos;s files: {rail.refused}</div>}
      {rail && rail.folder && !rail.refused && !rail.enabled && (
        <div className="files-banner info" data-testid="rewind-off">
          Restore points are off for this project, so there are no copies of its files to go back to.
          <button className="btn sm" disabled={busy} onClick={() => void turnOn()} data-testid="rewind-turn-on">Turn on restore points</button>
        </div>
      )}
      {rail?.working && <div className="files-banner warn" data-testid="rewind-working">Claude is working in this session. Files can be put back once it finishes its turn.</div>}
      {rail && rail.others.length > 0 && (
        <div className="files-banner warn" data-testid="rewind-others">
          Other sessions use this project folder too ({rail.others.join(', ')}): putting files back changes them for those sessions as well.
        </div>
      )}
      {result && (
        <div className="files-banner info" role="status" data-testid="rewind-result">
          <span>
            Put back {result.restored.length} file{result.restored.length === 1 ? '' : 's'}.
            {result.failed.length > 0 && <> {result.failed.length} could not be put back: {result.failed.map((f) => `${f.path} (${f.why})`).join('; ')}.</>}
            {(result.left?.length ?? 0) > 0 && <> Left alone: {result.left!.map((f) => `${f.path} (${f.why})`).join('; ')}</>}
          </span>
          {result.restored.length > 0 && <button className="btn sm" disabled={!canPut} onClick={() => void ask({ id: result.undoId, at: Date.now() }, 'just before the rewind', result.restored.map((x) => x.path))} data-testid="rewind-undo">Undo this rewind</button>}
          <button className="btn sm ghost" aria-label="Close" onClick={() => setResult(null)}>×</button>
        </div>
      )}
      {!rail && !msg && <div className="empty">Loading…</div>}
      {rail && !rail.moments.length && <div className="empty"><h3>Nothing to rewind to yet</h3>This session has no messages or commits CodeWorks can see.</div>}
      {rail && rail.moments.length > 0 && <div className="files-list" style={{ flex: 1, overflow: 'auto' }} role="list" aria-label="Moments of this session, newest first">
        {rail?.moments.map((m) => {
          const key = `${m.kind}:${m.at}:${m.hash ?? m.point?.id ?? m.n}`;
          const open = sel && `${sel.kind}:${sel.at}:${sel.hash ?? sel.point?.id ?? sel.n}` === key;
          return (
            <div key={key} role="listitem" className={`files-row restore-pt${open ? ' sel' : ''}`} data-testid={`moment-${m.kind}-${m.n}`}>
              <button className="btn ghost" style={{ textAlign: 'left', flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'stretch' }} onClick={() => setSel(open ? null : m)} aria-expanded={!!open}>
                <span className="sub">
                  {when(m.at)} · {m.kind === 'message' ? messagePlace(m, rail.messages) : m.kind === 'step' ? `Step ticked${m.n ? ` (during message ${m.n})` : ''}` : `Commit ${m.hash?.slice(0, 7)}${m.n ? ` (during message ${m.n})` : ''}`}
                </span>
                <span className="ellipsis">{m.text || '(no text)'}</span>
                {m.kind !== 'commit' && <span className="sub">{filesWord(m, rail.keepMs, rail.enabled)}</span>}
              </button>
              {open && (
                <div className="rewind-actions" style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 8px' }}>
                  {m.point && m.point.changed !== 0 && (
                    <button className="btn sm danger" disabled={!canPut} onClick={() => void ask(m.point!, label(m))} data-testid="rewind-put-back">
                      Put the files back to {m.kind === 'message' ? 'just before this message' : 'this step'}
                    </button>
                  )}
                  {m.kind === 'message' && copiesOn && rail.folder && (
                    <button className="btn sm" disabled={busy} onClick={() => setForking({ m, withFiles: !!m.point })} data-testid="rewind-fork">Start a new session from here…</button>
                  )}
                  {m.kind === 'message' && <span className="sub" data-testid="rewind-hint">In the conversation: type /rewind in the Terminal and pick the message that starts &ldquo;{m.text.slice(0, 40)}&rdquo;, the {ordinal(m.fromNewest ?? 1)} of your messages counted from the newest (slash commands don&apos;t count).</span>}
                  {m.kind === 'commit' && <span className="sub">A commit is history git keeps: look at it in the Commits tab. The rail never checks files out of git.</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>}

      {forking && (
        <div className="modal-backdrop" role="dialog" aria-label="Start a new session from here">
          <div className="modal" data-testid="rewind-fork-confirm">
            <header>Start a new session from just before this message?</header>
            <div className="body">
              <p style={{ marginTop: 0 }}>
                CodeWorks makes a new own copy of the project and starts a session in it. Its first message is a brief of this
                conversation up to just before &ldquo;{forking.m.text.slice(0, 80)}&rdquo;. This session, its files and its conversation stay exactly as they are.
              </p>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={forking.withFiles} disabled={!forking.m.point} onChange={(e) => setForking({ ...forking, withFiles: e.target.checked })} data-testid="rewind-fork-files" />
                {forking.m.point ? 'Put the copy\'s files back to how they were just before that message' : 'No copy of the files was kept for that message: the copy starts with the files as they are now'}
              </label>
              <p className="muted" style={{ marginBottom: 0 }}>The new session is an ordinary own-copy session: merge or remove it from the Changes window&apos;s Own copy tab.</p>
            </div>
            <footer>
              <button className="btn" onClick={() => setForking(null)}>Cancel</button>
              <button className="btn primary" disabled={busy} onClick={() => void forkNow()} data-testid="rewind-fork-go">Start the new session</button>
            </footer>
          </div>
        </div>
      )}

      {confirm && (
        <div className="modal-backdrop" role="dialog" aria-label="Put back files">
          <div className="modal" data-testid="rewind-confirm">
            <header>{confirm.undo ? 'Undo the rewind?' : `Put the files back to ${confirm.label}?`}</header>
            <div className="body">
              <p style={{ marginTop: 0 }}>
                {confirm.undo ? 'These files go back to how they were just before the rewind.' : `These files go back to how they were at ${when(confirm.at)}.`}
                {' '}Only files move: the conversation stays where it is. CodeWorks first takes a fresh restore point of the files as they are now, so you can undo this.
              </p>
              <ul className="restore-confirm-list">
                {confirm.items.map((i) => <li key={i.path} className={i.leftAlone ? 'muted' : undefined}><span className="mono">{i.path}</span>: {i.leftAlone ? `left alone. ${i.leftAlone.replace(/, so it was left alone\.$/, '.')}` : ACTION[i.status]}</li>)}
              </ul>
              <p className="muted" style={{ marginBottom: 0 }}>{NEVER_RECORDED}</p>
            </div>
            <footer>
              <button className="btn" onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn danger" disabled={!doable || busy} onClick={() => void go()} data-testid="rewind-confirm-go">Put back {doable} file{doable === 1 ? '' : 's'}</button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
