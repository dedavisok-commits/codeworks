import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: a service whose start rejects (every try).
export const counters = (globalThis as unknown as { __swReject?: { tries: number } }).__swReject ??= { tries: 0 };

export const feature: ServerFeature = {
  id: 'sw-svcreject', title: 'Service fails', description: 'A test fixture.', group: 'eng', edition: 'both', defaultOn: { home: false, clean: true },
  service() { counters.tries++; return Promise.reject(new Error('no port')) as unknown as () => void; },
};
