import { Card, CardHeader, Badge, Text, Button, makeStyles, tokens } from '@fluentui/react-components';
import { Bot20Regular, Open20Regular } from '@fluentui/react-icons';
import type { SessionView } from '../../lib/types';
import { STATUS } from '../theme';
import { go } from '../nav';
import { duration } from './actions';
import { sessionLabel } from '../Shell';
import { BoxTag } from './BoxTag';
import { AccountTag } from './AccountTag';
import { HelperTag } from './HelperTag';
import { BOX_UNREACHABLE, statusText } from './boxes';

const useStyles = makeStyles({
  card: { padding: '18px', gap: '10px', cursor: 'pointer', minHeight: '170px', ':hover': { boxShadow: tokens.shadow8 } },
  doing: { fontSize: tokens.fontSizeBase400, lineHeight: tokens.lineHeightBase400, display: '-webkit-box', WebkitLineClamp: '2', WebkitBoxOrient: 'vertical', overflow: 'hidden' },
  meta: { display: 'flex', gap: '14px', flexWrap: 'wrap', color: tokens.colorNeutralForeground3, fontSize: tokens.fontSizeBase200, alignItems: 'center' },
  bar: { height: '6px', borderRadius: '3px', background: tokens.colorNeutralBackground5, overflow: 'hidden' },
});

export default function SessionCard({ s: x }: { s: SessionView }) {
  const s = useStyles();
  const st = STATUS[x.status];
  const ctx = x.usage?.contextWindow ? Math.round((x.usage.contextTokens / x.usage.contextWindow) * 100) : null;
  const open = () => go({ page: 'session', sessionId: x.id, tmux: x.tmux, tab: 'chat' });
  return (
    <Card className={s.card} onClick={open} style={{ borderTop: `4px solid ${x.host && x.hostDown ? STATUS.idle.dot : st.dot}` }}>
      <CardHeader
        header={<Text weight="semibold" size={500}>{sessionLabel(x)}</Text>}
        description={<Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>{x.project}<BoxTag host={x.host} /><AccountTag account={x.account} /><HelperTag helper={x.helper} /></Text>}
        action={<Badge appearance="filled" color={x.host && x.hostDown ? 'danger' : st.color} size="large" style={{ whiteSpace: "nowrap" }}>{statusText(x)}</Badge>}
      />
      <Text className={s.doing}>{x.host && x.hostDown ? BOX_UNREACHABLE : x.status === 'needs_input' && x.needs ? x.needs.message : x.activity || 'Waiting'}</Text>
      {ctx !== null && (
        <div title={`Context ${ctx}% full`}>
          <div className={s.bar}><div style={{ width: `${Math.min(100, ctx)}%`, height: '100%', background: ctx > 80 ? tokens.colorPaletteRedBackground3 : tokens.colorBrandBackground }} /></div>
        </div>
      )}
      <div className={s.meta}>
        <span>{statusText(x)} for {duration(x.since)}</span>
        {x.model && <span>{x.model.replace(/^claude-/, '')}</span>}
        {x.subagents.length > 0 && <span><Bot20Regular style={{ verticalAlign: 'middle' }} /> {x.subagents.length} helper{x.subagents.length > 1 ? 's' : ''}</span>}
        {ctx !== null && <span>Context {ctx}%</span>}
        <span style={{ flex: 1 }} />
        <Button size="small" appearance="transparent" icon={<Open20Regular />} onClick={(e) => { e.stopPropagation(); open(); }}>Open</Button>
      </div>
    </Card>
  );
}
