import type { WebFeature } from '../types';
import BackupAlert from './BackupAlert';
import BackupsCard from './BackupsCard';

/**
 * Backups and Take everything with me: its card in Settings › Features and its top-bar alert (a late
 * backup, a failed drill). The server side and the definition: server/src/features/backups/. Help: web/src/help/topics/backups.md.
 */
export const feature: WebFeature = {
  id: 'backups',
  slots: [
    { slot: 'settings.card', label: 'Backups', render: BackupsCard },
    { slot: 'topbar.item', label: 'Backup late or drill failed', order: 70, render: BackupAlert },
  ],
};
