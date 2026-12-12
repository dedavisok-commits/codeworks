import type { WebFeature } from '../types';
import SettingsCard from './SettingsCard';
import StatusAlert from './StatusAlert';
import StatusStrip from './StatusStrip';

/**
 * Is it me or the service?, web side: a line under the Conversation window's header while a session ended in an API
 * error, and a button in the top bar while one sits on an "API error, retrying" line. Server side and definition:
 * server/src/features/claude-status/. Help: web/src/help/topics/claude-status.md.
 */
export const feature: WebFeature = {
  id: 'claude-status',
  slots: [
    { slot: 'conversation.strip', label: 'Service status line', order: 50, render: StatusStrip },
    { slot: 'topbar.item', label: 'Service status', order: 50, render: StatusAlert },
    { slot: 'settings.card', label: 'Service status check', render: SettingsCard },
  ],
};
