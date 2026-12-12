import { EDU_DEFAULT, type ServerFeature } from '../types.js';
import { routes } from './routes.js';

export const feature: ServerFeature = {
  id: 'explain-it-back',
  title: 'Explain it back',
  description: 'After handing in work, Claude asks you questions about your own changes, one at a time, and writes you a practice report. No score.',
  group: 'edu',
  edition: 'both',
  defaultOn: { ...EDU_DEFAULT },
  idea: 95,
  routes,
  // Nothing of its own is kept in CodeWorks: the diff and the report are files in the student's project
  // (.codeworks/explain/), and the run is an ordinary interview record.
  stores: [],
};
