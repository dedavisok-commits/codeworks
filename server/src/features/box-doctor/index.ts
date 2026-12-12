import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * Box Doctor. One card in the Activity page's System pane that checks the server CodeWorks runs on and shows each
 * check as a plain row (fine, worth a look, broken, or can't tell) with what to do: Claude's hooks, disk space, tmux, Claude
 * Code, Chrome, services, the tunnel, security updates, and a note that backups can't be seen from inside. A button downloads
 * the rows as a masked text file, to hand to whoever helps. It runs only when asked, reads files (no command is run), changes
 * nothing, and sends nothing: no address and no email draft. Files: checks.ts (the rows), gather.ts (the readings), bundle.ts
 * (the masked report), routes.ts. The web side is web/src/features/box-doctor/.
 */
export const feature: ServerFeature = {
  id: 'box-doctor',
  title: 'Box Doctor',
  description: 'Checks this server (hooks, disk, tmux, Claude Code, Chrome, services, tunnel, security updates) and shows what is wrong in plain words, with a masked report you can download.',
  group: 'serv',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 76,
  routes,
  stores: [],
};
