import type { ServerFeature } from '../../../../../src/features/types.js';
import { EDU_DEFAULT } from '../../../../../src/features/types.js';

// A test fixture: an Education feature (the group has one switch).
export const feature: ServerFeature = { id: 'sw-edu-a', title: 'Edu a', description: 'A test fixture.', group: 'edu', edition: 'both', defaultOn: EDU_DEFAULT };
