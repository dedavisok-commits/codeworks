import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: a service that returns a promise of its stop function.
export const counters = (globalThis as unknown as { __swAsync?: { started: number; stopped: number } }).__swAsync ??= { started: 0, stopped: 0 };

export const feature: ServerFeature = {
  id: 'sw-svcasync', title: 'Async service', description: 'A test fixture.', group: 'eng', edition: 'both', defaultOn: { home: false, clean: true },
  service() {
    return new Promise<() => void>((resolve) => setTimeout(() => { counters.started++; resolve(() => { counters.stopped++; }); }, 10)) as unknown as () => void;
  },
};
