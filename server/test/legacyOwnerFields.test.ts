import { describe, it, expect } from 'vitest';
import { withLegacyHold, withLegacyTodoFields } from '../src/lib/legacyOwnerFields.js';
import { profile, setEditionForTests } from '../src/profile/index.js';
import { IN_CLEAN_SOURCE } from './edition.js';

/**
 * One release of old field names (lib/legacyOwnerFields.ts): the home edition's server sends the names a browser tab
 * opened before the owner-wording rename still reads; the clean server sends only the new ones.
 */

const view = {
  now: 1,
  steps: [{ n: 1, text: 'a', waitsOnOwner: true }, { n: 2, text: 'b', waitsOnOwner: false }],
  plan: { done: 0, total: 1, open: [{ n: 1, text: 'c', waitsOnOwner: true }] },
};

describe.skipIf(IN_CLEAN_SOURCE)('the old names, one release (home)', () => {
  it('adds the old step flag beside waitsOnOwner on every step and open plan item, and keeps everything else', () => {
    const old = profile().legacyOwnerFields!;
    expect(old).toBeTruthy();
    const out = withLegacyTodoFields(view) as unknown as typeof view & Record<string, unknown>;
    expect(out.now).toBe(1);
    expect(out.steps.map((s) => (s as Record<string, unknown>)[old.waits])).toEqual([true, false]);
    expect(out.steps.map((s) => s.waitsOnOwner)).toEqual([true, false]);
    expect((out.plan.open[0] as Record<string, unknown>)[old.waits]).toBe(true);
    expect(out.plan.open[0].waitsOnOwner).toBe(true);
    expect(out.plan.total).toBe(1);
    expect(view.steps[0]).not.toHaveProperty(old.waits); // the input is not changed
  });

  it('a view without a plan or steps comes through; a null plan stays null', () => {
    expect(withLegacyTodoFields({ plan: null, steps: [] })).toEqual({ plan: null, steps: [] });
    expect(withLegacyTodoFields(null)).toBeNull();
  });

  it("Up next's checklist hold goes out under the old code; other holds and no hold are untouched", () => {
    const old = profile().legacyOwnerFields!;
    expect(withLegacyHold({ list: [], hold: { code: 'checklist-owner', count: 2, text: 't' } }).hold).toEqual({ code: old.holdCode, count: 2, text: 't' });
    expect(withLegacyHold({ hold: { code: 'paused' } }).hold).toEqual({ code: 'paused' });
    expect(withLegacyHold({ hold: null }).hold).toBeNull();
  });
});

describe('the clean edition sends only the new names', () => {
  it('changes nothing', () => {
    const back = setEditionForTests('clean');
    try {
      expect(profile().legacyOwnerFields).toBeNull();
      expect(withLegacyTodoFields(view)).toBe(view);
      const list = { hold: { code: 'checklist-owner' } };
      expect(withLegacyHold(list)).toBe(list);
    } finally { back(); }
  });
});
