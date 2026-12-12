import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { openHelp } from '../../help/open';
import { when } from '../../panels/Files/restoreWords';
import type { WindowProps } from '../types';

/**
 * The Replay window (server: server/src/features/replay/). Pick a session of this project (this one to start
 * with), then drag the bar, or press Back and Next, to step through it moment by moment: each message, each of Claude's
 * replies and steps. A step opens to what it did and what came back, an edit to its removed and added lines, and a
 * message to the files as they stood just before it, while CodeWorks still has that copy. Everything comes masked from the
 * server; nothing is run and no usage is spent. The top says what the replay is built from and what is missing.
 */

type TickKind = 'message' | 'reply' | 'step' | 'note';
type FilesState = 'kept' | 'gone' | 'none' | 'off' | 'elsewhere' | 'unread';
export interface Tick { i: number; kind: TickKind; at: number; label: string; text?: string; tool?: string; name?: string; failed?: boolean; files?: FilesState; point?: string; changed?: number | null; skipped?: string }
export interface Replay { session: string; source: 'log' | 'journal' | 'none'; folder: string | null; notes: string[]; ticks: Tick[]; droppedTicks: number; keepMs: number }
interface StepField { label: string; value: string }
interface EditPart { removed: string; added: string; cut: boolean }
interface Step { name: string; fields: StepField[]; output: string; failed: boolean; cut: boolean; withheld?: string; done: boolean; edit: { path: string; parts: EditPart[]; withheld?: string; partsLeftOut?: number } | null }
interface FileShown { path: string; text: string; cut: boolean; withheld?: string; note?: string }
interface Past { id: string; title: string; startedAt: number; lastActivity: number }

const enc = encodeURIComponent;
/** How long a step waits after the last move of the bar before its detail is asked for. */
export const STEP_WAIT_MS = 250;
const KIND_WORD: Record<TickKind, string> = { message: 'Your message', reply: 'Claude', step: 'Step', note: 'Note' };

/** What there is of the project's files at a message, in plain words. */
export function filesWord(t: Tick, keepMs: number): string {
  switch (t.files) {
    case 'kept': return t.changed === 0 ? 'Files: a copy from just before this message is kept (the same as now).' : `Files: a copy from just before this message is kept${typeof t.changed === 'number' ? ` (${t.changed} file${t.changed === 1 ? '' : 's'} differ from now)` : ''}.`;
    case 'gone': return `Files: no copy. Copies of the files are kept ${Math.round(keepMs / 3_600_000)} hours, and this moment is older (whether or not restore points were on then).`;
    case 'unread': return "Files: CodeWorks couldn't read this project's copies (the note at the top says why).";
    case 'none': return t.skipped ? `Files: no copy was taken for this message. ${t.skipped}` : 'Files: no copy was taken for this message (sent while Claude was working, or restore points were off then).';
    case 'off': return 'Files: none (restore points are off for this project).';
    case 'elsewhere': return 'Files: CodeWorks keeps no copies of this session\'s files.';
    default: return '';
  }
}

