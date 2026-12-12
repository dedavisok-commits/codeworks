import type { ServerFeature } from '../types.js';

/**
 * Other boxes, one switch (in the clean edition, switched off by default): sessions on
 * other computers on the network over SSH, Settings › Other boxes and the New session
 * dialog's "Where" choice. The code is the program's own (services/remote/, routes/boxes.ts, routes/boxProjects.ts,
 * web/src/panels/Settings/Boxes.tsx). While it is off its routes answer the feature-off 404 (plugins.ts), the box
 * manager holds no connection (index.ts reads the box list through services/remote/boxLists.ts), no session starts on a
 * box (Sessions.readyBox), sessions already on a box are only marked not reachable (never ended), and the settings and
 * windows don't offer it. The saved box list is kept for when it is on again.
 */
export const feature: ServerFeature = {
  id: 'remote-boxes',
  title: 'Other boxes',
  description: 'Run sessions on other computers on your network over SSH: Settings › Other boxes and a Where choice in New session.',
  group: 'add',
  edition: 'both',
  defaultOn: { home: true, clean: false },
  service(ctx) {
    // The box manager reads the list through the switch, so syncing now connects the boxes; the stop syncs again once off.
    void ctx.syncBoxes?.().catch(() => undefined);
    return () => { void ctx.syncBoxes?.().catch(() => undefined); };
  },
};
