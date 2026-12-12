import type { WebFeature } from '../types';
import { DatabaseCopies, PointDatabase } from './DatabaseCopies';

/** Database restore points: their parts of the Restore points tab. Server: server/src/features/db-restore/. */
export const feature: WebFeature = {
  id: 'db-restore',
  slots: [
    { slot: 'restore.section', label: 'Database copies', order: 200, render: DatabaseCopies },
    { slot: 'restore.point', label: 'Database at this point', render: PointDatabase },
  ],
};
