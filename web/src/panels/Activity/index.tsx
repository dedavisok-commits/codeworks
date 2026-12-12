import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../store/app';
import type { CwEvent, SessionView } from '../../lib/types';
import { bashOutput, durationMs, editDiffs, filterRows, iconFor, NO_FILTER, pairEvents, payloadOf, toolKey, toolOf, type FeedFilter, type FeedRow } from './logic';
import './activity.css';

const WINDOW = 400;
const pretty = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const clock = (ts: number) => new Date(ts).toLocaleTimeString([], { hour12: false });

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><h4>{title}</h4>{children}</div>;
}

function Detail({ row }: { row: FeedRow }) {
  const { e, post } = row;
  const tool = toolOf(e);
  const p = payloadOf(e);
  const input = p.tool_input as Record<string, unknown> | undefined;
  const pp = post ? payloadOf(post) : undefined;
  const resp = pp?.tool_response;
  const failed = post?.kind === 'tool_failure';
  // The session guard's refusal: folded into its tool call, or a row of its own.
  const refusal = post?.kind === 'guard_refused' ? post : e.kind === 'guard_refused' ? e : undefined;
  const reason = refusal ? payloadOf(refusal).reason : undefined;
  // Auto mode's refusal (Claude Code 2.1.89 or later), folded into its tool call or a row of its own.
  const denial = post?.kind === 'permission_denied' ? post : e.kind === 'permission_denied' ? e : undefined;
  const denialReason = denial ? payloadOf(denial).reason : undefined;
  if (!tool) return <div className="detail"><Block title="Details"><pre>{pretty(e.payload)}</pre></Block></div>;
  const diffs = editDiffs(tool, input);
  const out = tool === 'Bash' ? bashOutput(resp) : null;
  return (
    <div className="detail">
      {tool === 'Bash' && <Block title="Command"><pre>{String(input?.command ?? '')}</pre>{input?.description ? <div className="muted" style={{ marginTop: 3 }}>{String(input.description)}</div> : null}</Block>}
      {diffs.map((d, i) => (
        <Block key={i} title={`Change${diffs.length > 1 ? ` ${i + 1}` : ''}: ${d.file}`}>
          <div className="diff">{d.lines.map((l, j) => <div key={j} className={l.t === '+' ? 'add' : l.t === '-' ? 'del' : ''}>{l.t === ' ' ? '  ' : l.t + ' '}{l.text}</div>)}</div>
        </Block>
      ))}
      {tool === 'Write' && <Block title={`Content written to ${String(input?.file_path ?? '')}`}><pre>{String(input?.content ?? '')}</pre></Block>}
      {!['Bash', 'Edit', 'MultiEdit', 'Write'].includes(tool) && input && <Block title="Input"><pre>{pretty(input)}</pre></Block>}
      {out && (out.stdout || out.stderr) && <>
        {out.stdout && <Block title="Output (stdout)"><pre>{out.stdout}</pre></Block>}
        {out.stderr && <Block title="Errors (stderr)"><pre className="err">{out.stderr}</pre></Block>}
      </>}
      {out && !out.stdout && !out.stderr && post && !refusal && !denial && <Block title="Output"><span className="muted">No output.</span></Block>}
      {!out && resp !== undefined && <Block title="Output"><pre>{pretty(resp)}</pre></Block>}
      {failed && <Block title="Error"><pre className="err">{String(pp?.error ?? post?.summary)}</pre></Block>}
      {refusal && <Block title="Refused by the session guard (it did not run)"><pre className="err">{typeof reason === 'string' && reason ? reason : refusal.summary}</pre></Block>}
      {denial && <Block title="Refused by auto mode (it did not run)"><pre className="err">{typeof denialReason === 'string' && denialReason ? denialReason : denial.summary}</pre></Block>}
      {!post && !refusal && !denial && <span className="muted">Still running, or no result was reported.</span>}
    </div>
  );
}

const Row = memo(function Row({ row, label }: { row: FeedRow; label: string }) {
  const [open, setOpen] = useState(false);
  const { e, post } = row;
  const ic = iconFor(e);
  const refused = post?.kind === 'guard_refused' || e.kind === 'guard_refused' || post?.kind === 'permission_denied' || e.kind === 'permission_denied';
  const failed = refused || post?.kind === 'tool_failure' || e.kind === 'tool_failure' || e.kind === 'stop_failure';
  const dur = durationMs(row);
  return (
    <div className={`frow ${failed ? 'err' : ''}`}>
      <div className="line" onClick={() => setOpen((o) => !o)} role="button" aria-expanded={open} tabIndex={0} onKeyDown={(k) => (k.key === 'Enter' || k.key === ' ') && setOpen((o) => !o)}>
        <span className={`ic ${failed ? 'err' : ic.tone}`} title={ic.label}>{ic.icon}</span>
        <span className="tm">{clock(e.ts)}</span>
        {label && <span className="chip" title="Session">{label}</span>}
        {e.agent !== 'main' && <span className="chip" title="Subagent">{e.agent.split(':')[0]}</span>}
        <span className="sum" title={e.summary}>{e.summary}</span>
        {post && <span className="dur">{refused ? 'refused' : failed ? 'failed' : dur !== undefined ? `${dur}ms` : 'done'}</span>}
        <span className="muted">{open ? '▾' : '▸'}</span>
      </div>
      {open && <Detail row={row} />}
    </div>
  );
}, (a, b) => a.row.e === b.row.e && a.row.post === b.row.post && a.label === b.label);

