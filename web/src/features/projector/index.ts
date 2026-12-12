import type { WebFeature } from '../types';
import PresentButton from './PresentButton';

/**
 * Projector layout, web side: the Present button in the top bar. What presenting does (the slim bar, the allow-list of
 * windows, the leaks closed in Overlays, Shortcuts, the tab strip and the Conversation, Composer and Preview windows) is
 * ordinary code that asks store.ts, so it works the same wherever it is drawn. Title, group and switch:
 * server/src/features/projector/index.ts. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'projector',
  slots: [
    { slot: 'topbar.item', label: 'Present button', order: 50, render: PresentButton },
  ],
};
