import { useApp } from '../store/app';

/**
 * CodeWorks' own automatic tests start their sessions in the test project; the server marks those sessions `test: true`
 * (server/src/lib/testRuns.ts). What is meant for the owner leaves them out: the needs-you button and its flashing, the
 * window title's count and the banner, notifications, the context alert, Home's Needs you, At a glance and Running now,
 * the Home ribbon's Open buttons, and the phone page. Home's Sessions list shows them only with "Show test sessions".
 *
 * The test browser itself sets localStorage cw-e2e = 1 (e2e/helpers.ts login, and each spec's start), and sees every
 * session as before, so the tests still find their own sessions everywhere.
 */
export function isTestBrowser(): boolean {
  try { return localStorage.getItem('cw-e2e') === '1'; } catch { return false; }
}

/**
 * The sessions meant for the owner: all but CodeWorks' own test sessions, and all but the ones he hid (`hidden`: the session
 * itself or its folder; shown again while "Show them" is on, store/app.ts showHidden). The test browser gets the list
 * unchanged, test sessions included, but it too leaves out hidden ones.
 */
export function forYou<T extends { test?: boolean; hidden?: boolean }>(sessions: T[]): T[] {
  const showHidden = useApp.getState().showHidden;
  const leaveTests = !isTestBrowser() && sessions.some((s) => s.test);
  const leaveHidden = !showHidden && sessions.some((s) => s.hidden);
  if (!leaveTests && !leaveHidden) return sessions;
  return sessions.filter((s) => !(leaveTests && s.test) && !(leaveHidden && s.hidden));
}
