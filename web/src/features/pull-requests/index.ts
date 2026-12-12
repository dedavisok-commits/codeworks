import type { WebFeature } from '../types';
import PrBanner from './PrBanner';
import { HomeChip, TabChip } from './PrChip';

/**
 * The Pull request and checks strip, web side: the line and buttons at the top of the Changes window, and a small chip on
 * a worksheet tab and in a Home session row. Server: server/src/features/pull-requests/. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'pull-requests',
  slots: [
    { slot: 'changes.banner', label: 'Pull request strip: the branch\'s pull request, checks and fix buttons', order: 70, render: PrBanner },
    { slot: 'home.sessionRow', label: 'Pull request chip', render: HomeChip },
    { slot: 'worksheet.tab', label: 'Pull request chip', render: TabChip },
  ],
};
