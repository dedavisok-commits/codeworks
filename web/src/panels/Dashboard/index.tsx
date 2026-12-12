import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../../store/app';
import { api } from '../../lib/api';
import type { CwEvent, ProjectInfo, SessionView } from '../../lib/types';
import StatusPill, { ago } from '../../components/StatusPill';
import { useNow } from '../../components/useNow';
import { openPanel, openTerminal } from '../../layout/dock';
import Section, { Empty } from './Section';
import { countAgents, filterTimeline, fmtTokens, groupBySection, KIND_LABEL, mergeTimeline, plural, runningBackground, splitSessions, TIMELINE_KINDS } from './logic';
import './dashboard.css';

const Elapsed = ({ since }: { since: number }) => { const now = useNow(1000); return <>{ago(since, now)}</>; };

function SessionCard({ s }: { s: SessionView }) {
  const canOpen = !!s.tmux;
  return (
    <button className={`scard ${s.status}`} data-session={s.id} onClick={() => s.tmux && openTerminal(s.tmux)}
      title={canOpen ? 'Open this session’s terminal' : 'This session was not started from CodeWorks, so it has no terminal here.'}>
      <div className="top">
        <StatusPill status={s.status} />
        <span className="muted" style={{ fontSize: 12 }} title="Time in this state"><Elapsed since={s.since} /></span>
      </div>
      <div className="act">{s.status === 'needs_input' && s.needs ? s.needs.message : s.activity || 'No activity yet'}</div>
      <div className="meta">
        <span title="Project">▣ {s.project || '—'}</span>
        {s.tmux && <span title="tmux session name" className="mono">{s.tmux}</span>}
        {s.model && <span title="Model">{s.model}</span>}
        {s.permissionMode && <span title="Permission mode">{s.permissionMode}</span>}
        {s.subagents.length > 0 && <span title="Subagents running">◈ {s.subagents.length}</span>}
      </div>
    </button>
  );
}

function SessionsSection({ live, finished }: { live: SessionView[]; finished: SessionView[] }) {
  return (
    <Section id="sessions" title="Sessions" help="One card per Claude session. Click a card to open its terminal." count={plural(live.length, 'live session')}>
      {live.length === 0 && <Empty>No live sessions. Use “+ New session” in the header to start one; it will appear here with a status pill (green working, yellow needs you, gray idle, red error).</Empty>}
      <div className="scards">{live.map((s) => <SessionCard key={s.id} s={s} />)}</div>
      {finished.length > 0 && (
        <details>
          <summary className="sub" style={{ cursor: 'pointer' }}>Finished &amp; inactive ({finished.length})</summary>
          <div className="scards" style={{ marginTop: 8 }}>{finished.slice(0, 30).map((s) => <SessionCard key={s.id} s={s} />)}</div>
        </details>
      )}
    </Section>
  );
}

function AgentsSection({ sessions }: { sessions: SessionView[] }) {
  const agents = useApp((s) => s.agents);
  const { subagents, background } = countAgents(sessions, agents);
  const subs = sessions.flatMap((s) => s.subagents.map((a) => ({ s, a })));
  const bg = runningBackground(agents);
  const filterTo = (id: string, type: string) => {
    const agent = `${type}:${id}`;
    (window as unknown as { __cwActivityAgent?: string }).__cwActivityAgent = agent; // read by the Activity panel if it is not mounted yet
    window.dispatchEvent(new CustomEvent('cw-activity-filter', { detail: { agent } }));
    openPanel('activity');
    setTimeout(() => { (window as unknown as { __cwActivityAgent?: string }).__cwActivityAgent = undefined; }, 3000);
  };
  return (
    <Section id="agents" title="Agents" help="Helpers Claude launched (subagents) and background sessions. Click a subagent to see what it did." count={`${plural(subagents, 'subagent')} running · ${plural(background, 'background session')}`}>
      {subs.length === 0 && bg.length === 0 && <Empty>Nothing running. When Claude launches a subagent (for example Explore) or you start a background session, it is listed here with what it is doing.</Empty>}
      {subs.map(({ s, a }) => (
        <button key={a.id} className="arow" onClick={() => filterTo(a.id, a.type)} title="Show this subagent in the Activity panel">
          <strong>{a.type}</strong><span className="grow ellipsis">{a.activity || a.description || 'Working'}</span>
          <span className="chip">{s.tmux ?? s.project}</span><span className="muted" style={{ fontSize: 12 }}><Elapsed since={a.startedAt} /></span>
        </button>
      ))}
      {bg.map((a) => (
        <div key={a.id ?? a.sessionId} className="arow">
          <strong>{a.name ?? a.id}</strong><span className="grow ellipsis">{a.waitingFor ? `Waiting for: ${a.waitingFor}` : a.state ?? a.status}</span>
          <span className="chip">background</span>{a.startedAt ? <span className="muted" style={{ fontSize: 12 }}><Elapsed since={a.startedAt} /></span> : null}
        </div>
      ))}
    </Section>
  );
}

