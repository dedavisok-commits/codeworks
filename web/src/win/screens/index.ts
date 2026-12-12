import { screensSupported } from './bus';
import { startRegistry, useScreens } from './registry';
import { startOwner } from './owner';
import { startScreen } from './follow';
import { loadMonitors, stopOpening } from './placement';
import { startRouter } from './route';
import { startMoves } from './move';
import { SCREEN } from './protocol';

/**
 * Extra screens for one session: more CodeWorks browser windows, each showing more of the session's
 * windows. Main (screen 1) keeps the worksheet tabs and the active session; Screen 2 and 3 follow it. The shells start
 * this once; everything else imports from here.
 */

/**
 * Start this window's part: the registry, routing and moves, then main's lead (`startOwner`) or this screen's
 * (`startScreen`), and learn the monitors if that was allowed. Where screens don't work (a phone, a browser without
 * Web Locks) only `supported: false` is set, and no screen UI shows. Returns the function that stops all of it (React
 * StrictMode starts it twice in development).
 */
export function startScreens(): () => void {
  const supported = screensSupported();
  useScreens.setState({ supported });
  if (!supported) return () => undefined;
  const n = SCREEN;
  const stops = [startRegistry(), startRouter(), startMoves(), n === 1 ? startOwner() : startScreen(n)];
  void loadMonitors();
  return () => {
    for (const stop of stops.reverse()) stop();
    stopOpening();
  };
}

export { SCREEN, EXTRA, MS, screenName, type ScreenNo, type Extra, type FollowSheet, type FocusPayload, type FloatRect, type ScreenMsg, type ScreenMsgBody } from './protocol';
export { screensSupported, post, onMsg, waitFor, newId } from './bus';
export {
  useScreens, participating, screenOpen, openScreens, viewOnScreens, viewsElsewhere, type ScreenEntry, type ScreensState, type Follow,
} from './registry';
export { ownerId, reloadAll } from './owner';
export { closeThisScreen } from './follow';
export {
  openScreen, freeScreen, readSaved, writeSaved, placeFor, wmPermission, askWindowPlacement, wasAsked, loadMonitors, isExtended,
  type SavedScreen, type Monitor,
} from './placement';
export { ensureView, insertElsewhere } from './route';
export { moveToScreen, waitForScreen, type MoveResult } from './move';
export { templateFromScreens, applyTemplateEverywhere } from './templates';
