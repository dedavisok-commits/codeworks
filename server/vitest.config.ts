import { defineConfig } from 'vitest/config';
import fs from 'node:fs';
import path from 'node:path';
import { tempRunRoot } from './test/tmpRun.ts';
import { testPath, testTmuxSocket } from './test/tmuxRun.ts';

// Tests never touch ~/.codeworks: each run gets a throwaway data dir, inside the run's temp folder (test/tmpRun.ts), which
// is removed when the run ends; each test file gets a temp folder of its own there (test/tmpPerFile.ts).
const run = tempRunRoot();
const data = path.join(run, 'data');
fs.mkdirSync(data, { recursive: true, mode: 0o700 });
// Tests never reach CodeWorks' own tmux server or start a real Claude Code: each run gets a
// throwaway tmux socket, whose server test/tmuxRun.ts ends when the run ends, with TMUX and TMUX_TMPDIR blanked (a bare
// tmux would go to the server the run was started from; a long TMUX_TMPDIR makes tmux fall back to its default server);
// and a session start a test forgot to stub runs a stand-in program in place of claude (services/tmux.ts underTest). A
// `claude` stand-in goes first on PATH too (test/tmuxRun.ts claudeStandInDir), for claude run by name outside tmux.
const tmuxSocket = testTmuxSocket();
const testPathEnv = testPath(run);
// The tests answer the same whether or not a web build (web/dist) is on disk: the server's web app folder is one that never
// exists (config.ts WEB_DIST), so an unknown address gets the not-found answer, never the app page. A test of the page
// itself hands buildApp a folder of its own (test/appStatic.test.ts).
const noWebBuild = path.join(run, 'no-web-build');

export default defineConfig({
  // 20 s per test: the Android tests drive fake adb/device processes (one Node process per call), which a busy box
  // (another session building, the whole suite in parallel) slows far past the 5 s default.
  test: {
    testTimeout: 20_000,
    // NODE_ENV: 'test' even when the shell says production (vitest keeps a NODE_ENV it finds): the test-only switches
    // (exam mode's setStudyHoldForTests, setExamOptsForTests) refuse to work outside tests.
    env: {
      NODE_ENV: 'test', CODEWORKS_DATA_DIR: data, CODEWORKS_TEST_ALLOW_TMP_ROOTS: '1', CODEWORKS_TEST_TMP_ROOT: run,
      CODEWORKS_TMUX_SOCKET: tmuxSocket, CODEWORKS_TEST_CLAUDE_STAND_IN: '1', TMUX: '', TMUX_TMPDIR: '',
      PATH: testPathEnv, CODEWORKS_WEB_DIST: noWebBuild,
      // Times and dates are written in the server's own local time zone; the tests pin one, so they answer the same on any box.
      TZ: 'UTC',
    },
    globalSetup: ['test/tmpRun.ts', 'test/tmuxRun.ts'],
    setupFiles: ['test/tmpPerFile.ts', 'test/editionPerFile.ts'],
  },
});
