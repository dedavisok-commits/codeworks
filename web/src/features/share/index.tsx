import type { WebFeature } from '../types';
import ShareButton from './ShareButton';

/**
 * Share, web side: a Share button in the Preview toolbar (slot preview.button), drawn only where Share works (a clean
 * server). Title, group and switch are on the server (server/src/features/share/index.ts). Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'share',
  slots: [{ slot: 'preview.button', label: 'Share', order: 60, render: ShareButton }],
};
