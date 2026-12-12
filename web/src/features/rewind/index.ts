import type { WebFeature } from '../types';
import RewindTab from './RewindTab';

/**
 * Rewind rail (the files part): a Rewind tab in the Changes window. The server side and the definition:
 * server/src/features/rewind/. Help: web/src/help/topics/rewind.md.
 */
export const feature: WebFeature = {
  id: 'rewind',
  slots: [{ slot: 'changes.tab', label: 'Rewind', render: RewindTab }],
};
