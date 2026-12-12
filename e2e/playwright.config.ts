import { defineConfig } from '@playwright/test';
import { signPass } from './marks-clean-kit';

// A test copy of the clean edition (CW_COPY_KEY: the private key of its pretend Cloudflare Access team, see
// marks-clean-kit.ts) refuses every request without Access's pass, so every page of the run carries one, good for 6 hours.
const cleanPass = process.env.CW_COPY_KEY ? { 'Cf-Access-Jwt-Assertion': signPass(6) } : undefined;

// CW_URL: the deployed HTTPS URL (default) or http://localhost:7600 for dev runs.
export default defineConfig({
  testDir: '.',
  // The fit check (fit/) has its own config: it serves its own page and never runs against a CodeWorks.
  testIgnore: [/[\\/]e2e[\\/]fit[\\/]/],
  // v2-import and v2-browser open only pages of the test project (~/projects/test), and v2-control serves the Control
  // page test data in every card that could list cron files, Apache sites or projects (2026-10-14). Never point a spec
  // at a site that is off limits, and save only single-window crops of the test project.
  // The specs run against the live CodeWorks, whose recent folders record every session they start: note the list
  // before the run and take the run's own sessions back out of it after.
  globalSetup: './global-setup.ts',
  globalTeardown: './global-teardown.ts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list'], ['json', { outputFile: '../test-results/e2e.json' }]],
  use: {
    baseURL: process.env.CW_URL ?? 'https://serverhost:7443',
    ...(cleanPass ? { extraHTTPHeaders: cleanPass } : {}),
    // The cert chain is checked outside the browser (curl with the server's own CA); the test browser has no NSS store.
    ignoreHTTPSErrors: true,
    viewport: { width: 1600, height: 1000 },
    permissions: ['clipboard-read', 'clipboard-write', 'notifications'],
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    actionTimeout: 20_000, // a wrong selector fails fast instead of hanging until the test timeout
  },
  outputDir: '../test-results/artifacts',
});
