import { defineConfig } from '@playwright/test';

// The fit check: the real Mark up editors on a page of their own (web/fit/), in a real Chromium, at several text sizes and
// window sizes. It needs no CodeWorks at all: the page is served by its own Vite (no proxy) and the spec answers every
// /api request in the browser, so it is safe to run any time: npx playwright test -c e2e/fit/playwright.config.ts
const PORT = Number(process.env.CW_FIT_PORT ?? 5191);
export default defineConfig({
  testDir: '.',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, screenshot: 'only-on-failure' },
  outputDir: '../../test-results/fit',
  webServer: {
    command: `npx vite --config web/fit/vite.config.ts`,
    cwd: '../..',
    env: { CW_FIT_PORT: String(PORT), NODE_ENV: 'development' },
    url: `http://127.0.0.1:${PORT}/index.html`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
