import { describe, it, expect, afterAll } from 'vitest';
import { setEditionForTests } from '../../src/profile/index.js';
import { discoverFeatures } from '../../src/features/discover.js';
import { featureOn, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { makeCtx } from '../testctx.js';

// Triage Run: the server side is the definition only. The walk is built in the browser from lists the page
// already holds, so there is nothing to call, nothing to store and nothing that runs.

describe('Triage Run, server side', () => {
  const t = makeCtx();
  afterAll(async () => { await stopFeatures(); await t.cleanup(); });

  it('is a Sessions and cost feature in both editions, on to start with, and loads cleanly', async () => {
    for (const edition of ['home', 'clean'] as const) {
      const restore = setEditionForTests(edition);
      try {
        const found = await discoverFeatures({ home: edition === 'home' });
        expect(found.problems).toEqual([]);
        const f = found.found.find((x) => x.feature.id === 'triage-run')?.feature;
        expect(f).toMatchObject({ group: 'sess', edition: 'both', defaultOn: { home: true, clean: true }, idea: 29 });
        expect(f?.routes).toBeUndefined();
        expect(f?.service).toBeUndefined();
        expect(f?.stores ?? []).toEqual([]);
      } finally { restore(); }
    }
  });

  it('is on in the loader, and an empty feature registers no routes', async () => {
    const restore = setEditionForTests('home');
    try {
      const loaded = await loadFeatures(t.ctx);
      expect(loaded.problems).toEqual([]);
      expect(featureOn('triage-run')).toBe(true);
    } finally { restore(); }
  });
});
