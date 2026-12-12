import type { WebFeature } from '../types';
import { DoneRow } from './DoneRow';
import { DoneTab } from './DoneTab';
import { HandBackCard } from './HandBackCard';

/**
 * The Done gate, web side: the Done tab of the Plan window, a Done row in the To-do & plan window, and the
 * hand-back card at the top of the Conversation window. Its title, group and switch are on the server
 * (server/src/features/done-gate/index.ts). Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'done-gate',
  slots: [
    { slot: 'plan.tab', label: 'Done', order: 60, render: DoneTab },
    { slot: 'todo.section', label: 'Done gate', render: DoneRow },
    { slot: 'conversation.topCard', label: 'Done gate hand-back', render: HandBackCard },
  ],
};
