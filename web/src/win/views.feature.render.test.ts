import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { FeatureInfo, WindowProps } from '../features/types';
import type { SessionView } from '../lib/types';

// A window a feature adds (viewKinds.ts, `feature`): its own component while the feature is on, a note while it is off,
// and the menus that list kinds leave it out while it is off.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/views.feature.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const hoisted = vi.hoisted(() => ({ info: null as unknown, views: {} as Record<string, unknown> }));
vi.mock('../features/all', () => ({ get WEB_FEATURES() { return [{ id: 'zz-demo', views: hoisted.views }]; }, WEB_FEATURE_PROBLEMS: [] }));
vi.mock('../features/state', () => ({
  useFeatures: () => hoisted.info,
  useFeatureOn: (id: string) => !!(hoisted.info as FeatureInfo[] | null)?.find((f) => f.id === id)?.on,
  featureOnNow: (id: string) => !!(hoisted.info as FeatureInfo[] | null)?.find((f) => f.id === id)?.on,
  refreshFeatures: async () => undefined,
}));
vi.mock('./viewKinds', async (orig) => {
  const real = await orig<typeof import('./viewKinds')>();
  return { ...real, ALL_VIEWS: { ...real.ALL_VIEWS, zzdemo: { label: 'Zz demo', color: '#123456', feature: 'zz-demo' } } };
});
vi.mock('./parts/BoxTag', () => ({ useBoxLabel: () => null, default: () => null }));

const { ViewBody } = await import('./views');
const { useOfferedKinds } = await import('./kindFeature');
const { kindAvailable } = await import('./kindFeature');

const info = (on: boolean): FeatureInfo => ({ id: 'zz-demo', title: 'Zz demo', description: '', group: 'add', edition: 'both', on, switchable: true });
const session = { id: 's1', cwd: '/srv/www/test', project: 'test', status: 'idle', subagents: [] } as unknown as SessionView;
const show = (kind: string) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ViewBody, { kind: kind as never, session, scale: 1, winId: 'w1' })));

beforeEach(() => { hoisted.info = null; hoisted.views = { zzdemo: (p: WindowProps) => createElement('div', { 'data-testid': 'zz-window' }, `${p.session.id}:${p.winId}:${p.scale}`) }; });
afterEach(() => cleanup());

describe.skipIf(!reactDevBuild)('a window a feature adds', () => {
  it('draws the feature\'s component with the window\'s props while the feature is on', async () => {
    hoisted.info = [info(true)];
    show('zzdemo');
    expect((await screen.findByTestId('zz-window')).textContent).toBe('s1:w1:1');
  });

  it('shows a plain note, and keeps the layout, while the feature is off or not loaded yet', async () => {
    hoisted.info = [info(false)];
    show('zzdemo');
    expect((await screen.findByTestId('feature-off')).textContent).toContain('Settings › Features');
    expect(screen.queryByTestId('zz-window')).toBeNull();
  });

  it('a feature the server refused, or an always-on one that is not on, says it wasn\'t loaded (and why), never "turn it on"', async () => {
    hoisted.info = [{ ...info(false), switchable: false, problem: 'homeFeatures/zz-demo: it failed to load: boom' }];
    show('zzdemo');
    const note = (await screen.findByTestId('feature-not-loaded')).textContent ?? '';
    expect(note).toContain('Why: homeFeatures/zz-demo: it failed to load: boom');
    expect(note).not.toContain('Settings › Features');
    cleanup();
    hoisted.info = [{ ...info(false), group: 'none', switchable: false }];
    show('zzdemo');
    expect((await screen.findByTestId('feature-not-loaded')).textContent).not.toContain('Why:');
    cleanup();
    hoisted.info = [];
    show('zzdemo');
    expect(await screen.findByTestId('feature-not-loaded')).toBeTruthy();
    expect(screen.queryByTestId('feature-off')).toBeNull();
  });

  // clean-optional-features review: the Mobile flows window (a feature that needs Android tools, group none) said it
  // "couldn't be loaded" while Android tools was off, and the Phone window's note named a "Phone" switch that doesn't exist.
  it('a feature that needs another names that one\'s switch while it is off, and the note names the switch, not the window', async () => {
    const part: FeatureInfo = { ...info(false), title: 'Zz part', group: 'none', switchable: false, needs: 'zz-main' };
    const main = (on: boolean): FeatureInfo => ({ ...info(on), id: 'zz-main', title: 'Zz main switch' });
    hoisted.info = [part, main(false)];
    show('zzdemo');
    const note = (await screen.findByTestId('feature-off')).textContent ?? '';
    expect(note).toContain('Zz main switch is off. Turn it on in Settings › Features');
    expect(screen.queryByTestId('feature-not-loaded')).toBeNull();
    cleanup();
    hoisted.info = [{ ...info(false), title: 'Android tools' }];
    show('zzdemo');
    expect((await screen.findByTestId('feature-off')).textContent).toContain('Android tools is off.');
  });

  it('while the server has not said which features are on, it waits like any window and does not call the feature off', async () => {
    hoisted.info = null;
    show('zzdemo');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('feature-off')).toBeNull();
    expect(screen.queryByTestId('zz-window')).toBeNull();
  });

  it('a feature\'s window that throws shows one line and leaves the rest alone', async () => {
    hoisted.info = [info(true)];
    hoisted.views = { zzdemo: () => { throw new Error('boom'); } };
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    show('zzdemo');
    expect((await screen.findByTestId('slot-failed')).textContent).toBe("Zz demo couldn't draw this");
    err.mockRestore();
  });

  it('a feature that is on but ships no component for the kind shows the "needs a newer CodeWorks" note', async () => {
    hoisted.info = [info(true)];
    hoisted.views = {};
    show('zzdemo');
    expect(await screen.findByTestId('newer-window')).toBeTruthy();
  });

  it('the menus that list kinds leave the window out while the feature is off', () => {
    const kinds = ['conversation', 'zzdemo'] as never[];
    hoisted.info = [info(false)];
    expect(kindAvailable('zzdemo')).toBe(false);
    expect(kindAvailable('conversation')).toBe(true);
    let got: string[] = [];
    const Probe = () => { got = useOfferedKinds(kinds); return null; };
    render(createElement(Probe));
    expect(got).toEqual(['conversation']);
    cleanup();
    hoisted.info = [info(true)];
    render(createElement(Probe));
    expect(got).toEqual(['conversation', 'zzdemo']);
    expect(kindAvailable('zzdemo')).toBe(true);
  });
});