export default function ReplayWindow({ session }: WindowProps) {
  const [pick, setPick] = useState(session.id);
  const [past, setPast] = useState<Past[]>([]);
  useEffect(() => {
    if (!session.project) return;
    let gone = false;
    api<{ sessions?: Past[] }>(`/api/history?project=${enc(session.project)}&limit=50&tests=hide`)
      .then((r) => { if (!gone) setPast(Array.isArray(r?.sessions) ? r.sessions : []); }).catch(() => undefined);
    return () => { gone = true; };
  }, [session.project]);
  const choices = [{ id: session.id, title: 'This session' }, ...past.filter((p) => p.id !== session.id).map((p) => ({ id: p.id, title: `${p.title || p.id.slice(0, 8)} · ${new Date(p.lastActivity || p.startedAt).toLocaleDateString()}` }))];
  return (
    <div className="replay" data-testid="replay" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, padding: 8, gap: 6 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', flex: 1, minWidth: 0 }}>
          <span>Replay</span>
          <select value={pick} onChange={(e) => setPick(e.target.value)} data-testid="replay-pick" style={{ flex: 1, minWidth: 0 }}>
            {choices.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
        </label>
        <button className="btn sm ghost" onClick={() => openHelp('replay')}>How it works</button>
      </div>
      <ReplayOf key={pick} id={pick} />
    </div>
  );
}

export function ReplayOf({ id }: { id: string }) {
  const [r, setR] = useState<Replay | null>(null);
  const [at, setAt] = useState(0);
  const [err, setErr] = useState('');
  const load = useCallback(async () => {
    try {
      const got = await api<Partial<Replay> | null>(`/api/replay?session=${enc(id)}`);
      const o = got && typeof got === 'object' ? got : {};
      const ticks = Array.isArray(o.ticks) ? o.ticks : [];
      setR({ session: id, source: o.source ?? 'none', folder: typeof o.folder === 'string' ? o.folder : null, notes: Array.isArray(o.notes) ? o.notes : [], ticks, droppedTicks: o.droppedTicks ?? 0, keepMs: o.keepMs ?? 48 * 3_600_000 });
      setAt(Math.max(0, ticks.length - 1));
      setErr('');
    } catch (e) { setErr((e as Error).message); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  if (err) return <div className="files-banner warn" role="status">{err}</div>;
  if (!r) return <div className="empty">Loading…</div>;
  const t = r.ticks[at];
  return (
    <>
      {r.notes.map((n) => <div key={n} className="files-banner info" data-testid="replay-note">{n}</div>)}
      {r.ticks.length > 0 && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button className="btn sm" disabled={at <= 0} onClick={() => setAt(at - 1)} data-testid="replay-back">◀ Back</button>
          <input
            type="range" min={0} max={r.ticks.length - 1} value={at} onChange={(e) => setAt(Number(e.target.value))} style={{ flex: 1 }}
            aria-label="Moment in the session" aria-valuetext={t ? `${at + 1} of ${r.ticks.length}: ${KIND_WORD[t.kind]}` : undefined} data-testid="replay-bar"
          />
          <button className="btn sm" disabled={at >= r.ticks.length - 1} onClick={() => setAt(at + 1)} data-testid="replay-next">Next ▶</button>
          <span className="sub" data-testid="replay-where">{at + 1} of {r.ticks.length}</span>
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flex: 1, minHeight: 0 }}>
        {r.ticks.length > 0 && (
          <div className="files-list" role="list" aria-label="Moments of the session" style={{ width: '38%', minWidth: 180, overflow: 'auto' }}>
            {r.ticks.map((x) => (
              <button key={x.i} role="listitem" className={`files-row${x.i === at ? ' sel' : ''}`} style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', textAlign: 'left', width: '100%' }}
                onClick={() => setAt(x.i)} data-testid={`replay-tick-${x.i}`} aria-current={x.i === at}>
                <span className="sub">{when(x.at)} · {KIND_WORD[x.kind]}{x.kind === 'step' && x.failed ? ' (failed)' : ''}</span>
                <span className="ellipsis">{x.label || '(no text)'}</span>
              </button>
            ))}
          </div>
        )}
        <div style={{ flex: 1, minWidth: 0, overflow: 'auto' }} data-testid="replay-detail">
          {t ? <TickDetail key={`${id}:${t.i}`} session={id} tick={t} keepMs={r.keepMs} /> : <div className="empty">Nothing to replay.</div>}
        </div>
      </div>
    </>
  );
}

const pre = { whiteSpace: 'pre-wrap' as const, margin: 0, padding: 6, fontSize: 12, borderRadius: 4, overflowWrap: 'anywhere' as const };

function TickDetail({ session, tick, keepMs }: { session: string; tick: Tick; keepMs: number }) {
  const [step, setStep] = useState<Step | null>(null);
  const [files, setFiles] = useState<Array<{ path: string; status: string; open?: boolean }> | null>(null);
  const [file, setFile] = useState<FileShown | null>(null);
  const [err, setErr] = useState('');
  const fail = (e: unknown) => setErr((e as Error).message);
  useEffect(() => {
    if (tick.kind !== 'step' || !tick.tool) return;
    // Asked for once the bar has stopped a moment; an answer for a moment no longer shown is dropped.
    let stale = false;
    const timer = setTimeout(() => {
      api<Step>(`/api/replay/step?session=${enc(session)}&tool=${enc(tick.tool!)}`).then((s) => { if (!stale) setStep(s); }).catch((e) => { if (!stale) fail(e); });
    }, STEP_WAIT_MS);
    return () => { stale = true; clearTimeout(timer); };
  }, [session, tick]);
  const showFiles = () => { if (tick.point) api<{ changes?: Array<{ path: string; status: string; open?: boolean }> }>(`/api/replay/file-list?session=${enc(session)}&point=${enc(tick.point)}`).then((r) => setFiles(Array.isArray(r.changes) ? r.changes : [])).catch(fail); };
  const showFile = (p: string) => { if (tick.point) api<FileShown>(`/api/replay/file?session=${enc(session)}&point=${enc(tick.point)}&path=${enc(p)}`).then(setFile).catch(fail); };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <b>{KIND_WORD[tick.kind]} · {when(tick.at)}</b>
      {err && <div className="files-banner warn" role="status">{err}</div>}
      {tick.text !== undefined && <pre style={pre} data-testid="replay-text">{tick.text}</pre>}
      {tick.kind === 'note' && <p style={{ margin: 0 }}>{tick.label}</p>}
      {tick.kind === 'step' && !tick.tool && <p className="sub" style={{ margin: 0 }}>{tick.label} (only its one-line label was kept)</p>}
      {step && (
        <div data-testid="replay-step">
          {step.fields.map((f) => <div key={f.label + f.value}><span className="sub">{f.label}: </span><span className="mono">{f.value}</span></div>)}
          {step.edit && (step.edit.withheld ? <p className="sub">{step.edit.withheld}</p> : step.edit.parts.map((p, k) => (
            <div key={k} data-testid="replay-edit">
              {p.removed && <pre style={{ ...pre, background: 'rgba(220,38,38,.12)' }} aria-label="Lines removed">{p.removed.split('\n').map((l) => `- ${l}`).join('\n')}</pre>}
              {p.added && <pre style={{ ...pre, background: 'rgba(22,163,74,.12)' }} aria-label="Lines added">{p.added.split('\n').map((l) => `+ ${l}`).join('\n')}</pre>}
              {p.cut && <span className="sub">Cut short here.</span>}
            </div>
          )))}
          {step.edit?.partsLeftOut ? <p className="sub">{step.edit.partsLeftOut} more changes in this edit aren&apos;t shown.</p> : null}
          {step.withheld ? <p className="sub">{step.withheld}</p> : step.output && <pre style={pre} aria-label="What came back">{step.output}</pre>}
          {!step.done && <p className="sub">This step had no result in the log.</p>}
        </div>
      )}
      {tick.kind === 'message' && tick.files && (
        <div>
          <span className="sub" data-testid="replay-files">{filesWord(tick, keepMs)}</span>
          {tick.files === 'kept' && tick.changed !== 0 && !files && <button className="btn sm" onClick={showFiles} data-testid="replay-show-files">Show the files that differ from now</button>}
          {files && (
            <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
              {files.length ? files.map((f) => <li key={f.path}>{f.open === false ? <span className="mono">{f.path}</span> : <button className="btn sm ghost mono" onClick={() => showFile(f.path)}>{f.path}</button>} <span className="sub">({f.status === 'added-since' ? 'not there yet then' : f.status === 'removed-since' ? 'deleted since' : 'changed since'})</span></li>) : <li>None: the files are the same as now.</li>}
            </ul>
          )}
          {file && (
            <div data-testid="replay-file">
              <b className="mono">{file.path}</b> <span className="sub">as it was just before this message</span>
              {file.withheld || file.note ? <p className="sub">{file.withheld ?? file.note}</p> : <pre style={pre}>{file.text}</pre>}
              {file.cut && <span className="sub">Cut short here.</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
