import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';
import { migrate } from './store.js';

/**
 * Window use. A count, on this server only, of which kinds of window get added and brought to the front, with a
 * readout in Settings › Features, Reset, and this feature's own switch as the off switch. Nothing is sent anywhere, nothing
 * but the kind, how it came up and the first and last time is kept (no project, session or text), and the counts guide
 * defaults; they never hide or remove a window. The web side is web/src/features/window-use/.
 * Off at first in the clean edition: a counter is something a person turns on.
 */
export const feature: ServerFeature = {
  id: 'window-use',
  title: 'Window use',
  description: 'Counts, on this server only, which kinds of window you add and use, so you can see which ones you never open. Nothing is sent anywhere.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: false },
  idea: 117,
  migrate,
  routes,
  // Nothing to set; the settings only exist so that Settings › Features can show the card with the counts under the switch.
  settings: { defaults: {}, parse: () => ({}) },
  stores: [{
    name: 'Window use counts',
    where: 'db',
    perProject: false,
    whyNotPerProject: 'It counts kinds of window, with no project, folder, session or text: nothing in it belongs to one project.',
  }],
};
