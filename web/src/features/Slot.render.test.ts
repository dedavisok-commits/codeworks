import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, useState, type ReactNode } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { FeatureInfo, SlotProps, WebFeature } from './types';

// Slots: a screen draws the entries features add, only while the feature is on, in order, each in a boundary of its own.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/Slot.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const hoisted = vi.hoisted(() => ({ features: [] as unknown[], info: null as unknown }));
vi.mock('./all', () => ({ get WEB_FEATURES() { return hoisted.features; }, WEB_FEATURE_PROBLEMS: [] }));
vi.mock('./state', () => ({
  useFeatures: () => hoisted.info,
  useFeatureOn: (id: string) => !!(hoisted.info as FeatureInfo[] | null)?.find((f) => f.id === id)?.on,
  featureOnNow: (id: string) => !!(hoisted.info as FeatureInfo[] | null)?.find((f) => f.id === id)?.on,
  refreshFeatures: async () => undefined,
}));

vi.mock('../win/viewKinds', async (orig) => {
  const real = await orig<typeof import('../win/viewKinds')>();
  return { ...real, ALL_VIEWS: { ...real.ALL_VIEWS, zzwin: { label: 'Zz', color: '#000000', feature: 'a' }, zzother: { label: 'Zz2', color: '#000000', feature: 'b' } } };
});

const { Slot, SlotBoundary, featureViewFor, pickEntries, useSlotEntries } = await import('./Slot');

const info = (id: string, on: boolean, title = id.toUpperCase()): FeatureInfo => ({ id, title, description: '', group: 'add', edition: 'both', on, switchable: true });
const text = (t: string) => () => createElement('span', { 'data-testid': 'entry' }, t);
const feature = (id: string, slots: WebFeature['slots'], views?: WebFeature['views']): WebFeature => ({ id, slots, views });
const card = (label: string, t: string, extra: { order?: number } = {}) => ({ slot: 'home.card' as const, label, render: text(t), ...extra });

beforeEach(() => { hoisted.features = []; hoisted.info = null; });
afterEach(() => cleanup());

describe('pickEntries', () => {
  const features = [
    feature('b-feat', [card('B', 'b')]),
    feature('a-feat', [card('A2', 'a2', { order: 5 }), card('A1', 'a1'), { slot: 'topbar.item', label: 'Bar', render: text('bar') }]),
    feature('c-feat', [card('C', 'c', { order: 5 })]),
  ];
  const all = [info('a-feat', true), info('b-feat', true), info('c-feat', true)];

  it('keeps only the entries of the slot asked for, lower order first, ties A to Z by feature id, a feature\'s own entries as listed', () => {
    expect(pickEntries(features, all, 'home.card').map((e) => `${e.feature}:${e.label}`)).toEqual(['a-feat:A2', 'c-feat:C', 'a-feat:A1', 'b-feat:B']);
    expect(pickEntries(features, all, 'topbar.item').map((e) => e.label)).toEqual(['Bar']);
    expect(pickEntries(features, all, 'tools.section')).toEqual([]);
  });

  it('leaves out a feature that is off, one the server does not know, and everything until the server has said', () => {
    expect(pickEntries(features, [info('a-feat', true), info('b-feat', false)], 'home.card').map((e) => e.feature)).toEqual(['a-feat', 'a-feat']);
    expect(pickEntries(features, null, 'home.card')).toEqual([]);
    expect(pickEntries(features, [], 'home.card')).toEqual([]);
  });

  it('keys each entry by its feature and its place among that feature\'s own entries, whatever the other features do', () => {
    const keys = (info: FeatureInfo[]) => pickEntries(features, info, 'home.card').map((e) => e.key);
    expect(keys(all)).toEqual(['a-feat:0', 'c-feat:0', 'a-feat:1', 'b-feat:0']);
    expect(keys([info('b-feat', true)])).toEqual(['b-feat:0']);
  });

  it('gives each entry its feature id and the feature\'s title', () => {
    const [e] = pickEntries(features, [info('b-feat', true, 'The B thing')], 'home.card');
    expect(e.feature).toBe('b-feat');
    expect(e.title).toBe('The B thing');
  });
});

