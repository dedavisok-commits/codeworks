import type { WebFeature } from '../types';
import FinishedAlerts from './FinishedAlerts';
import FinishedWork from './FinishedWork';
import HomeCard from './HomeCard';

/**
 * Finished-work queue, web side: the Finished work window (one card per finished job, with Land, Send back and Park),
 * a card on Home with the review debt across projects, and the debt count in the top bar. Title, group and switch:
 * server/src/features/finished-work/index.ts. Help: web/src/help/topics/finished.md. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'finished-work',
  slots: [
    { slot: 'home.card', label: 'Finished work', order: 10, render: HomeCard },
    { slot: 'topbar.item', label: 'Finished work count', order: 75, render: FinishedAlerts },
  ],
  views: { finished: FinishedWork },
};
