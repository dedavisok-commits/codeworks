import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import type { FeatureInfo, WebFeature } from '../features/types';

// "What plugs in here" under a shared topic: what each feature adds, the feature (a link to its own topic when it has one),
// "(off)" for a switched-off feature, nothing when nothing plugs in.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/help/PlugsIn.render.test.ts
const hoisted = vi.hoisted(() => ({ info: null as unknown }));
vi.mock('../features/all', () => ({ WEB_FEATURES: [], WEB_FEATURE_PROBLEMS: [] }));
vi.mock('../features/state', () => ({ useFeatures: () => hoisted.info }));

const { default: PlugsIn } = await import('./PlugsIn');

const info = (id: string, on: boolean, title = id.toUpperCase()): FeatureInfo => ({ id, title, description: '', group: 'add', edition: 'both', on, switchable: true });
const feature = (id: string, slots: Array<{ slot: string; label: string }>): WebFeature => ({ id, slots: slots.map((s) => ({ ...s, render: () => null })) as WebFeature['slots'] });
const FEATURES = [
  feature('notes', [{ slot: 'changes.tab', label: 'Notes tab' }]),
  feature('quiet', [{ slot: 'changes.banner', label: 'Quiet banner' }]),
];

beforeEach(() => { hoisted.info = [info('notes', true, 'Notes'), info('quiet', false, 'Quiet')]; });
afterEach(() => cleanup());

describe('PlugsIn', () => {
  it('lists each entry with its feature, the feature\'s own topic as a link, and "(off)" for a feature that is off', () => {
    const onGo = vi.fn();
    render(createElement(PlugsIn, { slots: ['changes.tab', 'changes.banner'], topicOf: new Map([['notes', 'notes-topic']]), onGo, features: FEATURES }));
    expect(screen.getByRole('heading', { name: 'What plugs in here' })).toBeTruthy();
    const rows = screen.getAllByTestId('help-plug');
    expect(rows.map((r) => r.textContent)).toEqual(['Notes tab, from Notes', 'Quiet banner, from Quiet (off)']);
    fireEvent.click(within(rows[0]).getByRole('link', { name: 'Notes' }));
    expect(onGo).toHaveBeenCalledWith({ topic: 'notes-topic' });
    expect(within(rows[1]).queryByRole('link')).toBeNull();
  });

  it('draws nothing when no feature adds to these slots', () => {
    const { container } = render(createElement(PlugsIn, { slots: ['tools.section'], topicOf: new Map(), onGo: vi.fn(), features: FEATURES }));
    expect(container.innerHTML).toBe('');
    cleanup();
    const again = render(createElement(PlugsIn, { slots: ['changes.tab'], topicOf: new Map(), onGo: vi.fn(), features: [] }));
    expect(again.container.innerHTML).toBe('');
  });

  it('is the section a screen reader can find by name, and lists features before the server has said without marks', () => {
    hoisted.info = null;
    render(createElement(PlugsIn, { slots: ['changes.tab'], topicOf: new Map(), onGo: vi.fn(), features: FEATURES }));
    expect(screen.getByRole('region', { name: 'What plugs in here' })).toBeTruthy();
    expect(screen.getByTestId('help-plug').textContent).toBe('Notes tab, from notes');
  });
});
