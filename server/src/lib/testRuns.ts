/**
 * CodeWorks' own automatic tests (the e2e run, about 100 checks each time a feature ships) start their Claude sessions
 * in one throwaway project, ~/projects/test (e2e/helpers.ts TEST_PROJECT). A session there is a test session: the server
 * marks it (`test: true` on its view and on its row in the past-sessions list), and the web app leaves it out of what is
 * meant for the owner (the needs-you button, notifications, the context alert, Home's Needs you and Running now, the Home
 * ribbon's Open buttons, the phone page). Home's Sessions list shows them only with "Show test sessions" ticked, and the
 * test browser itself (localStorage cw-e2e = 1) still sees them everywhere.
 */

import { profile } from '../profile/index.js';export const TEST_FOLDER = profile().testFolder;

/** Whether a folder is the test project or inside it. Only this server's own sessions count: a box's folder of the same
 *  name is another project there. */
export function isTestFolder(cwd: string | undefined, host?: string, folder = TEST_FOLDER): boolean {
  if (host || !cwd) return false;
  const c = cwd.replace(/\/+$/, '');
  return c === folder || c.startsWith(`${folder}/`);
}

/** Set or clear a session view's test mark from its folder (the field is left out entirely when it isn't one). */
export function markTest<T extends { cwd: string; host?: string; test?: boolean }>(v: T, folder = TEST_FOLDER): T {
  if (isTestFolder(v.cwd, v.host, folder)) v.test = true; else delete v.test;
  return v;
}

/**
 * Whether a request comes from a test run: its login is not one CodeWorks' own sign-in made (auth_sessions.real_login is 0;
 * lib/auth.ts getSession reads it), such as one an e2e run minted straight into the database (e2e/helpers.ts
 * mintSessionId), whatever branch its helpers come from. What such a run makes is thrown away after it, so nothing outside
 * CodeWorks hears of it: a project it makes doesn't start the rules index's refresh (services/rulesIndex.ts).
 */
export function isTestRun(req: { cwSession?: { testRun?: true } }): boolean {
  return req.cwSession?.testRun === true;
}
