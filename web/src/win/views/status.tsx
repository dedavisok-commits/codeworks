import { Text, Badge, tokens } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import { ZONE_COLOR, contextLine, useContextLive } from '../parts/ContextGauge';
import { statusLine, useClock, useStepBriefs } from '../parts/statusLine';
import { STATUS } from '../theme';
import { duration } from '../parts/actions';
import HeardLine from '../parts/HeardLine';
import { useStyles } from './styles';
import { Slot } from '../../features/Slot';

/** Claude's permission modes in the owner's words (the same names as the Mode menu). "default" is Claude Code's name for manual. */
const MODE_LABEL: Record<string, string> = {
  default: 'Ask me first', manual: 'Ask me first', acceptEdits: 'Accept edits', plan: 'Plan only', auto: 'Auto', bypassPermissions: 'Bypass',
};

export function StatusView({ session }: { session: SessionView }) {
  const s = useStyles();
  const st = STATUS[session.status];
  // How full the context is, the same reading as the Context meter: against the point it auto-compacts at, in its colours.
  const c = useContextLive(session.id);
  const steps = useStepBriefs();
  const now = useClock();
  return (
    <div className={s.pad}>
      <div className={s.kv}>
        <span className={s.muted}>State</span><span><Badge appearance="filled" color={st.color}>{st.label}</Badge> for {duration(session.since)}</span>
        {/* The status line (parts/statusLine.ts): the same words as its tab's tooltip, Home and the title bar. */}
        <span className={s.muted}>Doing</span><span data-testid="status-line">{statusLine(session, steps[session.id], now)}</span>
        <span className={s.muted}>Model</span><span>{session.model?.replace(/^claude-/, '') ?? '—'}</span>
        <span className={s.muted}>Mode</span><span>{MODE_LABEL[session.permissionMode ?? ''] ?? session.permissionMode ?? '—'}</span>
        <span className={s.muted}>Folder</span><span style={{ wordBreak: 'break-all' }}>{session.cwd}</span>
        <span className={s.muted}>Context</span><span data-testid="status-context">{contextLine(c).replace(/^Context: /, '')}</span>
        {/* When CodeWorks last heard its hooks and bridge; a session on another box reaches CodeWorks another way. */}
        {!session.host && <HeardLine sessionId={session.id} labelClass={s.muted} />}
      </div>
      {c && c.tokens !== null && c.percent !== null && (
        <div data-testid="status-context-bar" data-zone={c.zone} style={{ height: 10, borderRadius: 5, background: tokens.colorNeutralBackground5, overflow: 'hidden' }}>
          <div style={{ width: `${Math.min(100, c.percent)}%`, height: '100%', background: ZONE_COLOR[c.zone], transition: 'width .4s' }} />
        </div>
      )}
      <Text weight="semibold">Helpers running ({session.subagents.length})</Text>
      {session.subagents.length === 0 ? <Text className={s.muted}>None right now.</Text> : session.subagents.map((a) => (
        <div key={a.id} data-testid="helper-row">
          <Badge appearance="tint" color="important">{a.type}</Badge> <Text className={s.muted}>{duration(a.startedAt)}</Text>
          {/* The task Claude gave it (its Agent call's description), then the step it is on. */}
          <Text block size={200} data-testid="helper-task">{a.description ? <>Task: {a.description}</> : <span className={s.muted}>Task: not seen (CodeWorks didn't see the request that started it)</span>}</Text>
          <Text block size={200}>{a.activity}</Text>
        </div>
      ))}
      {session.lastError && <><Text weight="semibold" style={{ color: '#dc2626' }}>Last error</Text><Text size={200}>{session.lastError.message}</Text></>}
      <Slot name="status.section" props={{ session }} />
    </div>
  );
}

export default StatusView;
