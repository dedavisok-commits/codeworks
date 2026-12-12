import { Text, tokens } from '@fluentui/react-components';
import type { SlotProps } from '../types';
import { rowText } from './text';
import { useDone } from './useDone';

/** A line in the To-do & plan window: the Done gate's state for the session's project. Draws nothing for a folder that is not in a project. */
export function DoneRow({ session }: SlotProps['todo.section']) {
  const { status } = useDone({ session: session.id }, { slowMs: 15000 });
  if (!status) return null;
  return (
    <div data-testid="done-row" style={{ marginTop: 14, paddingTop: 10, borderTop: `1px solid ${tokens.colorNeutralStroke2}` }}>
      <Text weight="semibold">Done gate </Text>
      <Text size={200}>{rowText(status)}</Text>
    </div>
  );
}
