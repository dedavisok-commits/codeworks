import { Text, tokens } from '@fluentui/react-components';
import { fmtTokens, useProjectTokens } from '../parts/tokens';
import type { SessionView } from '../../lib/types';
import { TodoPlanView } from '../parts/TodoPlan';
import { useStyles } from './styles';
import { useSessionProject } from './shared';
import { Slot } from '../../features/Slot';

export function TodoView({ session }: { session: SessionView }) {
  const s = useStyles();
  const { project: proj, known } = useSessionProject(session.cwd, session.host);
  return (
    <div className={s.pad}>
      {/* The steps (click one for When / How / Who / ETA), the meters and the whole plan: parts/TodoPlan.tsx. */}
      <TodoPlanView session={session} />
      {/* Totals are summed over a project's folder: a folder session has none (never the whole folder, e.g. all of home). */}
      {proj ? <TokenSummary project={proj.path} sessionId={session.id} name={proj.name} />
        // A box session: asked with its folder and its id, which the server counts from that box's log copies only (never
        // this server's project at the same path), as the top bar's chip does. Only with a real session id: without one the
        // server has no box to scope by.
        : session.host ? (UUID_RE.test(session.id) ? <TokenSummary project={session.cwd} sessionId={session.id} name={session.project.replace(/^[^:]*:/, '') || undefined} /> : null)
        : known && <Text size={200} className={s.muted} data-testid="not-a-project" style={{ marginTop: 14 }}>Token totals are kept per project, and this session's folder isn't in one.</Text>}
      <Slot name="todo.section" props={{ session }} />
    </div>
  );
}

/** A Claude session id (the server scopes /api/tokens by a session's box only for one of these). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Tokens used: this project (all sessions, subagents and workflow agents) and this session. */
function TokenSummary({ project, sessionId, name }: { project: string; sessionId: string; name?: string }) {
  const t = useProjectTokens(project, sessionId);
  if (!t) return null;
  const row = (label: string, v: number, hint?: string) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }} title={hint}><Text size={200}>{label}</Text><Text size={200} weight="semibold">{fmtTokens(v)}</Text></div>
  );
  return (
    <div data-testid="token-summary" style={{ marginTop: 14, paddingTop: 10, borderTop: `1px solid ${tokens.colorNeutralStroke2}`, display: 'grid', gap: 3 }}>
      <Text weight="semibold">Tokens used{name ? ` on ${name}` : ''}</Text>
      {row('Total, all sessions', t.project.total)}
      {row('Last 24 hours', t.last24h)}
      {row('This session', t.session?.total ?? 0, 'Including its helper agents')}
      {row('Output (Claude writing)', t.project.output)}
      {row('New input', t.project.input + t.project.cacheWrite)}
      {row('Re-read from cache', t.project.cacheRead, 'Claude re-reading its own context each turn; counts far less against your limits than new tokens')}
      <Text size={100} style={{ color: tokens.colorNeutralForeground3 }}>{t.sessions} sessions{t.firstAt ? ` since ${new Date(t.firstAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : ''} · updates every minute</Text>
    </div>
  );
}

export default TodoView;
