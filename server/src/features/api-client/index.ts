import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

/**
 * API client as plain files. A section in Tools & connectors lists the project's `requests/<name>.request.json` files; Run
 * sends one from the server and shows the answer (status, time, headers, body, laid out readably), and Send response to Claude puts the
 * request and its answer in the message box on the person's press. Values (tokens) live in `requests/.secrets.env`, never in the file.
 * format.ts is the file, files.ts the folder, gate.ts where a request may go, run.ts the call, routes.ts the routes. No service,
 * tables or settings; nothing is stored, so there is no per-project store.
 */
export const feature: ServerFeature = {
  id: 'api-client',
  title: 'API client (requests as files)',
  description: 'Adds a section to Tools & connectors that runs web requests kept as plain files in the project (requests/) and can send the answer to Claude.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 87,
  routes,
  stores: [],
};
