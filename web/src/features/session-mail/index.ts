import type { WebFeature } from '../types';
import MailSection from './MailSection';
import MailStrip from './MailStrip';
import SessionRow from './SessionRow';
import SettingsCard from './SettingsCard';

/**
 * Session mail, web side: a strip in the Conversation window and a section in Status & helpers with the
 * notes sessions send each other, a New session row and a Settings card for what happens to notes from other sessions.
 * The definition, the record and the launch part: server/src/features/session-mail/. Help: web/src/help/topics/session-mail.md.
 */
export const feature: WebFeature = {
  id: 'session-mail',
  slots: [
    { slot: 'conversation.strip', label: 'Session mail strip', render: MailStrip },
    { slot: 'status.section', label: 'Session mail', render: MailSection },
    { slot: 'newSession.row', label: 'Notes from other sessions', render: SessionRow },
    { slot: 'settings.card', label: 'Notes from other sessions (default)', render: SettingsCard },
  ],
};
