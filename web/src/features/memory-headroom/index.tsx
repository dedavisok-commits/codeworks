import type { WebFeature } from '../types';
import HeadroomCard from './HeadroomCard';

/**
 * Memory headroom check, web side: a card in the Activity page's System pane (slot system.card). The Browser window's
 * warning and the Mods window's language-server line come from the server (a notice with level warning, ModSummary.headroomNote),
 * so they need nothing here. Title, group and switch are on the server (server/src/features/memory-headroom/index.ts).
 */
export const feature: WebFeature = {
  id: 'memory-headroom',
  slots: [{ slot: 'system.card', label: 'Memory headroom', order: 20, render: HeadroomCard }],
};
