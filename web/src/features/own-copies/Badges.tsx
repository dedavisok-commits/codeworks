import type { SlotProps } from '../types';

const title = (b: string, p: string) => `Works in its own copy, on branch ${b} (${p}). Merge or remove it from the Changes window's Own copy tab.`;

/** The worksheet tab's mark (slot worksheet.tab): the copy's branch, plain text in the tab's own colour (the tab colour rule never changes). */
export function CopyTabMark({ session }: SlotProps['worksheet.tab']) {
  if (!session.ownCopy) return null;
  return <span data-testid="own-copy-tab" title={title(session.ownCopy.branch, session.ownCopy.path)} style={{ color: 'inherit', fontSize: '0.8em', marginLeft: 4 }}>· {session.ownCopy.branch}</span>;
}

/** Home's session row (slot home.sessionRow): which copy and branch it works in. */
export function CopyHomeMark({ session }: SlotProps['home.sessionRow']) {
  if (!session.ownCopy) return null;
  return <span className="muted" data-testid="own-copy-home" title={title(session.ownCopy.branch, session.ownCopy.path)} style={{ marginLeft: 6, fontSize: '0.85em' }}>own copy · {session.ownCopy.branch}</span>;
}
