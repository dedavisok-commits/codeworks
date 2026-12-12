import type { WebFeature } from '../types';
import { AllSessions } from './AllSessions';
import { WhereItWent } from './Section';

/**
 * Where the usage went, web side: a section in the Tools & connectors window (slot tools.section) and a card on Home
 * (slot home.card) listing every session. Title, group and switch: server/src/features/usage-where/index.ts. Nothing runs when this
 * module loads.
 */
export const feature: WebFeature = {
  id: 'usage-where',
  slots: [
    { slot: 'tools.section', label: 'Where it went', order: 100, render: WhereItWent },
    { slot: 'home.card', label: 'Where the usage went', order: 100, render: AllSessions },
  ],
};
