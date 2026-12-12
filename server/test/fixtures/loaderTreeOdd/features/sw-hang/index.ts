import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: its routes set-up never finishes, so the loader refuses it after its time limit. It pushes its id to globalThis.__swHung as it starts to hang.
export const feature: ServerFeature = {
  id: 'sw-hang', title: 'Hangs', description: 'A test fixture.', group: 'add', edition: 'both', defaultOn: { home: true, clean: true },
  async routes() { ((globalThis as unknown as { __swHung?: string[] }).__swHung ??= []).push('sw-hang'); await new Promise(() => undefined); },
};
