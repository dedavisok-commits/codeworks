import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: a service start that never finishes, and a stop function that never finishes. It pushes its id to globalThis.__swHung as it starts to hang.
export const feature: ServerFeature = {
  id: 'sw-svcslow', title: 'Service hangs', description: 'A test fixture.', group: 'eng', edition: 'both', defaultOn: { home: false, clean: true },
  service() { ((globalThis as unknown as { __swHung?: string[] }).__swHung ??= []).push('sw-svcslow'); return new Promise(() => undefined) as unknown as () => void; },
};
