import type { WebFeature } from '../types';
import { CopyHomeMark, CopyTabMark } from './Badges';
import CopyRow from './CopyRow';
import CopyTab from './CopyTab';

/**
 * Own-copy sessions, web side: New session's "Work in its own copy" row, the Changes window's Own copy tab
 * (compare, Merge, Remove), and the branch on Home's session row and the worksheet tab. The server side and the definition:
 * server/src/features/own-copies/ (the copies themselves: copies.ts). Help: web/src/help/topics/own-copies.md.
 */
export const feature: WebFeature = {
  id: 'own-copies',
  slots: [
    { slot: 'newSession.row', label: 'Work in its own copy', order: 60, render: CopyRow },
    { slot: 'changes.tab', label: 'Own copy', render: CopyTab },
    { slot: 'home.sessionRow', label: 'Own copy branch', render: CopyHomeMark },
    { slot: 'worksheet.tab', label: 'Own copy branch', render: CopyTabMark },
  ],
};
