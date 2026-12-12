import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement as h } from 'react';
import { render, cleanup, screen } from '@testing-library/react';
import type { FeatureInfo, SlotName, WebFeature } from '../../features/types';
import { SLOT_PROPS } from './fixtures';
import { scan } from './scan';

/**
 * Slot hosts are held to the accessibility rules: a feature's entry sits in a group named
 * for it, and the check finds a button a feature draws with no name. Tried with probe features, so it holds whatever the real
 * features are. cd web && NODE_ENV=test npx vitest run src/test/a11y/slotHosts.a11y.test.ts
 */
const hoisted = vi.hoisted(() => ({ features: [] as unknown[], info: [] as unknown[] }));
vi.mock('../../features/all', () => ({ get WEB_FEATURES() { return hoisted.features; }, WEB_FEATURE_PROBLEMS: [] }));
vi.mock('../../features/state', () => ({
  useFeatures: () => hoisted.info,
  useFeatureOn: () => true,
  featureOnNow: () => true,
  refreshFeatures: async () => undefined,
}));

const { Slot } = await import('../../features/Slot');
const SLOTS = Object.keys(SLOT_PROPS) as SlotName[];
const info = (id: string): FeatureInfo => ({ id, title: id.toUpperCase(), description: '', group: 'add', edition: 'both', on: true, switchable: true });
const probe = (id: string, named: boolean): WebFeature => ({ id, slots: SLOTS.map((slot) => ({ slot, label: `Probe ${slot}`, render: () => h('button', named ? { type: 'button', 'aria-label': 'Do it' } : { type: 'button' }, h('svg', { 'aria-hidden': 'true' })) })) as WebFeature['slots'] });

afterEach(() => cleanup());

describe('slot hosts', () => {
  it('every slot draws a feature\'s entry in a group named for it, and a named button inside it passes', async () => {
    hoisted.features = [probe('good', true)];
    hoisted.info = [info('good')];
    for (const slot of SLOTS) {
      const { container, unmount } = render(h(Slot as never, { name: slot, props: SLOT_PROPS[slot] }));
      expect(screen.getByRole('group', { name: `Probe ${slot}, from GOOD` }), slot).toBeTruthy();
      expect(await scan(container), slot).toEqual([]);
      unmount();
    }
  });

  it('finds the button a feature draws with no name, in every slot', async () => {
    hoisted.features = [probe('bad', false)];
    hoisted.info = [info('bad')];
    for (const slot of SLOTS) {
      const { container, unmount } = render(h(Slot as never, { name: slot, props: SLOT_PROPS[slot] }));
      const found = await scan(container);
      expect(found.some((p) => p.startsWith('button-name | button')), slot).toBe(true);
      unmount();
    }
  });
});
