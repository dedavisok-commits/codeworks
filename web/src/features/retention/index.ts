import type { WebFeature } from '../types';
import RetentionCard from './RetentionCard';

/**
 * Data and retention: its card in Settings › Features (the periods, and Delete project). The server side and
 * the definition: server/src/features/retention/. Help: web/src/help/topics/retention.md.
 */
export const feature: WebFeature = {
  id: 'retention',
  slots: [{ slot: 'settings.card', label: 'Data and retention', render: RetentionCard }],
};
