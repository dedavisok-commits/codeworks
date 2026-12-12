import type { WebFeature } from '../types';
import JournalButton from './JournalButton';
import SettingsCard from './SettingsCard';

/**
 * Work journal and hand-in packet: a button on each of Home's project rows opens the journal's dialog
 * (what it holds, what to put in the packet, a preview, the downloads). The server side and the definition:
 * server/src/features/work-journal/. Help: web/src/help/topics/work-journal.md.
 */
export const feature: WebFeature = {
  id: 'work-journal',
  slots: [
    { slot: 'home.projectRow', label: 'Work journal', render: JournalButton },
    { slot: 'settings.card', label: 'Work journal settings', render: SettingsCard },
  ],
};
