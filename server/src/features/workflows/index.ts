import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * Workflow window and goal card. A section in the Status & helpers window for the two Claude Code features that run
 * for a long time without a person typing: dynamic workflows (a script Claude writes and a runtime runs in the background) and
 * /goal (a finish condition a small model checks after every turn). It shows what Anthropic documents: each running workflow's
 * name, status and description from the list of background work every turn end carries, how long it has been listed, the saved
 * workflows of the project and the account (their `meta` text only), and the goal's condition. Phases, each agent's tokens and
 * the goal's verdicts are in files whose shape is not promised; they are not read, and the section says so. Pause and Stop are
 * not offered. It only reads. Folder: reader.ts (what is read and how it is masked), service.ts, routes.ts. The web side draws it
 * (web/src/features/workflows/).
 */
export const feature: ServerFeature = {
  id: 'workflows',
  title: 'Workflows and goal',
  description: "Shows a session's running workflows, saved workflows and /goal condition in the Status & helpers window.",
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 36,
  settings: { defaults: {}, parse: () => ({}) },
  routes,
};
