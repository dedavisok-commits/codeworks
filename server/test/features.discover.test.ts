import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { definitionProblems, discoverFeatures, FEATURES_ROOT, OWN_EXT } from '../src/features/discover.js';
import { loaderTimeouts } from '../src/features/timeout.js';

// The design notes: features are found by reading their folders at start, from source here (vitest),
// from a tsc build and in the clean package (the contract's Proof section has those runs).
const TREE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'featureTree');

describe('server feature discovery', () => {
  it('runs from source here: server/src, .ts', () => {
    expect(OWN_EXT).toBe('ts');
    expect(path.basename(FEATURES_ROOT)).toBe('src');
  });

  it('finds features/ and, at home, homeFeatures/, one list A to Z; reports the folders it cannot use', async () => {
    const d = await discoverFeatures({ home: true, root: TREE });
    expect(d.found.map((f) => `${f.dir}/${f.folder}`)).toEqual(['homeFeatures/home-one', 'features/sample-one']);
    const sample = d.found[1].feature;
    expect(sample.settings?.defaults).toEqual({ greeting: 'hi' });
    expect(typeof sample.routes).toBe('function');
    const all = d.problems.join('\n');
    expect(all).toMatch(/features\/Bad_Name: a feature folder's name/);
    expect(all).toMatch(/features\/hooks: hooks is a name CodeWorks keeps for itself/);
    expect(all).toMatch(/features\/no-export: its index doesn't export `feature`/);
    expect(all).toMatch(/features\/safety-wrong: a Safety feature starts off at home and on in clean/);
    expect(all).toMatch(/features\/twin-one and homeFeatures\/twin-one: two features have the id twin-one, so neither is loaded/);
    expect(d.problems).toHaveLength(5);
  });

  it('the clean edition never reads homeFeatures/', async () => {
    const d = await discoverFeatures({ home: false, root: TREE });
    // twin-one's home half isn't read in the clean edition, so its features/ half is loaded there.
    expect(d.found.map((f) => f.folder)).toEqual(['sample-one', 'twin-one']);
  });

  it('a missing folder is no features, not an error', async () => {
    expect(await discoverFeatures({ home: true, root: path.join(TREE, 'nothing-here') })).toEqual({ found: [], problems: [] });
  });

  it("the real tree's features all load (none yet is fine)", async () => {
    // Every feature's module is imported under the loader's 5 s limit (loaderTimeouts.step). Importing a feature's code
    // (transpiled on first use here) can take well over that on a busy box (load 20 to 50), and a slow import then reads as
    // "took longer than 5 s". What the test proves is that every feature loads, not how fast: a generous 60 s limit here
    // still catches a module that hangs. The limit is put back after.
    const saved = loaderTimeouts.step;
    loaderTimeouts.step = 60_000;
    try {
      const d = await discoverFeatures({ home: true });
      expect(d.problems).toEqual([]);
    } finally { loaderTimeouts.step = saved; }
  }, 120_000);

  it('the definition rules', () => {
    const base = { id: 'x1', title: 'X', description: 'Y', edition: 'both' as const };
    expect(definitionProblems({ ...base, group: 'none' }, 'x1', 'features')).toEqual([]);
    expect(definitionProblems({ ...base, group: 'none', defaultOn: { home: true, clean: true } }, 'x1', 'features')[0]).toMatch(/must not have defaultOn/);
    expect(definitionProblems({ ...base, group: 'eng' }, 'x1', 'features')[0]).toMatch(/needs defaultOn/);
    expect(definitionProblems({ ...base, group: 'safety', defaultOn: { home: false, clean: true } }, 'x1', 'features')).toEqual([]);
    expect(definitionProblems({ ...base, group: 'edu', defaultOn: { home: true, clean: true } }, 'x1', 'features')[0]).toMatch(/Education/);
    expect(definitionProblems({ ...base, group: 'edu', defaultOn: { home: false, clean: true } }, 'x1', 'features')).toEqual([]);
    expect(definitionProblems({ ...base, group: 'eng', defaultOn: { home: true, clean: true } }, 'x2', 'features')[0]).toMatch(/folder's name/);
    expect(definitionProblems({ ...base, group: 'none' }, 'x1', 'homeFeatures')[0]).toMatch(/edition must be 'home'/);
    expect(definitionProblems({ ...base, edition: 'home', group: 'eng', defaultOn: { home: true, clean: false } }, 'x1', 'homeFeatures')[0]).toMatch(/home-only feature has no switch/);
    // needs: another feature's id (a feature that is part of another: Mobile test flows needs Android tools)
    expect(definitionProblems({ ...base, group: 'none', needs: 'x2' }, 'x1', 'features')).toEqual([]);
    expect(definitionProblems({ ...base, group: 'none', needs: 'x1' }, 'x1', 'features')[0]).toMatch(/needs must be another feature's id/);
    expect(definitionProblems({ ...base, group: 'none', needs: 'Not An Id' }, 'x1', 'features')[0]).toMatch(/needs must be another feature's id/);
  });
});
