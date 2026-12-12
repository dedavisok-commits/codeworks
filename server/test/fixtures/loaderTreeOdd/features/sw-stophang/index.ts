import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: a service whose stop function never finishes (a shutdown must not wait for it). It pushes its id to globalThis.__swHung as it starts to hang.
export const feature: ServerFeature = {
  id: 'sw-stophang', title: 'Stop hangs', description: 'A test fixture.', group: 'eng', edition: 'both', defaultOn: { home: false, clean: true },
  service() { return () => { ((globalThis as unknown as { __swHung?: string[] }).__swHung ??= []).push('sw-stophang'); return new Promise<void>(() => undefined); }; },
};
