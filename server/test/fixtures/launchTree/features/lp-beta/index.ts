import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture (test/features/launch.test.ts): off at home to begin with.
export const feature: ServerFeature = {
  id: 'lp-beta',
  title: 'Launch test B',
  description: 'A test fixture with a launch part, off to begin with.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  launch() { return { args: ['--beta=b'] }; },
};
