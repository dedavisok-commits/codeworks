import type { ServerFeature } from '../types.js';
import { routes } from './routes.js';

export const feature: ServerFeature = {
  id: 'right-sized-specs',
  title: 'Right-sized specs',
  description: 'Interview me asks for a size (Quick, Standard or Full), and a finished spec can be written out as a Spec Kit or Kiro folder.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  idea: 54,
  routes,
  // It keeps nothing of its own: the size is stored in the interview's own record (services/sessions.ts InterviewRecord),
  // and an export is files in the project that the person owns.
  stores: [],
};
