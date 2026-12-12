import type { ServerFeature } from '../types.js';
import backupsRoutes from './routes.js';
import { startBackups } from './service.js';
import { DEFAULTS, parseSettings, type BackupSettings } from './store.js';

/**
 * Backups and Take everything with me (its Phase 2 part): encrypted copies of the chosen projects and of
 * CodeWorks' own records into a restic repository the person owns (an S3-compatible bucket, or a folder on another disk),
 * on a schedule, kept to the last N; a Restore drill that proves the newest copy comes back; and one archive of everything
 * to keep when the server goes away. restic comes from a pinned install step (deploy/install/steps/170-restic.*). Its Add
 * button for rented servers is lane 4D's. Help: web/src/help/topics/backups.md. The web side: web/src/features/backups/.
 */
export const feature: ServerFeature<BackupSettings> = {
  id: 'backups',
  title: 'Backups',
  description: 'Copies your projects and CodeWorks records, encrypted, to a place you own on a schedule, proves a copy comes back, and makes one archive of everything to keep.',
  group: 'serv',
  edition: 'both',
  // On for a new clean server (a student's only copy is often the server itself), off at home, where the owner's own
  // backups already run and an all-projects copy needs his choice of projects first.
  defaultOn: { home: false, clean: true },
  idea: 16,
  settings: { defaults: { ...DEFAULTS }, parse: parseSettings },
  routes: (app, ctx, f) => backupsRoutes(app, ctx, f),
  service: (ctx, f) => startBackups(ctx, f),
};
