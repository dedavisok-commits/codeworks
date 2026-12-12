import type { WebFeature } from '../types';
import ParkCard from './ParkCard';

/**
 * Park the fleet, web side: a card on Home (slot home.card) with the sheet, each session's state, Skip, Bring back and
 * Clear. Title, group and switch: server/src/features/park/index.ts. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'park',
  slots: [{ slot: 'home.card', label: 'Park the fleet', order: 20, render: ParkCard }],
};
