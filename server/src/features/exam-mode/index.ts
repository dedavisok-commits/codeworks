import type { ServerFeature } from '../types.js';
import { examNow, hhmm, studyStart } from './study.js';
import { STUDY_HELD_WHY } from './hold.js';

/**
 * Exam mode, this server's side: reads the exam flag the owner's CodeWorks writes (flag.ts), says "Exam until
 * HH:MM" in the top bar and the New session dialog, and, while the hold (hold.ts) is lifted, starts new and restarted
 * sessions as read-only study sessions (study.ts, through Sessions.studyFor). It ends by itself at the flag's end time, with
 * or without the owner's CodeWorks. Always on (group none): with no flag file it does nothing, and a switch the server's
 * own user could turn off would undo it more simply than sudo. A start on this server is refused only when the study
 * session can't be set up (fail closed); a start on another box is refused while the exam is on (Sessions.startOnBox), as
 * the study launch is made here only. Web side:
 * web/src/features/exam-mode/. Owner's side (home only): homeFeatures/clients/exam.ts.
 */
export const feature: ServerFeature = {
  id: 'exam-mode',
  title: 'Exam mode',
  description: 'While an exam flag is on, new sessions start as read-only study sessions and the top bar says until when.',
  group: 'none',
  edition: 'both',
  idea: 97,
  routes: async (app) => {
    // GET /api/exam-mode (behind the login): this server's exam now. Reads only.
    app.get('/api/exam-mode', async () => {
      const e = examNow();
      return e.on
        ? { exam: { until: e.until, startedAt: e.startedAt, untilText: hhmm(e.until), mode: e.mode, held: e.held, ...(e.held ? { heldWhy: STUDY_HELD_WHY } : {}) } }
        : { exam: null, ...(e.problem ? { problem: e.problem } : {}) };
    });
  },
  service: (ctx) => {
    const was = ctx.sessions.studyFor;
    ctx.sessions.studyFor = ({ account }) => studyStart(account);
    return () => { ctx.sessions.studyFor = was; };
  },
  stores: [{
    name: 'Exam flag (read only)',
    where: 'files',
    perProject: false,
    whyNotPerProject: "The flag is this server's, written by root; CodeWorks only reads it and keeps nothing.",
  }],
};
