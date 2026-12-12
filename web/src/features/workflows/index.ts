import type { WebFeature } from '../types';
import WorkflowsSection from './WorkflowsSection';

/**
 * Workflow window and goal card, web side: a section in the Status & helpers window with the session's running
 * workflows, its /goal condition and its saved workflows. Server side and definition: server/src/features/workflows/.
 * Help: web/src/help/topics/workflows.md.
 */
export const feature: WebFeature = {
  id: 'workflows',
  slots: [{ slot: 'status.section', label: 'Workflows and goal', order: 50, render: WorkflowsSection }],
};
