import { Text } from '@fluentui/react-components';
import { age, debtWords, SPLIT_LINE } from './text';
import { openFinished, useFinishedCount } from './useFinished';

/**
 * Home's Finished work card (slot home.card): the review debt across every project, with the oldest few jobs in one line each.
 * It replaces the old rows of sessions that "finished its turn" in the last 30 minutes. Drawn only while finished work waits.
 */
const SHOWN = 4;

export default function HomeCard() {
  const { count, rows } = useFinishedCount();
  if (count === 0) return null;
  const now = Date.now();
  return (
    <div data-testid="finished-home" role="region" aria-label="Finished work" style={{ display: 'grid', gap: 6, padding: 12, border: '1px solid var(--colorNeutralStroke2)', borderRadius: 8 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Text weight="semibold" size={500}>Finished work</Text>
        <Text size={200} data-testid="finished-home-debt">{debtWords(count)}</Text>
        <button type="button" className="btn sm" style={{ marginLeft: 'auto' }} data-testid="finished-home-open" onClick={() => void openFinished()}>Open Finished work</button>
      </div>
      {rows.slice(0, SHOWN).map((c) => (
        <Text key={c.id} size={200} data-testid="finished-home-row"><b>{c.label}</b> in {c.project}: {c.line}, waiting {age(c.firstAt, now)}{c.notVerified ? `; ${c.notVerified} not verified` : ''}</Text>
      ))}
      {count > SHOWN && <Text size={200}>and {count - SHOWN} more, oldest first.</Text>}
      <Text size={200}>{SPLIT_LINE}</Text>
    </div>
  );
}
