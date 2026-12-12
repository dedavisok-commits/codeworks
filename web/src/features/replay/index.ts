import type { WebFeature } from '../types';
import ReplayButton from './ReplayButton';
import ReplayWindow from './ReplayWindow';

/**
 * Session replay: the Replay window, and a Replay button in the Conversation window's header that opens
 * it. The server side and the definition: server/src/features/replay/. Help: web/src/help/topics/replay.md.
 */
export const feature: WebFeature = {
  id: 'replay',
  slots: [{ slot: 'conversation.header', label: 'Replay', render: ReplayButton }],
  views: { replay: ReplayWindow },
};
