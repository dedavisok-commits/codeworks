import { Text, makeStyles, tokens } from '@fluentui/react-components';
import type { WhereRow } from './types';
import { shareText } from './text';

const useStyles = makeStyles({
  row: { display: 'grid', gap: '2px', padding: '4px 0', borderBottom: `1px solid ${tokens.colorNeutralStroke3}`, minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3, overflowWrap: 'anywhere' },
  code: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, background: tokens.colorNeutralBackground3, padding: '1px 6px', borderRadius: '3px', overflowWrap: 'anywhere', userSelect: 'all' },
});

/** One row: its sentence and share, then the fix with the command first (to read and copy; CodeWorks never runs it). */
export function RowView({ row, compact = false }: { row: WhereRow; compact?: boolean }) {
  const s = useStyles();
  const share = shareText(row);
  return (
    <div className={s.row} role="listitem" data-testid="usage-row">
      <Text size={200}><b>{row.title}.</b> {row.text}</Text>
      {share && <Text size={100} className={s.muted}>{share}. Looks at {row.lookedBack}.</Text>}
      {!share && <Text size={100} className={s.muted}>Looks at {row.lookedBack}.</Text>}
      {!compact && row.fix && (
        <div style={{ display: 'grid', gap: 2 }}>
          {row.fix.command ? <Text size={200}>To fix it, run: <span className={s.code} data-testid="usage-command">{row.fix.command}</span></Text> : <Text size={200}>To fix it:</Text>}
          <Text size={100} className={s.muted}>{row.fix.note}</Text>
        </div>
      )}
    </div>
  );
}