const sessLabel = (sessions: SessionView[], id: string, project: string) => {
  const s = sessions.find((x) => x.id === id);
  return s?.tmux?.replace(/^cw-/, '') ?? s?.name ?? (project || id.slice(0, 6));
};

export default function ActivityPanel({ params }: { params?: Record<string, unknown> } = {}) {
  const events = useApp((s) => s.events);
  const sessions = useApp((s) => s.sessions);
  const [filter, setFilter] = useState<FeedFilter>(() => (typeof params?.session === 'string' ? { ...NO_FILTER, session: params.session } : NO_FILTER));
  const [frozen, setFrozen] = useState<CwEvent[] | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Agent filter from the dashboard: a CustomEvent, plus a window fallback for when this panel was not mounted yet.
  useEffect(() => {
    const w = window as unknown as { __cwActivityAgent?: string };
    if (w.__cwActivityAgent) { setFilter((f) => ({ ...f, agent: w.__cwActivityAgent! })); w.__cwActivityAgent = undefined; }
    const h = (ev: Event) => { const a = (ev as CustomEvent<{ agent?: string }>).detail?.agent; if (a !== undefined) setFilter((f) => ({ ...f, agent: a })); };
    window.addEventListener('cw-activity-filter', h);
    return () => window.removeEventListener('cw-activity-filter', h);
  }, []);

  const source = frozen ?? events;
  const rows = useMemo(() => pairEvents(source), [source]);
  const shown = useMemo(() => filterRows(rows, filter), [rows, filter]);
  const visible = shown.length > WINDOW ? shown.slice(-WINDOW) : shown;
  const newCount = frozen ? events.filter((e) => e.id > (frozen.at(-1)?.id ?? 0)).length : 0;

  const agents = useMemo(() => [...new Set(events.map((e) => e.agent))].sort(), [events]);
  const tools = useMemo(() => [...new Set(events.map(toolKey))].sort(), [events]);
  const sessionIds = useMemo(() => [...new Set(events.map((e) => e.session_id).filter(Boolean))], [events]);

  useLayoutEffect(() => {
    const el = feedRef.current;
    if (el && stick.current && !frozen) el.scrollTop = el.scrollHeight;
  }, [visible, frozen]);

  const set = (k: keyof FeedFilter) => (e: { target: { value: string } }) => setFilter((f) => ({ ...f, [k]: e.target.value }));
  const anyFilter = filter.session || filter.agent || filter.tool || filter.text;
  const resume = () => { setFrozen(null); stick.current = true; };

  return (
    <div className="panel">
      <div className="panel-toolbar">
        <select value={filter.session} onChange={set('session')} aria-label="Filter by session" title="Only events from one session">
          <option value="">All sessions</option>
          {sessionIds.map((id) => <option key={id} value={id}>{sessLabel(sessions, id, events.findLast((e) => e.session_id === id)?.project ?? '')}</option>)}
        </select>
        <select value={filter.agent} onChange={set('agent')} aria-label="Filter by agent" title="Main Claude or one subagent">
          <option value="">All agents</option>
          {agents.map((a) => <option key={a} value={a}>{a === 'main' ? 'main (Claude)' : a}</option>)}
        </select>
        <select value={filter.tool} onChange={set('tool')} aria-label="Filter by tool" title="One tool or event type">
          <option value="">All tools</option>
          {tools.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <input type="search" placeholder="Search text…" value={filter.text} onChange={set('text')} aria-label="Search activity" style={{ width: 150 }} />
        {anyFilter && <button className="btn sm" onClick={() => setFilter(NO_FILTER)}>Clear filters</button>}
        <span className="grow" />
        <span className="muted" style={{ fontSize: 12 }}>{shown.length > WINDOW ? `showing last ${WINDOW} of ${shown.length}` : `${shown.length} events`}</span>
        <button className={`btn sm ${frozen ? 'primary' : ''}`} onClick={() => (frozen ? resume() : setFrozen(events))} title="Pause the feed to read; new events are held and counted until you resume">
          {frozen ? `▶ Resume${newCount ? ` (${newCount} new)` : ''}` : '⏸ Pause'}
        </button>
      </div>
      <div className="feed" ref={feedRef} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {visible.length === 0 ? (
          <div className="empty"><h3>{events.length ? 'No events match these filters' : 'No activity yet'}</h3>
            {events.length ? 'Clear the filters to see everything.' : 'Every tool call, prompt and notification from your Claude sessions will stream here as it happens. Click a row to see its full input and output.'}</div>
        ) : visible.map((r) => <Row key={r.e.id} row={r} label={sessLabel(sessions, r.e.session_id, r.e.project)} />)}
        {frozen && newCount > 0 && <button className="btn primary newpill" onClick={resume}>{newCount} new — jump to latest</button>}
      </div>
    </div>
  );
}
