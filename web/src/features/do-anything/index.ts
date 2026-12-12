import type { WebFeature } from '../types';
import DoAnything from './DoAnything';

/**
 * Do Anything box, web side: a search button in the top bar and the Ctrl+K key, opening one box that finds a
 * project, session, window, command, Help topic or setting and does it. The definition is server/src/features/do-anything/
 * (no server code). Help: web/src/help/topics/do-anything.md.
 */
export const feature: WebFeature = {
  id: 'do-anything',
  slots: [
    { slot: 'topbar.item', label: 'Do Anything box', order: 10, render: DoAnything },
  ],
};
