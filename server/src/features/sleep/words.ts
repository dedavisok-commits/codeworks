import type { IdleHold } from '../../services/idleHolds.js';

/** Why a session is not put to sleep: the extra reasons Sleep has beyond the shared checks. */
export type SleepHold = IdleHold | 'helper' | 'not-codeworks' | 'asleep' | 'not-running' | 'no-conversation' | 'too-soon-timer' | 'memory-fine' | 'timer-off';

/** The reasons in plain words, as the Sleep now confirmation and the Asleep tooltip say them. */
export const HOLD_TEXT: Record<SleepHold, string> = {
  kept: 'it was marked as yours',
  desk: 'it is an always-on background session, which is never put to sleep',
  box: 'it runs on another box, which watches its own sessions',
  status: 'it is working, has ended or failed a turn',
  'not-reported': 'it has not finished a turn yet',
  question: 'Claude is asking you something',
  helpers: 'helpers it opened are still running',
  background: 'a background command or helper is still running in it',
  handoff: 'a handoff is under way, or written and waiting for you',
  busy: 'CodeWorks is typing in it right now',
  'too-soon': 'something happened in it recently',
  'too-soon-timer': 'it has not been idle long enough',
  'waiting-on-you': 'it has an item waiting on you',
  'ask-claude': 'it has an Ask AI question open',
  'console-job': 'a Dev Console job is running for it',
  'up-next': 'it has a job waiting in Up next',
  'cannot-tell': 'CodeWorks could not check it (a check that cannot be made keeps it awake)',
  'terminal-open': 'a Terminal window or terminal is attached to it',
  'dead-pane': 'its terminal pane has died',
  working: 'Claude is working on its screen',
  'unsent-text': 'there is unsent text in its message box',
  pinned: 'it is pinned awake',
  loop: 'it seems to run a repeating or scheduled task, which sleeping would stop',
  helper: 'a Claude session opened it as a helper, and helpers close by their own rule when they finish',
  'not-codeworks': 'it was not started by CodeWorks, so CodeWorks cannot start it the same way again',
  asleep: 'it is already asleep',
  'not-running': 'it is not running here',
  'no-conversation': 'nothing has been said in it yet, so there is nothing to wake it with',
  'memory-fine': 'memory is not short',
  'timer-off': 'the sleep timer was turned off',
};

export const WAKE_COST = 'Waking re-reads the whole conversation once, which uses some of your Claude usage (more if the pause was long).';

/** What Sleep now will do, said before it does it. */
export function willDoText(label: string): string {
  return `Sleep ${label}? This closes Claude Code in it, the way the End button does, so its memory is given back. The conversation stays on disk and its tab stays in place, marked Asleep. Nothing running is lost: it only sleeps when nothing is running in it. Wake (or sending a message to it) starts the same conversation again with the same settings. ${WAKE_COST}`;
}
