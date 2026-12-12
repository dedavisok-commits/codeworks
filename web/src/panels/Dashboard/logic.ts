import type { AgentRecord, CwEvent, ProjectInfo, SessionView } from '../../lib/types';

export const TIMELINE_KINDS = [
  'prompt', 'cw_session_launch', 'session_start', 'session_end', 'commit', 'pre_compact', 'post_compact',
  'stop_failure', 'tool_failure', 'note', 'agents_state',
] as const;

export const KIND_LABEL: Record<string, string> = {
  prompt: 'Prompts', cw_session_launch: 'Launches', session_start: 'Session start', session_end: 'Session end', commit: 'Commits',
  pre_compact: 'Compacting', post_compact: 'Compacted', stop_failure: 'Stop errors', tool_failure: 'Tool errors', note: 'Notes', agents_state: 'Agent state',
};

/** Newest first. `kinds` empty = all timeline kinds. Local text match on summary / project / session. */
export function filterTimeline(events: CwEvent[], kinds: ReadonlySet<string>, q: string, limit = 300): CwEvent[] {
  const allowed = new Set<string>(TIMELINE_KINDS);
  const needle = q.trim().toLowerCase();
  const out: CwEvent[] = [];
  for (let i = events.length - 1; i >= 0 && out.length < limit; i--) {
    const e = events[i];
    if (!allowed.has(e.kind)) continue;
    if (kinds.size && !kinds.has(e.kind)) continue;
    if (needle && !`${e.summary} ${e.project} ${e.session_id}`.toLowerCase().includes(needle)) continue;
    out.push(e);
  }
  return out;
}

/** Merge server search hits into the local list, newest first, unique by id, timeline kinds only. */
export function mergeTimeline(local: CwEvent[], remote: CwEvent[], kinds: ReadonlySet<string>, limit = 300): CwEvent[] {
  const allowed = new Set<string>(TIMELINE_KINDS);
  const byId = new Map<number, CwEvent>();
  for (const e of [...remote, ...local]) if (allowed.has(e.kind) && (!kinds.size || kinds.has(e.kind))) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => b.id - a.id).slice(0, limit);
}

const ORDER: Record<string, number> = { needs_input: 0, failed: 1, working: 2, idle: 3, done: 4 };

/** A session is live when it is not done and either hosted in tmux or active in the last hour. */
export const isLive = (s: SessionView, now = Date.now()): boolean => s.status !== 'done' && !!(s.tmux || now - s.lastEventAt < 3600_000);

export function splitSessions(sessions: SessionView[], now = Date.now()): { live: SessionView[]; finished: SessionView[] } {
  const live = sessions.filter((s) => isLive(s, now)).sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.since - a.since);
  const finished = sessions.filter((s) => !isLive(s, now)).sort((a, b) => b.lastEventAt - a.lastEventAt);
  return { live, finished };
}

export const BG_DONE = new Set(['done', 'stopped', 'failed', 'exited']);
export function runningBackground(agents: AgentRecord[]): AgentRecord[] {
  return agents.filter((a) => a.kind === 'background' && !BG_DONE.has((a.state ?? a.status ?? '').toLowerCase()));
}

export function countAgents(sessions: SessionView[], agents: AgentRecord[], now = Date.now()) {
  const subs = sessions.filter((s) => isLive(s, now)).reduce((n, s) => n + s.subagents.length, 0);
  return { subagents: subs, background: runningBackground(agents).length };
}

export const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** Group a project's PLAN.md items by section, preserving order. */
export function groupBySection(items: NonNullable<ProjectInfo['plan']>['items']): Array<{ section: string; items: typeof items }> {
  const groups: Array<{ section: string; items: typeof items }> = [];
  for (const it of items) {
    const name = it.section || 'Tasks';
    let g = groups.find((x) => x.section === name);
    if (!g) { g = { section: name, items: [] }; groups.push(g); }
    g.items.push(it);
  }
  return groups;
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}
