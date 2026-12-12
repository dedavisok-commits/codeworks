import { usePrStates, stateForCwd } from './usePrs';
import { chipText } from './types';
import type { SlotProps } from '../types';

/**
 * A small chip with the pull request number and how its checks stand ("#12 ✓"), on a worksheet tab and in a Home session row.
 * A separate element: it never sets a colour of its own (the tab's text colour never changes, only its background), and shows nothing for
 * a session whose project the strip is not watching or that has no pull request.
 */
function Chip({ cwd }: { cwd?: string }) {
  const states = usePrStates();
  const s = stateForCwd(states, cwd);
  const text = s ? chipText(s) : '';
  if (!s || !text) return null;
  return <span data-testid="pr-chip" title={`${s.line}${s.branch ? ` (branch ${s.branch})` : ''}`} aria-label={`Pull request: ${s.line}`} style={{ fontSize: 11, marginLeft: 6, whiteSpace: 'nowrap', color: 'inherit' }}>{text}</span>;
}

export function TabChip({ session }: SlotProps['worksheet.tab']) { return <Chip cwd={session?.cwd} />; }
export function HomeChip({ session }: SlotProps['home.sessionRow']) { return <Chip cwd={session?.cwd} />; }
