import type { WebFeature } from '../types';
import ReviewerTag from './ReviewerTag';
import SecondLookBanner from './SecondLookBanner';

/**
 * Second look, web side: the button and findings in the Changes window, and a "reviewer" mark on the tab of a
 * session it started. Server: server/src/features/second-look/. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'second-look',
  slots: [
    { slot: 'changes.banner', label: 'Second look: a fresh reviewer reports on your changes', order: 60, render: SecondLookBanner },
    { slot: 'worksheet.tab', label: 'Second look reviewer mark', render: ReviewerTag },
  ],
};
