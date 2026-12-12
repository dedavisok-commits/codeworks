import type { WebFeature } from '../types';
import { RoleRow } from './RoleRow';

/** Session roles. Its title, group and switch come from the server definition (server/src/features/session-roles). Order -10: the top of New session. */
export const feature: WebFeature = {
  id: 'session-roles',
  slots: [{ slot: 'newSession.row', label: 'Role', order: -10, render: RoleRow }],
};
