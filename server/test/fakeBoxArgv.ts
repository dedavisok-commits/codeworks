import { setClaudeStandInForTests } from '../src/services/tmux.js';

/**
 * For a test whose box is a fake SshBox that only records what it is sent, never a real box: under the test runner
 * RemoteTmux.tmux swaps a claude start for the stand-in (underTest), like this box's tmux, so a test that reads the
 * program a box session gets would see the stand-in. This keeps claude's argv as it was given (underTest escapes a
 * trailing ';' again, so the words are unescaped here first). Only for files whose own tmux is a stub that runs nothing;
 * returns the undo, for afterEach.
 */
export function keepClaudeArgvForFakeBox(): () => void {
  const was = setClaudeStandInForTests((argv) => argv.map((a) => (a.endsWith('\\;') ? `${a.slice(0, -2)};` : a)));
  return () => { setClaudeStandInForTests(was); };
}
