import type { WebFeature } from '../types';
import TriageButton from './TriageButton';

/**
 * Triage Run, web side: a top bar button and the T key start a walk through everything waiting on the person,
 * longest wait first, one card at a time with its real answer buttons. The definition is server/src/features/triage-run/
 * (no server code). Help: web/src/help/topics/triage-run.md.
 */
export const feature: WebFeature = {
  id: 'triage-run',
  slots: [
    { slot: 'topbar.item', label: 'Triage Run', order: 20, render: TriageButton },
  ],
};
