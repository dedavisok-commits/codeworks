import { EDU_DEFAULT, type ServerFeature } from '../types.js';
import officeHoursRoutes from './routes.js';

/**
 * Office-hours packet (Education): an "I'm stuck" button in the Conversation window that builds a short,
 * masked page from what CodeWorks saw in the session (the last prompts, the errors still open, what was tried, the files
 * and commits, the branch), for the student to copy or download and carry to office hours themselves. It keeps nothing and
 * sends nothing. Help: web/src/help/topics/office-hours.md. The web side: web/src/features/office-hours/.
 */
export const feature: ServerFeature = {
  id: 'office-hours',
  title: 'Office-hours packet',
  description: "Adds an I'm stuck button to the Conversation window that builds a short, masked page of what happened in the session, to copy or download.",
  group: 'edu',
  edition: 'both',
  defaultOn: EDU_DEFAULT,
  idea: 96,
  routes: (app, ctx) => officeHoursRoutes(app, ctx),
  stores: [{ name: 'Nothing of its own', where: 'files', perProject: false, whyNotPerProject: 'It keeps nothing: each page is built on request from the session log and CodeWorks\' own event log.' }],
};
