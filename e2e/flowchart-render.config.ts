import { defineConfig } from '@playwright/test';

// The Flowchart window's render check (the Picture, web/src/win/parts/flowchart/MermaidPicture.tsx, and the canvas): the
// real mermaid in a real Chromium. It needs no CodeWorks and no internet: the spec bundles its own entry with esbuild and
// serves it itself on 127.0.0.1, and refuses every other address, so it is safe to run any time:
//   npx playwright test -c e2e/flowchart-render.config.ts
// No global setup (the main config's logs in to a CodeWorks).
export default defineConfig({
  testDir: '.',
  testMatch: /flowchart-(render|canvas)\.spec\.ts$/,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: '../test-results/flowchart-render',
});
