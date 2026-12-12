import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture (test/features/launch.test.ts): on at home, a launch part that echoes what it was given.
export const feature: ServerFeature = {
  id: 'lp-alpha',
  title: 'Launch test A',
  description: 'A test fixture with a launch part.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: true, clean: true },
  launch(input, _ctx, f) { return { args: ['--alpha', 'a'], env: { LP_ALPHA: JSON.stringify({ options: input.options, restart: input.restart, on: f.isOn() }) }, carry: 'a' }; },
};
