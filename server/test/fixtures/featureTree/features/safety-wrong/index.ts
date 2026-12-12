import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: a Safety feature with the wrong starting state (must be off at home, on in clean).
export const feature: ServerFeature = {
  id: 'safety-wrong', title: 'Wrong', description: 'A test fixture.', group: 'safety', edition: 'both', defaultOn: { home: true, clean: true },
};
