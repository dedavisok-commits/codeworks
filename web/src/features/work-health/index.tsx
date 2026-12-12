import type { WebFeature } from '../types';
import { WorkHealth } from './WorkHealth';

/**
 * Work health trends, web side: a collapsed section in the To-do & plan window (slot todo.section). Its title, group and
 * switch are on the server (server/src/features/work-health/index.ts). Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'work-health',
  slots: [{ slot: 'todo.section', label: 'Work health', order: 120, render: WorkHealth }],
};
