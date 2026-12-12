import type { WebFeature } from '../types';
import HealthAlert from './HealthAlert';
import HistoryCard from './HistoryCard';

/**
 * Server health history and alerts, web side: a History card in the Activity page's System pane (slot system.card) and
 * the health alerts in the top bar (slot topbar.item). Title, group and switch are on the server
 * (server/src/features/server-health/index.ts). Help: web/src/help/topics/server-health.md. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'server-health',
  slots: [
    { slot: 'system.card', label: 'Health history', order: 10, render: HistoryCard },
    { slot: 'topbar.item', label: 'Server health alerts', order: 60, render: HealthAlert },
  ],
};
