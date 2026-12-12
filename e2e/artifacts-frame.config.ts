import { defineConfig } from '@playwright/test';

// The sealed frame check (the Artifacts window's frame, web/src/win/parts/SealedFrame.tsx): a hostile page in the real
// SealedFrame, in a real Chromium, tries every way out it can. It needs no CodeWorks and no internet: the spec serves the
// parent page and the CDN hosts itself and refuses everything else, so it is safe to run any time:
//   npx playwright test -c e2e/artifacts-frame.config.ts
// No global setup (the main config's logs in to a CodeWorks). The spec launches its own browser, behind its own recording
// proxy, so every request the browser makes is seen, including the ones Playwright's own routing misses.
export default defineConfig({
  testDir: '.',
  testMatch: /artifacts-frame\.spec\.ts$/,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: '../test-results/artifacts-frame',
});
