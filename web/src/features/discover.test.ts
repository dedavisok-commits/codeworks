import { describe, it, expect } from 'vitest';
import { featuresFrom } from './discover';
import { WEB_FEATURE_PROBLEMS, WEB_FEATURES } from './all';

// The design notes: web features are found by Vite's import.meta.glob (eager), here under vitest; the
// contract's Proof section has the home and clean builds.
const both = import.meta.glob('../test/featureSample/features/*/index.{ts,tsx}', { eager: true });
const home = import.meta.glob('../test/featureSample/homeFeatures/*/index.{ts,tsx}', { eager: true });

describe('web feature discovery', () => {
  it('import.meta.glob finds each feature folder, with its exports', () => {
    expect(Object.keys(both)).toEqual(['../test/featureSample/features/sample-web/index.tsx']);
    const r = featuresFrom({ ...both, ...home });
    expect(r.problems).toEqual([]);
    expect(r.features.map((f) => f.id)).toEqual(['home-web', 'sample-web']);
    const s = r.features.find((f) => f.id === 'sample-web')!;
    expect(s.slots?.[0]).toMatchObject({ slot: 'topbar.item', label: 'Sample hello' });
    expect(Object.keys(s.views ?? {})).toEqual(['samplewin']);
  });

  it("the clean build's stand-in (a default export only) is skipped quietly there, and reported anywhere else", () => {
    const standIn = { default: function HomeOnly() { return null; } };
    expect(featuresFrom({ '../homeFeatures/x/index.tsx': standIn }, true)).toEqual({ features: [], problems: [] });
    expect(featuresFrom({ './x/index.tsx': standIn }).problems).toEqual(["./x/index.tsx: it doesn't export `feature`"]);
  });

  it("an id that isn't its folder's name is reported; two folders with one id are both left out", () => {
    const r = featuresFrom({ './a1/index.ts': { feature: { id: 'b1' } }, './c1/index.ts': { feature: { id: 'c1' } }, '../homeFeatures/c1/index.ts': { feature: { id: 'c1' } }, './d1/index.ts': { feature: { id: 'd1' } } });
    expect(r.features.map((f) => f.id)).toEqual(['d1']);
    expect(r.problems).toEqual([
      "./a1/index.ts: its id is \"b1\", but it must be its folder's name",
      '../homeFeatures/c1/index.ts and ./c1/index.ts: two features have the id c1, so neither is loaded',
    ]);
  });

  it('a stand-in outside homeFeatures/ is still reported, even in the clean build', () => {
    expect(featuresFrom({ './x/index.tsx': { default: () => null } }, true).problems).toHaveLength(1);
  });

  it("the real tree's features all load (none yet is fine)", () => {
    expect(Array.isArray(WEB_FEATURES)).toBe(true);
    expect(WEB_FEATURE_PROBLEMS).toEqual([]);
  });
});
