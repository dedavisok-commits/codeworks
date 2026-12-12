import type { WebFeature } from '../types';
import DrillCard from './DrillCard';

/**
 * Injection drill: a card in Settings › Features. The server side and the definition:
 * server/src/features/injection-drill/. Help: web/src/help/topics/injection-drill.md.
 */
export const feature: WebFeature = {
  id: 'injection-drill',
  slots: [{ slot: 'settings.card', label: 'Injection drill', render: DrillCard }],
};
