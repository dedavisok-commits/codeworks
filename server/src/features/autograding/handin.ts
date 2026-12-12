import type { Ctx } from '../../ctx.js';
import { GRADING_ASSUMPTIONS as A } from './assumptions.js';
import { featureOn } from '../loader.js';
import { graderFor } from './grader.js';

/**
 * What Autograding adds to Course kit's Hand in: the newest finished run's score as two files in the zip, `score.json` and
 * `score.csv`, taken from CodeWorks' record (never from the copy in the project). The zip says whether the run was of the commit being
 * handed in, so the teacher sees at once when the score is older than the work. Nothing here runs a test: the student runs them in the
 * Grade tab; a hand-in only carries what is recorded. No finished run: nothing is added (null).
 */
export function scoreEntries(ctx: Ctx, project: string, head: string | null): Array<{ name: string; data: Buffer }> | null {
  if (!featureOn('autograding')) return null; // off: the hand-in holds no score
  const g = graderFor(ctx);
  const out = g.csv(project);
  if (!out) return null;
  const run = out.run;
  const sameWork = !!head && run.commit === head && !run.dirty;
  const score = {
    kind: 'codeworks-autograding-score', schema: 1, words: A.words, notAGrade: true, cleanRunNeeded: !A.cleanRunBuilt,
    score: run.score, outOf: run.outOf, at: new Date(run.at).toISOString(), commit: run.commit, handedInCommit: head,
    ranOnTheWorkHandedIn: sameWork, unsavedChangesWhenItRan: run.dirty, gradingHash: run.gradingHash, testsHash: run.testsHash,
    tests: run.tests.map((t) => ({ title: t.title, points: t.points, earned: t.earned, state: t.state, reason: t.reason })), resultHash: run.resultHash,
  };
  return [{ name: 'score.json', data: Buffer.from(JSON.stringify(score, null, 2)) }, { name: 'score.csv', data: Buffer.from(out.text) }];
}