const TASK_MARK: Record<string, string> = { completed: '☑', in_progress: '▶', pending: '☐' };

function PlanProgress({ p }: { p: NonNullable<ProjectInfo['plan']> }) {
  return (
    <div className="row" title={`${p.done} of ${p.total} items done in ${p.file}`}>
      <div className="progress grow"><i style={{ width: `${p.percent}%` }} /></div>
      <span style={{ fontSize: 12, minWidth: 90, textAlign: 'right' }}>{p.done}/{p.total} · {p.percent}%</span>
    </div>
  );
}

function TodosSection({ sessions, projects }: { sessions: SessionView[]; projects: ProjectInfo[] }) {
  const withTasks = sessions.filter((s) => s.tasks.length);
  const withPlan = projects.filter((p) => p.plan && p.plan.total > 0);
  return (
    <Section id="todos" title="To-dos" help="Claude’s live task list for each session, and each project’s PLAN.md checklist." count={`${withTasks.length} sessions · ${withPlan.length} plans`}>
      {withTasks.length === 0 && withPlan.length === 0 && <Empty>No to-dos yet. When Claude keeps a task list it shows here live. Checklists (- [ ] items) in a project’s PLAN.md show here too.</Empty>}
      {withTasks.map((s) => (
        <div key={s.id} className="pcard">
          <div className="row"><strong>{s.tmux ?? s.project}</strong><span className="muted" style={{ fontSize: 12 }}>{s.tasks.filter((t) => t.status === 'completed').length}/{s.tasks.length} done</span></div>
          {s.tasks.map((t) => <div key={t.id} className={`todo ${t.status}`}><span>{TASK_MARK[t.status] ?? '☐'}</span><span>{t.subject}</span></div>)}
        </div>
      ))}
      {withPlan.map((p) => (
        <details key={p.path} className="pcard">
          <summary style={{ cursor: 'pointer' }}><strong>{p.name}</strong> <span className="muted" style={{ fontSize: 12 }}>PLAN.md</span></summary>
          <PlanProgress p={p.plan!} />
          {groupBySection(p.plan!.items).map((g) => (
            <div key={g.section}>
              <div className="sub">{g.section} ({g.items.filter((i) => i.done).length}/{g.items.length})</div>
              {g.items.map((it, i) => <div key={i} className={`todo ${it.done ? 'done' : ''}`}><span>{it.done ? '☑' : '☐'}</span><span>{it.text}</span></div>)}
            </div>
          ))}
        </details>
      ))}
    </Section>
  );
}

function ProjectsSection({ projects }: { projects: ProjectInfo[] }) {
  return (
    <Section id="projects" title="Projects" help="Every project folder: git state and progress from PLAN.md and STATUS.md." count={plural(projects.length, 'project')}>
      {projects.length === 0 && <Empty>No projects found. Add folders under Settings → Project roots and they will be listed here.</Empty>}
      <div className="pgrid">
        {projects.map((p) => (
          <div key={p.path} className="pcard">
            <div className="row"><span className="nm grow ellipsis" title={p.path}>{p.name}</span>
              <button className="btn sm" onClick={() => window.dispatchEvent(new CustomEvent('cw-new-session', { detail: { project: p.path } }))} title={`Start a Claude session in ${p.path}`}>+ New session here</button></div>
            <div className="meta">
              {p.branch && <span title="Git branch">⎇ {p.branch}</span>}
              {p.dirty !== undefined && <span className={p.dirty ? 'warn-text' : ''} title="Files with uncommitted changes">{p.dirty} uncommitted</span>}
              {p.lastActivity ? <span title="Last file or git activity">active {ago(p.lastActivity)} ago</span> : null}
            </div>
            {p.plan && p.plan.total > 0 ? <PlanProgress p={p.plan} /> : <span className="muted" style={{ fontSize: 12 }}>No PLAN.md yet</span>}
            {p.phase && <div className="kv"><b>Phase:</b> {p.phase}</div>}
            {p.focus && <div className="kv"><b>Focus:</b> {p.focus}</div>}
            {p.blockers && <div className="kv warn-text"><b>Blockers:</b> {p.blockers}</div>}
          </div>
        ))}
      </div>
    </Section>
  );
}

