import type { WebFeature } from '../types';
import BlameTab from './BlameTab';

/**
 * Session blame: a "Which session?" tab in the Changes window. The server side and the definition:
 * server/src/features/session-blame/. Help: web/src/help/topics/session-blame.md.
 */
export const feature: WebFeature = {
  id: 'session-blame',
  slots: [{ slot: 'changes.tab', label: 'Which session?', render: BlameTab }],
};
