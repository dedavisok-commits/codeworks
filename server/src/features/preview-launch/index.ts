import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * Preview launch (second half), read only. Reads `.claude/launch.json` (the file Claude's desktop app keeps for a project's dev
 * servers) and lists its servers in a Preview toolbar popover: the exact command, the folder, the port and the env names, with a
 * "Copy command" button. It starts nothing: the person runs the command in a terminal. (Start and Stop were built and tested but are
 * parked on branch p2-preview-start: the run rule needs a bubblewrap mode that shares loopback networking and the person's toolchain.)
 * No service, tables or settings. Folder: launchConfig.ts (the reader), routes.ts.
 */
export const feature: ServerFeature = {
  id: 'preview-launch',
  title: 'launch.json servers in Preview',
  description: 'Lists the dev servers in a project\'s .claude/launch.json in Preview, with the exact command to copy and run in a terminal.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 53,
  routes,
  stores: [],
};
