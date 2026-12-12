import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture: its module never finishes loading (a top-level await that never ends); discovery gives up on it.
((globalThis as unknown as { __swHung?: string[] }).__swHung ??= []).push('sw-importhang'); // tells the test it hangs now (loader.edge.test.ts moves its fake clock then)
await new Promise(() => undefined);

export const feature: ServerFeature = { id: 'sw-importhang', title: 'Import hangs', description: 'A test fixture.', group: 'none', edition: 'both' };
