import type { WebFeature } from '../types';
import FlowsButton from './FlowsButton';

/**
 * Flows, web side: a Flows button in the Browser window's toolbar (slot browser.button) that opens the record, review,
 * save and replay dialog. Title, group and switch are on the server (server/src/features/flows/index.ts). Nothing runs when this loads.
 */
export const feature: WebFeature = {
  id: 'flows',
  slots: [{ slot: 'browser.button', label: 'Flows', order: 50, render: FlowsButton }],
};
