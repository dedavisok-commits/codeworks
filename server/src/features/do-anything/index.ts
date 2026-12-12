import type { ServerFeature } from '../types.js';

/**
 * Do Anything box. Ctrl+K, or a search button in the top bar, opens one box that searches projects, sessions,
 * windows, commands, Help topics and Settings sections, and runs the one you pick. It is all in the browser, built from lists
 * the page has already loaded plus two requests to routes that already exist (each project's Continue last, once when the box
 * opens, and, after a pause in typing, the same past-conversation search Home uses), so this side is the definition only:
 * no routes, no service, no tables. The web side is web/src/features/do-anything/.
 */
export const feature: ServerFeature = {
  id: 'do-anything',
  title: 'Do Anything box',
  description: 'Ctrl+K opens one box that finds a project, session, window, command, Help topic or setting and does it.',
  group: 'sess',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 30,
};
