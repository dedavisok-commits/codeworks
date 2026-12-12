import type { SlotProps } from '../types';

/** The worksheet tab's mark (slot worksheet.tab): "Asleep", plain text in the tab's own colour (the tab colour rule never changes). */
export default function TabBadge({ session }: SlotProps['worksheet.tab']) {
  if (!session.asleep) return null;
  return <span data-testid="sleep-tab" title="Asleep: its memory is free. Open it to wake it." style={{ color: 'inherit', fontSize: '0.8em', marginLeft: 4 }}>· Asleep</span>;
}
