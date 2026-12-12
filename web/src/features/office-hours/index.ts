import type { WebFeature } from '../types';
import StuckButton from './StuckButton';

/**
 * Office-hours packet: an "I'm stuck" button in the Conversation window's header. The server side and the
 * definition: server/src/features/office-hours/. Help: web/src/help/topics/office-hours.md.
 */
export const feature: WebFeature = {
  id: 'office-hours',
  slots: [{ slot: 'conversation.header', label: "I'm stuck", render: StuckButton }],
};
