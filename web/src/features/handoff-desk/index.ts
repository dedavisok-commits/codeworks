import type { WebFeature } from '../types';
import DeskButton from './DeskButton';
import DeskWindow from './DeskWindow';

/**
 * Handoff Desk, web side: the Handoff Desk window, where the owner reads each request a session dropped
 * for another project, edits it and presses Send (or Dismiss), and a top bar button with how many wait. The server side and
 * the definition: server/src/features/handoff-desk/. Help: web/src/help/topics/handoffdesk.md.
 */
export const feature: WebFeature = {
  id: 'handoff-desk',
  slots: [{ slot: 'topbar.item', label: 'Handoff Desk count', order: 70, render: DeskButton }],
  views: { handoffdesk: DeskWindow },
};
