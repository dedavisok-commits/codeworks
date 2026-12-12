import { describe, it, expect } from 'vitest';
import type { FeatureInfo, WebFeature } from '../features/types';
import { plugsInFor } from './plugsIn';

// Help's automatic "What plugs in here" list: what the features add to the slots a shared topic names.

const info = (id: string, on: boolean, title = id.toUpperCase()): FeatureInfo => ({ id, title, description: '', group: 'add', edition: 'both', on, switchable: true });
const render = () => null;
const feature = (id: string, slots: Array<{ slot: string; label: string; order?: number }>): WebFeature => ({ id, slots: slots.map((s) => ({ ...s, render })) as WebFeature['slots'] });

const features = [
  feature('b-feat', [{ slot: 'changes.banner', label: 'B banner' }]),
  feature('a-feat', [{ slot: 'changes.tab', label: 'A tab', order: 5 }, { slot: 'changes.banner', label: 'A banner' }, { slot: 'home.card', label: 'Elsewhere' }]),
  feature('c-feat', [{ slot: 'changes.tab', label: 'C tab', order: 5 }]),
];
const all = [info('a-feat', true), info('b-feat', false, 'The B feature'), info('c-feat', true)];

describe('plugsInFor', () => {
  it('lists only the entries in the topic\'s slots, slots in the order the topic names them, then order, then feature id', () => {
    expect(plugsInFor(features, all, ['changes.tab', 'changes.banner']).map((p) => `${p.slot}:${p.label}`))
      .toEqual(['changes.tab:A tab', 'changes.tab:C tab', 'changes.banner:A banner', 'changes.banner:B banner']);
    expect(plugsInFor(features, all, ['changes.banner', 'changes.tab']).map((p) => p.label)).toEqual(['A banner', 'B banner', 'A tab', 'C tab']);
    expect(plugsInFor(features, all, ['tools.section'])).toEqual([]);
    expect(plugsInFor(features, all, [])).toEqual([]);
  });

  it('says whose it is, with the title the server gives, and whether the feature is on', () => {
    const list = plugsInFor(features, all, ['changes.banner']);
    expect(list).toEqual([
      { slot: 'changes.banner', label: 'A banner', feature: 'a-feat', title: 'A-FEAT', on: true },
      { slot: 'changes.banner', label: 'B banner', feature: 'b-feat', title: 'The B feature', on: false },
    ]);
  });

  it('keeps a feature that is off in the list, and shows its id before the server has said (on: null) or when it does not know it', () => {
    expect(plugsInFor(features, null, ['changes.banner']).map((p) => [p.title, p.on])).toEqual([['a-feat', null], ['b-feat', null]]);
    expect(plugsInFor(features, [info('a-feat', true)], ['changes.banner']).map((p) => [p.title, p.on])).toEqual([['A-FEAT', true], ['b-feat', false]]);
  });

  it('a feature with no slots adds nothing', () => {
    expect(plugsInFor([{ id: 'plain' }], all, ['changes.tab'])).toEqual([]);
  });
});
