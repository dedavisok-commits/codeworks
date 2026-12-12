import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import helpShots from './src/help/shotsPlugin.ts';
import { HOME_PROFILE } from './src/profile/home.ts';
import { tempRunRoot } from '../server/test/tmpRun.ts';
import { testPath, testTmuxSocket } from '../server/test/tmuxRun.ts';

// The screenshots Help shows come from docs/screenshots/ (each e2e run refreshes them): see src/help/shotsPlugin.ts.
const at = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The edition (server/src/profile/index.ts): 'clean' for the clean package's build (scripts/pack-clean.sh, CW_EDITION=clean),
// and for a build of the clean source, whose home profile is the clean one, as on the
// server. Tests run as the home edition unless CW_EDITION=clean (a test of the clean edition mocks IS_CLEAN itself), as the
// server's do (server/test/editionPerFile.ts): in the clean source the home code paths then run with neutral values.
const EDITION = process.env.CW_EDITION === 'clean' || (HOME_PROFILE.edition === 'clean' && !process.env.VITEST) ? 'clean' : 'home';
// A test run is NODE_ENV=test even when the shell says production (this box's does): with production, vitest loads
// React's production build and the test files fail to load. Set here, before vitest reads it, and in test.env below.
if (process.env.VITEST) process.env.NODE_ENV = 'test';
const TEST_TMP = process.env.VITEST ? tempRunRoot() : '';
// Tests never reach CodeWorks' own tmux server or start a real Claude Code: server code a
// test loads gets the run's throwaway tmux socket (../server/test/tmuxRun.ts ends its server when the run ends) and the
// stand-in in place of claude, as the server's tests do (server/vitest.config.ts).
const TEST_TMUX = process.env.VITEST ? testTmuxSocket() : '';
const TEST_PATH = TEST_TMP ? testPath(TEST_TMP) : '';

export default defineConfig({
  define: { __CW_EDITION__: JSON.stringify(EDITION) },
  plugins: [react(), helpShots({ help: at('./src/help'), shots: at('../docs/screenshots') }, EDITION)],
  server: {
    port: 5180,
    proxy: {
      '/api': 'http://127.0.0.1:7600',
      '/ws': { target: 'ws://127.0.0.1:7600', ws: true },
    },
  },
  build: {
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@excalidraw')) return 'excalidraw';
          if (id.includes('monaco')) return 'monaco';
          if (id.includes('@xterm')) return 'xterm';
        },
      },
    },
  },
  // Test runs leave nothing in /tmp: the run's temp folder is removed when it ends, and each test
  // file gets one of its own inside it (../server/test/tmpRun.ts, src/test/tmpPerFile.ts). Only vitest makes it, never a build.
  // A busy box (several suites at once) gets more time per test and per wait: src/test/loadTimeouts.ts.
  test: {
    environment: 'jsdom',
    testTimeout: 20_000,
    setupFiles: ['src/test/loadTimeouts.ts', ...(TEST_TMP ? ['src/test/tmpPerFile.ts'] : [])],
    ...(TEST_TMP && {
      // NODE_ENV: 'test' even when the shell says production (vitest keeps a NODE_ENV it finds).
      env: { NODE_ENV: 'test', CODEWORKS_TEST_TMP_ROOT: TEST_TMP, CODEWORKS_TMUX_SOCKET: TEST_TMUX, CODEWORKS_TEST_CLAUDE_STAND_IN: '1', TMUX: '', TMUX_TMPDIR: '', PATH: TEST_PATH },
      globalSetup: ['../server/test/tmpRun.ts', '../server/test/tmuxRun.ts'],
    }),
  },
} as Parameters<typeof defineConfig>[0]);
