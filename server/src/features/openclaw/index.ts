import type { ServerFeature } from '../types.js';

/**
 * OpenClaw, one switch (in the clean edition, switched off by default): the Control page's
 * OpenClaw column (status, config with secrets masked, pairings, logs, a previewed config patch) and the gateway line in
 * the Tools & connectors window. The code is the program's own (routes/controlOpenclaw.ts, services/control/openclaw.ts,
 * web/src/win/control/OpenClawColumn.tsx); where this server's OpenClaw lives and what it is pinned to are the edition's
 * profile (profile().openclaw). While it is off its routes answer the feature-off 404 (plugins.ts), /api/box/status says
 * nothing of it, and nothing runs OpenClaw's command line.
 */
export const feature: ServerFeature = {
  id: 'openclaw',
  title: 'OpenClaw',
  description: 'An OpenClaw column on the Control page and its gateway in Tools & connectors: status, settings with secrets hidden, paired devices, logs and checked settings changes, for an OpenClaw installed on this server.',
  group: 'add',
  edition: 'both',
  defaultOn: { home: true, clean: false },
};