describe.skipIf(!reactDevBuild)('<Slot>', () => {
  it('draws nothing while no feature adds to the slot, and while the features are not loaded', () => {
    hoisted.features = [feature('a', [card('A', 'a')])];
    const { container } = render(createElement(Slot, { name: 'home.card', props: {} }));
    expect(container.textContent).toBe('');
    hoisted.info = [info('a', true)];
    const other = render(createElement(Slot, { name: 'tools.section', props: { session: {} as SlotProps['tools.section']['session'] } }));
    expect(other.container.textContent).toBe('');
  });

  it('draws the entries of the features that are on, in order, each in a group named for the entry and its feature', () => {
    hoisted.features = [feature('b', [card('Beta card', 'B')]), feature('a', [card('Alpha card', 'A')]), feature('off', [card('Hidden', 'X')])];
    hoisted.info = [info('a', true, 'Alpha'), info('b', true, 'Beta'), info('off', false)];
    render(createElement(Slot, { name: 'home.card', props: {} }));
    expect(screen.getAllByTestId('entry').map((e) => e.textContent)).toEqual(['A', 'B']);
    expect(screen.getByRole('group', { name: 'Alpha card, from Alpha' }).getAttribute('data-feature')).toBe('a');
    expect(screen.getByRole('group', { name: 'Beta card, from Beta' })).toBeTruthy();
    expect(screen.queryByText('X')).toBeNull();
  });

  it('hands each entry the slot\'s props', () => {
    let got: unknown = null;
    hoisted.features = [feature('a', [{ slot: 'home.projectRow', label: 'Row', render: (p: SlotProps['home.projectRow']) => { got = p.project.name; return null; } }])];
    hoisted.info = [info('a', true)];
    render(createElement(Slot, { name: 'home.projectRow', props: { project: { name: 'webapp', path: '/p' } as SlotProps['home.projectRow']['project'] } }));
    expect(got).toBe('webapp');
  });

  it('an entry that throws shows one line naming the feature and nothing else around it breaks', () => {
    const boom = () => { throw new Error('boom'); };
    hoisted.features = [feature('a', [{ slot: 'home.card', label: 'Bad', render: boom, order: 1 }]), feature('b', [card('Good', 'fine', { order: 2 })])];
    hoisted.info = [info('a', true, 'Alpha thing'), info('b', true)];
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(createElement('div', null, createElement(Slot, { name: 'home.card', props: {} }), createElement('p', null, 'around it')));
    expect(screen.getByTestId('slot-failed').textContent).toBe("Alpha thing couldn't draw this");
    expect(screen.getByText('fine')).toBeTruthy();
    expect(screen.getByText('around it')).toBeTruthy();
    err.mockRestore();
  });

  it('follows the switch: an entry appears when its feature turns on and goes when it turns off', () => {
    hoisted.features = [feature('a', [card('A', 'A')])];
    hoisted.info = [info('a', false)];
    const view = render(createElement(Slot, { name: 'home.card', props: {} }));
    expect(screen.queryByTestId('entry')).toBeNull();
    hoisted.info = [info('a', true)];
    view.rerender(createElement(Slot, { name: 'home.card', props: {} }));
    expect(screen.getByTestId('entry')).toBeTruthy();
    hoisted.info = [info('a', false)];
    view.rerender(createElement(Slot, { name: 'home.card', props: {} }));
    expect(screen.queryByTestId('entry')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('useSlotEntries and SlotBoundary (a tab host)', () => {
  function Host() {
    const tabs = useSlotEntries('plan.tab');
    const [i, setI] = useState(0);
    const e = tabs[i];
    return createElement('div', null,
      ...tabs.map((t, k) => createElement('button', { key: t.label, onClick: () => setI(k) }, t.label)),
      e ? createElement(SlotBoundary, { title: e.title, resetKey: i } as { title: string; resetKey: number; children?: ReactNode }, createElement(e.render, { session: {} as never, project: '/p' })) : null);
  }

  it('lists the tabs that are on, and a throwing tab fails alone; picking another tab tries again', () => {
    const boom = () => { throw new Error('boom'); };
    hoisted.features = [
      feature('a', [{ slot: 'plan.tab', label: 'Broken', render: boom }]),
      feature('b', [{ slot: 'plan.tab', label: 'Fine', render: text('works') }]),
      feature('c', [{ slot: 'plan.tab', label: 'Not shown', render: text('no') }]),
    ];
    hoisted.info = [info('a', true, 'Alpha'), info('b', true), info('c', false)];
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(createElement(Host));
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Broken', 'Fine']);
    expect(screen.getByTestId('slot-failed').textContent).toBe("Alpha couldn't draw this");
    fireEvent.click(screen.getByText('Fine'));
    expect(screen.getByTestId('entry').textContent).toBe('works');
    err.mockRestore();
  });
});

describe('featureViewFor', () => {
  it('finds the window a feature adds by its kind, else null', () => {
    const View = () => null;
    hoisted.features = [feature('a', undefined, { zzwin: View }), feature('b', [], { zzwin: () => null })];
    expect(featureViewFor('zzwin')).toBe(View);
    // Only the feature the window list names for the kind can supply it; a kind no feature names has no window.
    expect(featureViewFor('zzother')).toBeNull();
    expect(featureViewFor('conversation')).toBeNull();
    expect(featureViewFor('constructor')).toBeNull();
  });
});
