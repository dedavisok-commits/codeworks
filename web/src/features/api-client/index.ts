import type { WebFeature } from '../types';
import ApiClientSection from './Section';

/**
 * API client as plain files, web side: a section in the Tools & connectors window (slot tools.section) that lists the
 * project's request files, saves them on a press, runs them and sends the answer to Claude on a press. Title, group and switch are on
 * the server (server/src/features/api-client/index.ts). Nothing runs when this loads.
 */
export const feature: WebFeature = {
  id: 'api-client',
  slots: [{ slot: 'tools.section', label: 'API requests', order: 60, render: ApiClientSection }],
};
