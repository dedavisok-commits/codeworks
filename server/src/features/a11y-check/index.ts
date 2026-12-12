import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * Accessibility check. A button in the Preview toolbar opens a page the project itself serves in CodeWorks' own server
 * browser, runs axe-core (WCAG 2.0 to 2.2, levels A and AA) and lists the problems found: image without a text alternative, button
 * with no name, text too faint, field with no label. Worded as "problems found", never "accessible": axe finds only part of them.
 * The result is not stored; Send to Claude is the person's own press. run.ts is the run, axe.ts trims and masks what comes back,
 * routes.ts the one route. No service, tables or settings.
 */
export const feature: ServerFeature = {
  id: 'a11y-check',
  title: 'Accessibility check',
  description: 'Adds a Preview button that checks a page your project serves for accessibility problems (axe-core) and can send the list to Claude as fix jobs.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 86,
  routes,
  stores: [],
};
