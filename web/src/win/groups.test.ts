import { describe, it, expect, vi, afterEach } from 'vitest';
import { GROUPS, groupKinds, offeredGroups, groupFront, groupByKey, type GroupDef } from './groups';
import { VIEWS } from './workbook';

// Ready-made window groups.
// Run:  cd web && NODE_ENV=test npx vitest run src/win/groups.test.ts
afterEach(() => { vi.resetModules(); vi.doUnmock('./editionViews'); vi.doUnmock('./kindFeature'); });

describe('GROUPS', () => {
  it('are listed A to Z by label', () => {
    const labels = GROUPS.map((g) => g.label);
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)));
  });
  it('have unique keys and findable by key', () => {
    expect(new Set(GROUPS.map((g) => g.key)).size).toBe(GROUPS.length);
    expect(groupByKey('inbox')?.label).toBe('Inbox');
    expect(groupByKey('nope')).toBeUndefined();
  });
});

describe('groupKinds', () => {
  it('keeps tab order and skips kinds this build lacks', () => {
    const g: GroupDef = { key: 'x', label: 'X', kinds: ['askclaude', 'no-such-kind', 'errors'] };
    expect(groupKinds(g)).toEqual(['askclaude', 'errors']);
  });
  it('the Plan, Code and Design groups hold every window they name now that this build has Plan, Code and Flowchart', () => {
    expect(groupKinds(groupByKey('design')!)).toEqual(['design', 'flowchart', 'artifacts']);
    expect(groupKinds(groupByKey('plan')!)).toEqual(['plan', 'todo', 'upnext', 'ideas']);
    expect(groupKinds(groupByKey('code')!)).toEqual(['files', 'code', 'changes']);
    expect(offeredGroups().map((g) => g.key)).toContain('design');
  });
  it('every kind it returns is a real window kind', () => {
    for (const g of GROUPS) for (const k of groupKinds(g)) expect(Object.hasOwn(VIEWS, k)).toBe(true);
  });
  it('skips kinds the clean edition leaves out', async () => {
    vi.resetModules();
    vi.doMock('./editionViews', () => ({ viewInEdition: (k: string) => k !== 'logcat' }));
    vi.doMock('./kindFeature', () => ({ kindAvailable: () => true })); // every switch on
    const m = await import('./groups');
    expect(m.groupKinds(m.groupByKey('android')!)).not.toContain('logcat');
    expect(m.groupKinds(m.groupByKey('android')!)).toContain('phone');
  });
});

describe('offeredGroups', () => {
  it('needs two or more kinds here', () => {
    const offered = offeredGroups();
    expect(offered.length).toBeGreaterThan(0);
    for (const g of offered) expect(groupKinds(g).length).toBeGreaterThanOrEqual(2);
  });
  it('drops a group left with one kind (edition without most of its windows)', async () => {
    vi.resetModules();
    vi.doMock('./editionViews', () => ({ viewInEdition: (k: string) => !['phone', 'logcat', 'mobileflows'].includes(k) }));
    vi.doMock('./kindFeature', () => ({ kindAvailable: () => true })); // every switch on
    const m = await import('./groups');
    expect(m.groupKinds(m.groupByKey('android')!)).toEqual(['builds']);
    expect(m.offeredGroups().map((g) => g.key)).not.toContain('android');
  });
});

describe('the Android group and its switch', () => {
  it('is offered only while Android tools is switched on (its windows follow the switch, in both editions)', async () => {
    vi.resetModules();
    vi.doMock('./kindFeature', () => ({ kindAvailable: () => false })); // Android tools off
    let m = await import('./groups');
    expect(m.groupKinds(m.groupByKey('android')!)).toEqual([]);
    expect(m.offeredGroups().map((g) => g.key)).not.toContain('android');
    vi.resetModules();
    vi.doMock('./kindFeature', () => ({ kindAvailable: () => true })); // on
    m = await import('./groups');
    expect(m.groupKinds(m.groupByKey('android')!)).toEqual(['phone', 'logcat', 'builds', 'mobileflows']);
    expect(m.offeredGroups().map((g) => g.key)).toContain('android');
  });
});

describe('groupFront', () => {
  it('is the group front when this build has it, else the first usable kind', () => {
    expect(groupFront({ key: 'x', label: 'X', kinds: ['errors', 'askclaude'], front: 'askclaude' })).toBe('askclaude');
    expect(groupFront({ key: 'x', label: 'X', kinds: ['errors', 'askclaude'], front: 'no-such-kind' })).toBe('errors');
    expect(groupFront({ key: 'x', label: 'X', kinds: ['no-such-kind', 'errors'] })).toBe('errors');
    expect(groupFront({ key: 'x', label: 'X', kinds: ['no-such-kind'] })).toBeUndefined();
  });
});

describe('the default layout and the features\' switches', () => {
  it('groupKinds with ignoreSwitches keeps a kind whose feature may not be loaded yet', async () => {
    vi.resetModules();
    vi.doMock('./kindFeature', () => ({ kindAvailable: (k: string) => k !== 'logcat' }));
    const g = await import('./groups');
    const group = { key: 'x', label: 'X', kinds: ['phone', 'logcat'] } as const;
    expect(g.groupKinds(group as never)).toEqual(['phone']);
    expect(g.groupKinds(group as never, true)).toEqual(['phone', 'logcat']);
    expect(g.groupFront({ ...group, front: 'logcat' } as never, true)).toBe('logcat');
    vi.doUnmock('./kindFeature');
  });
});
