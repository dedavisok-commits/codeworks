import type { WebFeature } from '../types';
import RepeatsSection from './RepeatsSection';

/**
 * Repeating jobs, web side: its section in the Up next window. Title, group and switch:
 * server/src/features/repeats/index.ts. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'repeats',
  slots: [
    { slot: 'upnext.section', label: 'Repeating jobs', order: 120, render: RepeatsSection },
  ],
};
