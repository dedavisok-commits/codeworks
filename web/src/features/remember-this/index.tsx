import type { WebFeature } from '../types';
import { RememberThis } from './RememberThis';

/**
 * Remember this, web side: a "Said more than once" block in the Rules & memory window (slot rules.block). Title, group and
 * switch are on the server (server/src/features/remember-this/index.ts). Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'remember-this',
  slots: [{ slot: 'rules.block', label: 'Said more than once', order: 30, render: RememberThis }],
};
