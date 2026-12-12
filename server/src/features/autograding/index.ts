import { EDU_DEFAULT, type ServerFeature } from '../types.js';
import { graderFor } from './grader.js';
import { stores } from './store.js';

/**
 * Autograding (Education). The teacher's tests (grading.json: commands, time limits, points) run on a person's say-so or on a
 * timer in the student's project, through the shared command runner (lib/commandRunner.ts: bubblewrap required, no network, project
 * read-only), and write a score and feedback. The record is kept in CodeWorks' own state; .codeworks/grade/result.json and feedback.md
 * are copies, and the CSV for the teacher is built from the record. It is a practice score "as run on your server", never a grade: a
 * mark needs a clean run on the teacher's side (not built here). No school, student or teacher account is contacted and nothing is sent
 * anywhere. The assumptions made while the school's answers are not in are in assumptions.ts, all in one place.
 */
export const feature: ServerFeature = {
  id: 'autograding',
  title: 'Autograding',
  description: "Runs the teacher's approved tests in a project and writes a practice score and feedback to a plain file.",
  group: 'edu',
  edition: 'both',
  defaultOn: { ...EDU_DEFAULT },
  idea: 93,
  stores,
  async routes(app, ctx) { await (await import('./routes.js')).routes(app, ctx); },
  service(ctx) { return graderFor(ctx).start(); },
};
