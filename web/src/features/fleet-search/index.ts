import type { WebFeature } from '../types';
import FleetSearchCard from './FleetSearchCard';

/**
 * Fleet search: Home's "What Claude did" card. The server side and the definition:
 * server/src/features/fleet-search/. Help: web/src/help/topics/fleet-search.md.
 */
export const feature: WebFeature = {
  id: 'fleet-search',
  slots: [{ slot: 'home.card', label: 'What Claude did', order: 50, render: FleetSearchCard }],
};
