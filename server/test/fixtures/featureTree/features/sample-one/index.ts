import type { ServerFeature } from '../../../../../src/features/types.js';

// A test fixture (test/features.discover.test.ts): the smallest feature with a switch and a route.
export const feature: ServerFeature<{ greeting: string }> = {
  id: 'sample-one',
  title: 'Sample one',
  description: 'A test fixture.',
  group: 'eng',
  edition: 'both',
  defaultOn: { home: false, clean: true },
  settings: { defaults: { greeting: 'hi' }, parse: (v) => ({ greeting: String((v as { greeting?: unknown })?.greeting ?? 'hi') }) },
  async routes(app, _ctx, f) {
    app.get('/api/sample-one/hello', async () => ({ text: f.settings().greeting }));
  },
};
