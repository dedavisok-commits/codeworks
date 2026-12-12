import fs from 'node:fs';
import path from 'node:path';
import type { ServerFeature } from '../types.js';
import { DECISIONS_DIR } from './store.js';
import { routes } from './routes.js';

/** The one line a new session is told, only in a project that already has decisions. */
export const DECISIONS_NOTE = `This project keeps its settled decisions in ${DECISIONS_DIR}/ (README.md there lists them). Look there before you reopen a question that may already be settled.`;

export const feature: ServerFeature = {
  id: 'decision-log',
  title: 'Decision log',
  description: 'A "Keep as decision" button on an answered question writes one short file in docs/decisions; later ones replace earlier ones.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 49,
  routes,
  // Its data is plain files in each project (docs/decisions); CodeWorks keeps nothing of its own.
  stores: [],
  // Once, in a single line, a session is told to look in the folder before it reopens an argument. Only where the folder is.
  launch(input) {
    if (input.kind !== 'project') return null;
    try {
      // The project's folder (where decisions are kept), whichever folder inside it the session starts in.
      const st = fs.lstatSync(path.join(input.project ?? input.cwd, DECISIONS_DIR));
      return st.isDirectory() ? { promptNote: DECISIONS_NOTE } : null;
    } catch { return null; }
  },
};
