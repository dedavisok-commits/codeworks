import type { WebFeature } from '../types';
import DatabaseWindow from './DatabaseWindow';

/** The Database window. Server: server/src/features/database/ and services/databases.ts. */
export const feature: WebFeature = {
  id: 'database',
  views: { database: DatabaseWindow },
};
