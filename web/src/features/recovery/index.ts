import type { WebFeature } from '../types';
import RecoveryCard from './RecoveryCard';

/**
 * Whole-box recovery, web side: a card on Home (slot home.card), shown only while sessions are waiting to be recovered.
 * Title, group and switch: server/src/features/recovery/index.ts. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'recovery',
  slots: [{ slot: 'home.card', label: 'Recovery', order: 10, render: RecoveryCard }],
};
