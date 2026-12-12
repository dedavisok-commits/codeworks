import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { useApp } from '../../store/app';
import { openTerminal } from '../../layout/dock';
import { ago } from '../../components/StatusPill';
import { coordinatorOf, resumeSettings } from '../../win/parts/actions';
import { resumeCheck } from '../../win/parts/folderMates';

interface HistoryEntry {
  id: string; cwd: string; project: string; title: string;
  startedAt: number; lastActivity: number; messageCount: number; sizeBytes: number; snippet?: string;
  /** A past helper session (the server marks it, Sessions.helperMark): it never comes back as a Coordinator session. */
  helper?: unknown;
}
interface ListResponse { sessions: HistoryEntry[]; total: number; projects: string[] }
interface Msg { role: 'user' | 'assistant'; text: string; ts: number; tools: Array<{ name: string; summary: string }>; model?: string }
interface Detail { session: HistoryEntry; messages: Msg[]; total: number; model: string; contextTokens: number; costUSD?: number; compactions: number }

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const h = setTimeout(() => setV(value), ms); return () => clearTimeout(h); }, [value, ms]);
  return v;
}

function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return <>{text}</>;
  return <>{text.slice(0, i)}<mark style={{ background: 'var(--needs-bg)', color: 'inherit', borderRadius: 3 }}>{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

const when = (ts: number) => `${ago(ts)} ago`;

export default function HistoryPanel() {
  const [project, setProject] = useState('');
  const [query, setQuery] = useState('');
  const q = useDebounced(query.trim(), 300);
  const [list, setList] = useState<ListResponse | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState('');
  const [resuming, setResuming] = useState(false);
  const reqList = useRef(0);
  const reqDetail = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const n = ++reqList.current;
    setLoading(true);
    const params = new URLSearchParams({ limit: '200' });
    if (project) params.set('project', project);
    if (q) params.set('q', q);
    api<ListResponse>(`/api/history?${params}`)
      .then((r) => { if (n === reqList.current) { setList(r); setError(''); } })
      .catch((e: Error) => { if (n === reqList.current) setError(e.message); })
      .finally(() => { if (n === reqList.current) setLoading(false); });
  }, [project, q]);

  const open = useCallback((id: string) => {
    setSelected(id);
    setDetail(null);
    setDetailError('');
    const n = ++reqDetail.current;
    api<Detail>(`/api/history/${id}`)
      .then((d) => { if (n === reqDetail.current) setDetail(d); })
      .catch((e: Error) => { if (n === reqDetail.current) setDetailError(e.message); });
  }, []);

  // Newest messages are last: land at the bottom like a chat.
  useEffect(() => {
    if (detail && bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [detail]);

  useEffect(() => {
    if (!toast) return;
    const h = setTimeout(() => setToast(''), 5000);
    return () => clearTimeout(h);
  }, [toast]);

  const resume = async (s: HistoryEntry) => {
    setResuming(true);
    try {
      // A session on another box resumes on that box (as win/parts/actions.ts › openOrContinue does): its folder names a
      // folder there, never the same path on this server.
      const app = useApp.getState();
      const live = app.sessions.find((x) => x.id === s.id);
      const host = live?.host;
      // At the effort and with the Remote Control it last ran with, as Home's Resume does, not quietly at the defaults.
      const { effort, remoteControl } = resumeSettings(live, app.settings);
      // Other sessions already running in that folder: say so and ask first (win/parts/folderMates.ts).
      if (!(await resumeCheck(s.cwd, host, s.id))) return;
      const r = await api<{ tmux: string }>('/api/sessions', { body: { ...(host ? { box: host } : {}), project: s.cwd, resume: s.id, model: 'opus', permissionMode: 'manual', effort, remoteControl, ...coordinatorOf(live, host ? null : app.settings, s.helper) } });
      openTerminal(r.tmux);
    } catch (e) {
      const msg = (e as Error).message;
      setToast(/project root/i.test(msg) ? `Can't resume: ${s.cwd} is not inside a project root. Add its folder in Settings first.` : `Resume failed: ${msg}`);
    } finally { setResuming(false); }
  };

  const sessions = list?.sessions ?? [];
  const empty = list && sessions.length === 0;
  const nothingAtAll = empty && !q && !project;

  return (
    <div className="panel" style={{ position: 'relative' }}>
      <div className="panel-toolbar">
        <select aria-label="Project filter" value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">All projects</option>
          {(list?.projects ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
          {project && !(list?.projects ?? []).includes(project) && <option value={project}>{project}</option>}
        </select>
        <input className="grow" type="search" placeholder="Search what was said…" aria-label="Search transcripts" value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="muted">{loading ? 'Searching…' : list ? `${list.total} session${list.total === 1 ? '' : 's'}` : ''}</span>
      </div>

      <div style={{ flex: 1, display: 'flex', minHeight: 0, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 280px', maxWidth: selected ? 380 : undefined, minWidth: 0, overflow: 'auto', borderRight: '1px solid var(--border)' }} role="list" aria-label="Past sessions">
          {error && <div className="empty"><h3>Could not load history</h3><p>{error}</p></div>}
          {nothingAtAll && (
            <div className="empty">
              <h3>No past sessions yet</h3>
              <p>This panel lists every Claude Code conversation saved on this machine (from ~/.claude/projects), newest first. Pick one to read the transcript, search across everything that was said, or resume it in a new terminal.</p>
            </div>
          )}
          {empty && !nothingAtAll && <div className="empty"><h3>No matches</h3><p>No saved session {q ? <>mentions “{q}”</> : 'in this project'}.</p></div>}
          {sessions.map((s) => (
            <button
              key={s.id} role="listitem" onClick={() => open(s.id)} aria-current={s.id === selected}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '9px 12px', border: 0, borderBottom: '1px solid var(--border)', cursor: 'pointer', background: s.id === selected ? 'var(--bg-hover)' : 'transparent' }}
            >
              <div className="ellipsis" style={{ fontWeight: 600 }}>{s.title}</div>
              <div className="row muted" style={{ fontSize: 12, gap: 10 }}>
                <span className="ellipsis" style={{ maxWidth: '45%' }}>{s.project || '—'}</span>
                <span>{when(s.lastActivity)}</span>
                <span>{s.messageCount} msgs</span>
              </div>
              {s.snippet && <div className="muted" style={{ fontSize: 12, marginTop: 3, overflowWrap: 'anywhere' }}><Highlight text={s.snippet} q={q} /></div>}
            </button>
          ))}
        </div>

        {selected && (
          <div style={{ flex: '3 1 340px', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
            {detailError && <div className="empty"><h3>Could not open session</h3><p>{detailError}</p></div>}
            {!detail && !detailError && <div className="empty">Loading…</div>}
            {detail && (
              <>
                <div className="panel-toolbar">
                  <div className="grow">
                    <div className="ellipsis" style={{ fontWeight: 700 }}>{detail.session.title}</div>
                    <div className="muted ellipsis" style={{ fontSize: 12 }}>
                      {detail.session.cwd} · {detail.total} messages{detail.model ? ` · ${detail.model}` : ''}
                      {detail.contextTokens ? ` · ${Math.round(detail.contextTokens / 1000)}k context` : ''}
                      {detail.costUSD ? ` · $${detail.costUSD.toFixed(2)}` : ''}
                      {detail.compactions ? ` · compacted ${detail.compactions}×` : ''}
                    </div>
                  </div>
                  <button className="btn primary" disabled={resuming || !detail.session.cwd} onClick={() => void resume(detail.session)}>
                    {resuming ? 'Resuming…' : 'Resume'}
                  </button>
                </div>
                <div className="panel-body" ref={bodyRef} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {detail.total > detail.messages.length && <div className="muted" style={{ textAlign: 'center' }}>Showing the newest {detail.messages.length} of {detail.total} messages.</div>}
                  {detail.messages.map((m, i) => (
                    <Fragment key={i}>
                      {m.role === 'user' ? (
                        <div style={{ alignSelf: 'flex-end', maxWidth: '85%', background: 'var(--accent)', color: 'var(--accent-fg)', padding: '8px 12px', borderRadius: 14, borderBottomRightRadius: 4, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                          {m.text}
                        </div>
                      ) : (
                        <div style={{ alignSelf: 'flex-start', maxWidth: '92%', display: 'grid', gap: 4 }}>
                          {m.text && <div className="card" style={{ padding: '8px 12px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.text}</div>}
                          {m.tools.map((t, j) => (
                            <div key={j} className="mono muted ellipsis" style={{ fontSize: 12, paddingLeft: 6 }} title={t.summary}>▸ {t.summary}</div>
                          ))}
                        </div>
                      )}
                    </Fragment>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {!selected && sessions.length > 0 && <div className="empty grow" style={{ alignSelf: 'center' }}><h3>Pick a session</h3><p>Its conversation appears here.</p></div>}
      </div>
      {toast && <div className="toast" role="alert">{toast}</div>}
    </div>
  );
}
