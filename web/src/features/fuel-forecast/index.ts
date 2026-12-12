import type { WebFeature } from '../types';
import ForecastPill from './ForecastPill';

/**
 * The Fuel forecast, web side: its pill in the top bar and the card it opens. Title, group and switch:
 * server/src/features/fuel-forecast/index.ts. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'fuel-forecast',
  slots: [{ slot: 'topbar.item', label: 'Fuel forecast', order: 45, render: ForecastPill }],
};
