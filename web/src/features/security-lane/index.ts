import type { WebFeature } from '../types';
import SecurityCheck from './SecurityCheck';

/**
 * Security lane: the Security check button and the "what is running" line in the Error inbox's button row.
 * The server side and the definition: server/src/features/security-lane/. Help: web/src/help/topics/security-lane.md.
 */
export const feature: WebFeature = {
  id: 'security-lane',
  slots: [{ slot: 'errors.button', label: 'Security check', render: SecurityCheck }],
};
