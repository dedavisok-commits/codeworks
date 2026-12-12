import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture (test/features/launch.test.ts): always on, no launch part.
export const feature: ServerFeature = {
  id: 'lp-gamma',
  title: 'Launch test C',
  description: 'A test fixture without a launch part.',
  group: 'none',
  edition: 'both',
};
