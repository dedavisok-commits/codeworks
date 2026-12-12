import type { WebFeature } from '../types';
import { HelperMemory } from './HelperMemory';

/**
 * Helper memory, web side: a collapsed block in the Rules & memory window (slot rules.block, below the Budget). Title, group
 * and switch are on the server (server/src/features/helper-memory/index.ts). Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'helper-memory',
  slots: [{ slot: 'rules.block', label: 'Helper memory', order: 20, render: HelperMemory }],
};