function UsageSection({ sessions }: { sessions: SessionView[] }) {
  const rows = sessions.filter((s) => s.usage);
  if (!rows.length) return null; // never show fake numbers
  return (
    <Section id="usage" title="Usage" help="Tokens per session as reported by Claude Code. Context is how full the model’s memory is." count={plural(rows.length, 'session')}>
      {rows.map((s) => {
        const u = s.usage!;
        const pct = u.contextWindow ? Math.min(100, Math.round((u.contextTokens / u.contextWindow) * 100)) : undefined;
        return (
          <div key={s.id} className="usage-row">
            <span className="ellipsis"><strong>{s.tmux ?? s.project}</strong> <span className="muted">{s.model}</span></span>
            <div className="row">
              {pct !== undefined && <div className="progress grow" title={`Context ${pct}% full`}><i style={{ width: `${pct}%`, background: pct > 85 ? 'var(--error)' : pct > 65 ? 'var(--needs)' : 'var(--working)' }} /></div>}
              <span style={{ fontSize: 12 }} title="Tokens currently in context">ctx {fmtTokens(u.contextTokens)}{u.contextWindow ? ` / ${fmtTokens(u.contextWindow)}` : ''}</span>
              <span style={{ fontSize: 12 }} title="Output tokens generated">out {fmtTokens(u.outputTokens)}</span>
            </div>
          </div>
        );
      })}
    </Section>
  );
}

function TimelineSection({ events }: { events: CwEvent[] }) {
  const [kinds, setKinds] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [remote, setRemote] = useState<CwEvent[]>([]);
  useEffect(() => {
    const term = q.trim();
    if (!term) { setRemote([]); return; }
    const h = setTimeout(() => {
      api<{ events: CwEvent[] }>(`/api/events?q=${encodeURIComponent(term)}&limit=200`).then((r) => setRemote(r.events)).catch(() => setRemote([]));
    }, 350);
    return () => clearTimeout(h);
  }, [q]);
  const items = useMemo(() => {
    const local = filterTimeline(events, kinds, q);
    return q.trim() ? mergeTimeline(local, remote, kinds) : local;
  }, [events, kinds, q, remote]);
  const toggle = (k: string) => setKinds((c) => { const n = new Set(c); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  return (
    <Section id="timeline" title="History timeline" help="Key moments across all sessions: prompts, commits, errors, compactions, notes." count={plural(items.length, 'entry', 'entries')}>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <input type="search" placeholder="Search history…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search history" style={{ minWidth: 200 }} />
        {TIMELINE_KINDS.map((k) => <button key={k} className={`chip btn-chip ${kinds.has(k) ? 'on' : ''}`} onClick={() => toggle(k)} aria-pressed={kinds.has(k)}>{KIND_LABEL[k]}</button>)}
      </div>
      {items.length === 0 ? <Empty>{q || kinds.size ? 'Nothing matches those filters.' : 'No history yet. Prompts, commits, errors and session starts/ends will be listed here as they happen.'}</Empty> : (
        <div className="tl" style={{ maxHeight: 420, overflow: 'auto' }}>
          {items.map((e) => (
            <div key={e.id} className={`it ${e.kind}`}>
              <span className="t">{new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
              <span className="grow" style={{ overflowWrap: 'anywhere' }}>{e.summary}</span>
              {e.project && <span className="chip">{e.project}</span>}
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

export default function DashboardPanel() {
  const sessions = useApp((s) => s.sessions);
  const projects = useApp((s) => s.projects);
  const events = useApp((s) => s.events);
  const now = useNow(15000);
  const { live, finished } = useMemo(() => splitSessions(sessions, now), [sessions, now]);
  return (
    <div className="panel"><div className="panel-body dash" aria-label="Dashboard">
      <SessionsSection live={live} finished={finished} />
      <AgentsSection sessions={live} />
      <TodosSection sessions={live} projects={projects} />
      <ProjectsSection projects={projects} />
      <UsageSection sessions={live} />
      <TimelineSection events={events} />
    </div></div>
  );
}
