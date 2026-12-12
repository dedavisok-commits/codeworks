import { describe, it, expect, vi } from 'vitest';

// The clean edition: the Add window list leaves out the windows only the home edition has, and a layout saved
// elsewhere that names one is kept, with a plain note in its place. IS_CLEAN is a build constant, so it is mocked here.
// cd web && NODE_ENV=test npx vitest run src/win/editionViews.clean.test.ts
vi.mock('../profile', async () => {
  const { CLEAN_PROFILE } = await import('../profile/clean');
  return { EDITION: 'clean', IS_CLEAN: true, PROFILE: CLEAN_PROFILE };
});

const { VIEW_KINDS_AZ, VIEWS, viewInfo, normalizeLayout } = await import('./workbook');
const { HOME_ONLY_VIEWS, viewInEdition } = await import('./editionViews');

describe('clean edition: window kinds', () => {
  it('the Add window list (VIEW_KINDS_AZ, which every menu of kinds uses) leaves out the home-only kinds', () => {
    for (const k of ['clients', 'teacherboard', 'watchlinks', 'classpolicy']) expect(VIEW_KINDS_AZ).not.toContain(k);
    // The Android windows are in the clean edition too, behind the Android tools switch (the menus' useOfferedKinds hides
    // them while it is off, as for every switched window).
    for (const k of ['phone', 'logcat', 'builds', 'mobileflows']) expect(VIEW_KINDS_AZ).toContain(k);
    expect(VIEW_KINDS_AZ).toContain('conversation');
    expect(VIEW_KINDS_AZ).toContain('terminal');
    expect(VIEW_KINDS_AZ).toHaveLength(Object.keys(VIEWS).filter((k) => !HOME_ONLY_VIEWS.has(k)).length);
  });

  it('the rest stays in A to Z order', () => {
    const labels = VIEW_KINDS_AZ.map((k) => VIEWS[k].label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
  });

  it('a home-only kind is not in this edition, with a grey "Not in this edition" header', () => {
    expect(viewInEdition('clients')).toBe(false);
    expect(viewInEdition('phone')).toBe(true);
    expect(viewInEdition('conversation')).toBe(true);
    expect(viewInfo('watchlinks')).toEqual({ label: 'Not in this edition', color: '#6b7280' });
    expect(viewInfo('logcat').label).toBe('Logcat');
    expect(viewInfo('conversation').label).toBe('Conversation');
  });

  it('a saved layout that names a home-only window is still a valid layout (kept as it is)', () => {
    const layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'w1', view: 'phone', size: 50, scale: 1 }, { id: 'w2', view: 'clients', size: 50, scale: 1 }] }] };
    expect(normalizeLayout(layout)).toEqual(layout);
  });

  it('tells a home-only kind ("Not in this edition") from a kind a newer CodeWorks added ("Needs a newer CodeWorks")', () => {
    for (const k of ['clients', 'teacherboard', 'watchlinks', 'classpolicy']) expect(viewInEdition(k), k).toBe(false);
    expect(viewInEdition('some-later-window')).toBe(true);
    expect(viewInfo('some-later-window').label).toBe('Needs a newer CodeWorks');
  });
});
