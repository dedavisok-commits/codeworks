import type { WebFeature } from '../types';
import SessionRow from './SessionRow';
import StatusSection from './StatusSection';

/**
 * The Learning dial, web side: a row in the New session dialog that shows and sets the project's level, and
 * one line in Status & helpers. Title, group and switch: server/src/features/learning-dial/index.ts. Help:
 * web/src/help/topics/learning-dial.md. Nothing runs when this module loads.
 */
export const feature: WebFeature = {
  id: 'learning-dial',
  slots: [
    { slot: 'newSession.row', label: 'Learning level', render: SessionRow },
    { slot: 'status.section', label: 'Learning level', render: StatusSection },
  ],
};
