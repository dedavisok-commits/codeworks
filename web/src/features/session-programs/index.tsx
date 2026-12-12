import type { WebFeature } from '../types';
import ProgramsCard from './ProgramsCard';

/**
 * A session's programs, web side: a "By session" card in the Activity page's System pane (slot system.card). Title,
 * group and switch are on the server (server/src/features/session-programs/index.ts). Help: web/src/help/topics/session-programs.md.
 * Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'session-programs',
  slots: [{ slot: 'system.card', label: 'Programs by session', order: 50, render: ProgramsCard }],
};
