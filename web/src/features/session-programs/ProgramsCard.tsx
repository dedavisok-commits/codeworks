import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, api } from '../../lib/api';
import { labelFor } from '../../lib/sessionLabel';
import { useApp } from '../../store/app';
import { isPrograms, lines, memory, runFor, type Program, type Programs } from './types';

const POLL_MS = 5000;
/** How long after a Stop the server takes a Force stop (server/src/features/session-programs/stop.ts FORCE_WINDOW_MS). */
const FORCE_MS = 10 * 60_000;

/**
 * System pane card (slot system.card): "By session". Pick a session on this server and see the programs under its terminal as a
 * tree, with CPU, memory and running time, a plain badge on one that has spun a long time or been silent a long time, and Stop on
 * each. Nothing is read until a session is picked, and it is read every few seconds only while the card shows. Stop asks the
 * program to quit; Force stop appears only after that. Nothing here stops anything by itself.
 */
export default function ProgramsCard() {
  const sessions = useApp((a) => a.sessions);
  const projects = useApp((a) => a.projects);
  const live = useMemo(() => sessions.filter((s) => s.status !== 'done' && !s.host && !s.test && s.tmux).map((s) => ({ id: s.id, label: labelFor(s, projects) })), [sessions, projects]);
  const [sid, setSid] = useState('');
  const [data, setData] = useState<Programs | null>(null);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [asked, setAsked] = useState<Record<string, number>>({}); // `<pid>:<start>` that were asked to quit → when
  const [confirm, setConfirm] = useState<string | null>(null); // a tool-like program waiting for one more yes
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!sid) return;
    try {
      const v = await api<unknown>(`/api/session-programs?session=${encodeURIComponent(sid)}`);
      if (isPrograms(v)) { setData(v); setErr(''); } else setErr('The list came back in a shape this page does not know.');
    } catch (e) { setData(null); setErr((e as Error).message); }
  }, [sid]);
  useEffect(() => {
    setData(null); setErr(''); setNote(''); setAsked({}); setConfirm(null);
    if (!sid) return undefined;
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [sid, load]);

  const stop = async (p: Program, force: boolean, confirmTool = false) => {
    setBusy(true);
    try {
      await api('/api/session-programs/stop', { method: 'POST', body: { session: sid, pid: p.pid, start: p.start, comm: p.comm, force, confirmTool } });
      if (!force) setAsked((a) => ({ ...a, [`${p.pid}:${p.start}`]: Date.now() }));
      setConfirm(null);
      setNote(force ? `Force stopped ${p.comm} (${p.pid}).` : `Asked ${p.comm} (${p.pid}) to quit. If it is still there in a moment, Force stop is next to it.`);
      setErr('');
      await load();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'confirm-tool') setConfirm(`${p.pid}:${p.start}`);
      else {
        setErr((e as Error).message); setConfirm(null);
        // The server no longer has that Stop (restarted, or past its window): Stop is what is offered again.
        if (force && e instanceof ApiError && e.status === 409) setAsked((a) => { const n = { ...a }; delete n[`${p.pid}:${p.start}`]; return n; });
      }
    } finally { setBusy(false); }
  };

  const rows = data ? lines(data.programs, data.root) : [];
  return (
    <div className="card sys-card" style={{ gridColumn: '1 / -1' }} data-card="session-programs" role="region" aria-label="Programs by session">
      <h4><span>By session</span></h4>
      <label style={{ fontSize: 12, display: 'flex', gap: 6, alignItems: 'center' }}>Session
        <select value={sid} onChange={(e) => setSid(e.target.value)}>
          <option value="">Pick a session to see its programs</option>
          {live.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </label>
      {err && <div role="alert" style={{ color: 'var(--error)', fontSize: 12, marginTop: 4 }}>{err}</div>}
      {note && <div role="status" style={{ fontSize: 12, marginTop: 4 }}>{note}</div>}
      {data && (
        <>
          {data.handsOff === true && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>This is an always-on session: its programs are listed, never stopped from here.</div>}
          <table className="sys-table" data-table="session-programs" style={{ marginTop: 6 }}>
            <thead><tr><th>Program</th><th className="num">CPU</th><th className="num">Memory</th><th className="num">Running</th><th>Notes</th><th>Stop</th></tr></thead>
            <tbody>
              {rows.map(({ p, depth }) => {
                const key = `${p.pid}:${p.start}`;
                return (
                  <tr key={key} data-pid={p.pid}>
                    <td title={p.cmd} style={{ paddingLeft: 6 + depth * 14 }}>{p.kind === 'terminal' ? `${p.comm} (the session's terminal)` : p.comm} <span className="muted" style={{ fontSize: 11 }}>{p.pid}</span></td>
                    <td className="num">{p.cpu === null ? '' : `${p.cpu}%`}</td>
                    <td className="num">{memory(p.rssKb)}</td>
                    <td className="num">{runFor(p.elapsedSec)}</td>
                    <td style={{ fontSize: 12 }}>
                      {p.badge && <span data-badge={p.badge.kind} style={{ color: p.badge.kind === 'spinning' ? 'var(--needs)' : undefined }}>{p.badge.text}</span>}
                      {p.kind === 'tool' && <span className="muted"> May be one of Claude's own tools: stopping it drops that tool for the session.</span>}
                    </td>
                    <td>
                      {p.stoppable && (confirm === key
                        ? (<>
                          <button className="btn sm" disabled={busy} aria-label={`Stop ${p.comm} ${p.pid} anyway`} onClick={() => void stop(p, false, true)}>Stop it anyway</button>{' '}
                          <button className="btn sm" onClick={() => setConfirm(null)}>Keep it</button>
                        </>)
                        : (<>
                          <button className="btn sm" disabled={busy} aria-label={`Stop ${p.comm} ${p.pid}`} onClick={() => void stop(p, false)}>Stop</button>
                          {asked[key] !== undefined && Date.now() - asked[key] <= FORCE_MS && <>{' '}<button className="btn sm" disabled={busy} aria-label={`Force stop ${p.comm} ${p.pid}`} onClick={() => void stop(p, true, p.kind === 'tool')}>Force stop</button></>}
                        </>))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 1 && <div className="muted" style={{ fontSize: 12 }}>No program is running under this session's terminal right now.</div>}
          <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>These are the programs under this session's terminal. A program started with nohup or as a service has left it and is not listed. A badge tells and never decides: a build Claude is waiting on is busy for a good reason. Stop asks a program to quit; only your click stops anything.</div>
        </>
      )}
    </div>
  );
}
