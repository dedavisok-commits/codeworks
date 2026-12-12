import type { WebFeature } from '../types';
import { StarterRow } from './StarterRow';

/** Reset to starter: its row at the top of the Restore points tab. Server: server/src/features/reset-starter/. */
export const feature: WebFeature = {
  id: 'reset-starter',
  slots: [{ slot: 'restore.section', label: 'Reset to starter', render: StarterRow }],
};
