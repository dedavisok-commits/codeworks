import type { WebFeature } from '../types';
import WatchAlert from './WatchAlert';
import WatchCard from './WatchCard';

/**
 * Watch my site, web side: a card in the Activity page's System pane (slot system.card) and a top-bar alert button
 * (slot topbar.item, the shared components/ServerAlert.tsx). Title, group and switch are on the server
 * (server/src/features/watch-my-site/index.ts). Help: web/src/help/topics/watch-my-site.md. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'watch-my-site',
  slots: [
    { slot: 'system.card', label: 'Watch my site', order: 30, render: WatchCard },
    { slot: 'topbar.item', label: 'Site and job alerts', order: 65, render: WatchAlert },
  ],
};
