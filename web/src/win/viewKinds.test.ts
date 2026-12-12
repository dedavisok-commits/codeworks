import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_VIEWS, HOME_VIEWS, VIEWS } from './viewKinds';
import { CORE_BODIES, HOME_BODIES } from './views/index';
import { HOME_ONLY_VIEWS } from './editionViews';
import { viewKinds } from '../help/helpCheck';

// The window list (viewKinds.ts): one line per kind, and every kind has a body in views/.
// cd web && NODE_ENV=test npx vitest run src/win/viewKinds.test.ts
const here = import.meta.dirname;

describe('the window list', () => {
  it('every kind has a name and a #rrggbb header colour, and a kind of a feature names it', () => {
    for (const [k, v] of Object.entries(ALL_VIEWS)) {
      expect(v.label.length, k).toBeGreaterThan(1);
      expect(v.color, k).toMatch(/^#[0-9a-f]{6}$/i);
      if (v.feature !== undefined) expect(v.feature, k).toMatch(/^[a-z][a-z0-9-]{1,39}$/);
    }
  });

  it('is the core kinds first, then the home-only ones (the home edition has all of them)', () => {
    expect(Object.keys(ALL_VIEWS)).toEqual([...Object.keys(VIEWS), ...Object.keys(HOME_VIEWS)]);
    expect(Object.keys(HOME_VIEWS).sort()).toEqual(['classpolicy', 'clients', 'teacherboard', 'watchlinks']);
  });

  it('the home-only kinds are the ones editionViews.ts leaves out of the clean edition', () => {
    expect([...HOME_ONLY_VIEWS].sort()).toEqual(Object.keys(HOME_VIEWS).sort());
  });

  it('the help check reads exactly these kinds from the file\'s text', () => {
    const src = fs.readFileSync(path.join(here, 'viewKinds.ts'), 'utf8');
    expect(viewKinds(src)).toEqual(Object.keys(ALL_VIEWS));
  });

  it('every kind without a feature has a body of the program\'s own', () => {
    const bodies = new Set([...Object.keys(CORE_BODIES), ...Object.keys(HOME_BODIES)]);
    for (const [k, v] of Object.entries(ALL_VIEWS)) if (!v.feature) expect(bodies.has(k), `${k} has no body in views/index.ts`).toBe(true);
    for (const k of bodies) expect(Object.hasOwn(ALL_VIEWS, k), `${k} has a body but no line in viewKinds.ts`).toBe(true);
  });

  it('each window has its own file in views/', () => {
    // A window a feature adds has its component in that feature's folder;
    // one of the program's own that a switch shows (the Android windows) has its file here like any other.
    for (const [k, v] of Object.entries(ALL_VIEWS)) if (!('feature' in v && v.feature) || Object.hasOwn(CORE_BODIES, k)) expect(fs.existsSync(path.join(here, 'views', `${k}.tsx`)), `views/${k}.tsx`).toBe(true);
  });

  it('the Android windows are in both editions, behind the Android tools switch (Mobile flows behind its own part of it)', () => {
    for (const k of ['phone', 'logcat', 'builds']) {
      expect(Object.hasOwn(VIEWS, k), k).toBe(true);
      expect(ALL_VIEWS[k as keyof typeof ALL_VIEWS].feature, k).toBe('android-tools');
      expect(Object.hasOwn(CORE_BODIES, k), k).toBe(true);
    }
    expect(ALL_VIEWS.mobileflows.feature).toBe('android-flows');
    for (const k of ['phone', 'logcat', 'builds', 'mobileflows']) expect(HOME_ONLY_VIEWS.has(k), k).toBe(false);
  });
});

describe('the clean edition', () => {
  it('has no home-only line: no label, no colour, no body for them', async () => {
    vi.resetModules();
    vi.doMock('../profile', async () => {
      const { CLEAN_PROFILE } = await import('../profile/clean');
      return { EDITION: 'clean', IS_CLEAN: true, PROFILE: CLEAN_PROFILE };
    });
    const kinds = await import('./viewKinds');
    const bodies = await import('./views/index');
    expect(Object.keys(kinds.HOME_VIEWS)).toEqual([]);
    expect(Object.keys(kinds.ALL_VIEWS)).toEqual(Object.keys(kinds.VIEWS));
    expect(Object.keys(bodies.HOME_BODIES)).toEqual([]);
    expect(JSON.stringify(kinds.ALL_VIEWS)).not.toMatch(/Client servers|Teacher board|Watch links/);
    // The Android windows ship in the clean edition too, behind their switch.
    expect(kinds.ALL_VIEWS.phone.feature).toBe('android-tools');
    vi.doUnmock('../profile');
    vi.resetModules();
  });
});
