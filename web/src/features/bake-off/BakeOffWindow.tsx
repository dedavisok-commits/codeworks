import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import type { WindowProps } from '../types';

export interface JudgeResult { state: 'pass' | 'fail' | 'not-run'; exitCode: number | null; timedOut: boolean; reading: string | null; tail: string; durationMs: number; at: number; command: string; sandboxed: boolean; why?: string }
export interface LaneView {
  copy: string; name: string; branch: string; sessionId: string; tmux: string; model: string; effort: string; note: string; judge?: JudgeResult; kept?: boolean;
  status?: string; exists?: boolean; commits?: number; uncommitted?: number; files?: number; added?: number; removed?: number; tokens?: number | null; tookMs?: number | null; judgeStale?: boolean; problem?: string;
}
export interface BakeOffView { id: string; project: string; task: string; base: string; judge: string | null; at: number; judging?: boolean; detailed?: boolean; landed?: { copy: string; at: number; into: string }; lanes: LaneView[] }
interface ListAnswer { project: string; judge: string | null; goNote: string | null; models: string[]; ownCopies: boolean; bakeoffs: BakeOffView[] }
interface Preview { lanes: number; stale: boolean; lines: string[]; token: string }
interface LaneAsk { model: string; effort: string; note: string }

const enc = encodeURIComponent;
const list = <T,>(x: unknown): T[] => (Array.isArray(x) ? x as T[] : []);
const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
const MODELS = ['opus', 'sonnet', 'haiku', 'fable'];
const mins = (ms: number | null | undefined) => (ms === undefined || ms === null ? '–' : ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
/** A lane's session state in plain words (the server sends the status code, or 'ended' when the session is gone). */
const STATE_WORD: Record<string, string> = { working: 'working', needs_input: 'waiting on you', idle: 'idle', done: 'finished', failed: 'stopped', ended: 'session ended' };
const stateWord = (s?: string) => (s ? STATE_WORD[s] ?? s : '');
/** "1 commit", "2 commits". */
const count = (n: number | undefined, one: string) => `${n ?? 0} ${n === 1 ? one : `${one}s`}`;
const judgeWords = (j?: JudgeResult) => (!j ? 'not run' : j.state === 'not-run' ? `couldn't run: ${j.why ?? ''}` : `${j.state === 'pass' ? 'passed' : 'failed'} (exit ${j.exitCode ?? '–'}${j.timedOut ? ', ran out of time' : ''})${j.reading ? ` · ${j.reading}` : ''}`);

/**
 * The Bake-off window: try one task in two or three own copies at once, compare, land one. Start shows the cost
 * first (the usage windows, "N lanes draw them N times as fast", and past sessions' tokens or "no estimate yet") and only
 * then starts. Each bake-off shows its lanes side by side. The judge command is run by CodeWorks in each copy, one at a
 * time. Nothing here ranks the lanes: the diff is the person's to read (the Changes window's Own copy tab).
 */
export default function BakeOffWindow({ session }: WindowProps) {
  const project = session.ownCopy?.project ?? session.cwd;
  const [data, setData] = useState<ListAnswer | null>(null);
  const [msg, setMsg] = useState<{ text: string; kind: 'info' | 'error' } | null>(null);
  const [busy, setBusy] = useState(false);
  const [task, setTask] = useState('');
  const [lanes, setLanes] = useState<LaneAsk[]>([{ model: 'opus', effort: 'high', note: '' }, { model: 'sonnet', effort: 'medium', note: '' }]);
  const [judge, setJudge] = useState('');
  const [cost, setCost] = useState<Preview | null>(null);
  const fail = (e: unknown) => setMsg({ text: (e as Error).message, kind: 'error' });

  const load = useCallback(async () => {
    if (!project) return;
    try {
      const r = await api<ListAnswer>(`/api/bake-off?project=${enc(project)}`);
      setData({ project: r?.project ?? project, judge: r?.judge ?? null, goNote: r?.goNote ?? null, models: list<string>(r?.models).length ? r.models : MODELS, ownCopies: r?.ownCopies !== false, bakeoffs: list<BakeOffView>(r?.bakeoffs).map((b) => ({ ...b, lanes: list<LaneView>(b.lanes) })) });
      setJudge((j) => j || r?.judge || '');
    } catch (e) { setData({ project, judge: null, goNote: null, models: MODELS, ownCopies: true, bakeoffs: [] }); fail(e); }
  }, [project]);
  useEffect(() => { void load(); }, [load]);
  // Another device (or the judge) changed a bake-off of this project: read it again.
  useEffect(() => {
    const h = (e: Event) => { const d = (e as CustomEvent<{ t?: string; project?: string }>).detail; if (d?.t === 'bake-off:changed' && (!d.project || d.project === project)) void load(); };
    window.addEventListener('cw-feature-message', h);
    return () => window.removeEventListener('cw-feature-message', h);
  }, [load, project]);
  const live = !!data?.bakeoffs.some((b) => b.judging || b.lanes.some((l) => l.status === 'working' || l.status === 'needs_input'));
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [live, load]);
  // The cost shown is for exactly these lanes: a change asks for it again.
  useEffect(() => { setCost(null); }, [lanes.length]);

  const act = async (fn: () => Promise<void>) => { setBusy(true); setMsg(null); try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); await load(); } };
  const showCost = () => act(async () => { setCost(await api<Preview>(`/api/bake-off/preview?project=${enc(project)}&lanes=${lanes.length}`)); });
  const startIt = () => act(async () => {
    if (!cost) return;
    // The cost shown is used once, also by a Start the server refuses: the box goes either way, so the next press asks for it again.
    let r: { bakeoff: BakeOffView; problems: string[] };
    try { r = await api<{ bakeoff: BakeOffView; problems: string[] }>('/api/bake-off/start', { body: { project, task, lanes, judge, preview: cost.token } }); } finally { setCost(null); }
    setMsg({ text: `Started ${list(r?.bakeoff?.lanes).length} lanes.${list<string>(r?.problems).length ? ` ${r.problems.join(' ')}` : ''}`, kind: list(r?.problems).length ? 'error' : 'info' });
  });
  const runJudge = (b: BakeOffView) => act(async () => {
    if (!window.confirm(`Run "${judge}" in each of the ${b.lanes.length} copies, one after another? It runs the copy's own code, sealed off from the network, with up to 10 minutes for each copy.`)) return;
    const r = await api<{ started: boolean }>('/api/bake-off/judge', { body: { id: b.id, command: judge } });
    setMsg(r?.started === false ? { text: 'The judge is already running in these copies; nothing new was started. Wait for it to finish.', kind: 'error' } : { text: 'The judge is running in the copies, one at a time.', kind: 'info' });
  });
  const landIt = (b: BakeOffView, l: LaneView) => act(async () => {
    if (!window.confirm(`Land ${l.branch} (${l.model}${l.effort ? `, ${l.effort}` : ''})? Its commits are merged into the branch the project folder has checked out. The other lanes' copies stay until you discard or keep them.`)) return;
    const r = await api<{ merged: boolean; into: string; already?: boolean; conflict?: string[] }>('/api/bake-off/land', { body: { id: b.id, copy: l.copy } });
    setMsg(r.conflict ? { text: `The merge clashed in ${r.conflict.join(', ') || 'some files'}, so it was undone. The Changes window's Own copy tab can ask the lane to settle it.`, kind: 'error' }
      : { text: r.already ? `Nothing to merge: ${l.branch} is already in ${r.into}.` : `Landed ${l.branch} into ${r.into}.`, kind: 'info' });
  });
  const keep = (b: BakeOffView, l: LaneView) => act(async () => { await api('/api/bake-off/keep', { body: { id: b.id, copy: l.copy, kept: !l.kept } }); });
  const discard = (l: LaneView) => act(async () => {
    const r = await api<{ uncommitted: string[]; keepBranch: boolean; branch: string; sessions: string[]; ignored?: string[]; ignoredCount?: number; token: string }>(`/api/own-copies/removal?copy=${enc(l.copy)}`);
    if (r.sessions?.length) { setMsg({ text: `A session is still running in this copy (${r.sessions.join(', ')}). End it first.`, kind: 'error' }); return; }
    // Files git ignores (a .env, a local database, build output) go with the folder: named here, as the Own copy tab's Remove does.
    const ignored = list<string>(r.ignored);
    const gone = (r.ignoredCount ?? 0) > 0 ? ` Files git ignores go with the folder, not kept anywhere (${r.ignoredCount}): ${ignored.join(', ')}${(r.ignoredCount ?? 0) > ignored.length ? ', …' : ''}.` : '';
    if (!window.confirm(`Discard ${l.branch}? Its folder is removed through git.${r.uncommitted?.length ? ` Its ${r.uncommitted.length} uncommitted files are first saved as a commit.` : ''} ${r.keepBranch ? `Its branch is kept as cw-kept/${l.name}, so nothing committed is lost.` : 'Its branch goes too: everything on it is in the project.'}${gone}`)) return;
    await api('/api/own-copies/remove', { body: { copy: l.copy, token: r.token } });
    setMsg({ text: `Discarded ${l.branch}: its copy is gone.`, kind: 'info' });
  });

  const setLane = (i: number, v: Partial<LaneAsk>) => setLanes((xs) => xs.map((x, j) => (j === i ? { ...x, ...v } : x)));

  return (
    <div className="bake-off" data-testid="bakeoff" style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 8, overflow: 'auto', minHeight: 0, flex: 1 }}>
      {msg && <div className={`files-banner ${msg.kind === 'error' ? 'warn' : 'info'}`} role="status">{msg.text}<button className="btn sm ghost" onClick={() => setMsg(null)} aria-label="Close">×</button></div>}
      <section aria-label="Start a bake-off" style={{ display: 'grid', gap: 6 }} data-testid="bakeoff-start">
        <b>Try one task several ways</b>
        <label style={{ display: 'grid', gap: 2 }}>The task (the same for every lane)
          <textarea rows={3} value={task} onChange={(e) => setTask(e.target.value)} aria-label="The task" data-testid="bakeoff-task" />
        </label>
        {data && !data.ownCopies && <div className="files-banner warn" role="alert" data-testid="bakeoff-no-copies">A bake-off runs each lane in an own copy, and Own-copy sessions is turned off (Settings › Features). Turn it on to start or land one.</div>}
        {data?.goNote && <span className="muted" data-testid="bakeoff-go-note">{data.goNote}</span>}
        <div role="group" aria-label="Lanes" style={{ display: 'grid', gap: 4 }}>
          {lanes.map((l, i) => (
            <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }} data-testid="bakeoff-lane-ask">
              <span>Lane {i + 1}</span>
              <select aria-label={`Lane ${i + 1} model`} value={l.model} onChange={(e) => setLane(i, { model: e.target.value })}>
                {(data?.models ?? MODELS).map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
              <select aria-label={`Lane ${i + 1} effort`} value={l.effort} onChange={(e) => setLane(i, { effort: e.target.value })}>
                {EFFORTS.map((x) => <option key={x} value={x}>{x || 'default effort'}</option>)}
              </select>
              <input aria-label={`Lane ${i + 1} extra line`} placeholder="extra line, if wanted (e.g. use the simplest approach)" value={l.note} onChange={(e) => setLane(i, { note: e.target.value })} style={{ flex: 1, minWidth: 160 }} />
            </div>
          ))}
          <div style={{ display: 'flex', gap: 6 }}>
            {lanes.length < 3 && <button className="btn sm" onClick={() => setLanes((xs) => [...xs, { model: 'haiku', effort: '', note: '' }])}>Add a third lane</button>}
            {lanes.length > 2 && <button className="btn sm" onClick={() => setLanes((xs) => xs.slice(0, 2))}>Two lanes only</button>}
          </div>
        </div>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>Judge command (optional, remembered for the project)
          <input aria-label="Judge command" placeholder="e.g. npm test" value={judge} onChange={(e) => setJudge(e.target.value)} style={{ flex: 1, minWidth: 160 }} data-testid="bakeoff-judge" />
        </label>
        {!cost ? (
          <div><button className="btn sm" disabled={busy || !task.trim() || data?.ownCopies === false} onClick={() => void showCost()} data-testid="bakeoff-cost">Show what it will cost</button></div>
        ) : (
          <div className="files-banner info" style={{ display: 'block' }} data-testid="bakeoff-preview">
            {cost.lines.map((x) => <div key={x}>{x}</div>)}
            <div style={{ marginTop: 6, display: 'flex', gap: 6 }}>
              <button className="btn sm primary" disabled={busy || !task.trim()} onClick={() => void startIt()} data-testid="bakeoff-go">Start {lanes.length} lanes</button>
              <button className="btn sm" onClick={() => setCost(null)}>Not now</button>
            </div>
          </div>
        )}
      </section>

      {!data ? <div className="empty">Loading…</div> : !data.bakeoffs.length ? (
        <div className="empty" data-testid="bakeoff-none">No bake-offs in this project yet.</div>
      ) : data.bakeoffs.map((b) => (
        <section key={b.id} aria-label={`Bake-off ${b.id}`} data-testid="bakeoff-run" style={{ display: 'grid', gap: 6, borderTop: '1px solid var(--border, #444)', paddingTop: 6 }}>
          <div><b>{b.task.length > 140 ? `${b.task.slice(0, 140)}…` : b.task}</b></div>
          <div className="muted">Started {new Date(b.at).toLocaleString()} from {b.base.slice(0, 10)}{b.landed ? ` · landed ${b.lanes.find((l) => l.copy === b.landed!.copy)?.branch ?? ''} into ${b.landed.into}` : ''}</div>
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${Math.max(1, b.lanes.length)}, minmax(180px, 1fr))`, gap: 6 }}>
            {b.lanes.map((l) => (
              <div key={l.copy} className="files-banner info" style={{ display: 'block' }} role="group" aria-label={`Lane ${l.branch}`} data-testid="bakeoff-lane">
                <div><b>{l.model}</b>{l.effort ? `, ${l.effort}` : ''}{l.note ? ` · ${l.note}` : ''}</div>
                <div className="muted">{l.branch} · {stateWord(l.status)}</div>
                {b.detailed === false ? <div className="muted">An older bake-off: its numbers aren't worked out.</div> : l.problem ? <div>{l.problem}</div> : !l.exists ? <div>Its copy is gone.</div> : (
                  <div>{count(l.commits, 'commit')} · {l.uncommitted} not committed · {count(l.files, 'file')}, +{l.added} −{l.removed} · {mins(l.tookMs)} · {l.tokens === null || l.tokens === undefined ? 'tokens unknown' : `${l.tokens.toLocaleString('en-US')} tokens`}</div>
                )}
                <div data-testid="bakeoff-judge-result">Judge: {judgeWords(l.judge)}{l.judgeStale ? ' · for an older state of the copy: run it again' : ''}</div>
                {l.judge?.tail && <details><summary>Last lines</summary><pre style={{ whiteSpace: 'pre-wrap', maxHeight: 200, overflow: 'auto' }}>{l.judge.tail}</pre></details>}
                <div style={{ display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                  <button className="btn sm primary" disabled={busy || !!b.landed || !l.exists || !l.commits || data.ownCopies === false} onClick={() => void landIt(b, l)} data-testid="bakeoff-land">Land this one</button>
                  <button className="btn sm" disabled={busy} onClick={() => void keep(b, l)}>{l.kept ? 'Kept (undo)' : 'Keep'}</button>
                  <button className="btn sm" disabled={busy || !l.exists} onClick={() => void discard(l)}>Discard…</button>
                </div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            {b.judging ? <span className="muted">The judge is running…</span>
              : <button className="btn sm" disabled={busy || !judge.trim()} onClick={() => void runJudge(b)} data-testid="bakeoff-run-judge">{judge.trim() ? `Run "${judge.trim()}" in every copy` : 'No judge command: type one above to run it'}</button>}
            <span className="muted">The lanes share this server's database and ports unless each has its own site (Own site per copy), so the judge runs in one copy at a time. A pass means only that what is tested passed.</span>
          </div>
        </section>
      ))}
    </div>
  );
}
