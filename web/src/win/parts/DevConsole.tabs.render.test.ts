import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { FeatureInfo, SlotProps } from '../../features/types';
import type { SessionView } from '../../lib/types';

// Dev Console › devconsole.tab: no tab bar until a feature adds a tab; the console stays mounted (hidden) while a feature's
// tab shows, so a tab appearing or going never restarts it.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/DevConsole.tabs.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => (p.startsWith('/api/console/jobs?project=') ? { jobs: [] } : {})) };
});
const hoisted = vi.hoisted(() => ({ info: [] as unknown[] }));
const Tab = (p: SlotProps['devconsole.tab']) => createElement('div', { 'data-testid': 'zz-tab' }, p.project);
vi.mock('../../features/all', () => ({ WEB_FEATURES: [{ id: 'zz-demo', slots: [{ slot: 'devconsole.tab', label: 'Demo tab', render: Tab }] }], WEB_FEATURE_PROBLEMS: [] }));
vi.mock('../../features/state', () => ({
  useFeatures: () => hoisted.info, useFeatureOn: () => true, featureOnNow: () => true, refreshFeatures: async () => undefined,
}));

const { default: DevConsole } = await import('./DevConsole');

const info = (on: boolean): FeatureInfo[] => [{ id: 'zz-demo', title: 'Zz', description: '', group: 'add', edition: 'both', on, switchable: true }];
const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0 } as unknown as SessionView;
const tree = () => createElement(FluentProvider, { theme: webLightTheme }, createElement(DevConsole, { session, project: '/srv/www/test' }));

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Dev Console tabs', () => {
  it('shows no tab bar while no feature adds a tab', async () => {
    hoisted.info = info(false);
    render(tree());
    expect(await screen.findByTestId('devconsole-window')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('with a tab, Console is the first and the console is kept (the same element) while the feature tab shows', async () => {
    hoisted.info = info(false);
    const view = render(tree());
    const console1 = await screen.findByTestId('devconsole-window');
    hoisted.info = info(true);
    view.rerender(tree());
    expect(screen.getAllByRole('tab').map((t) => (t.textContent ?? '').slice(0, 7))).toEqual(['Console', 'Demo ta']);
    expect(screen.getByTestId('devconsole-window')).toBe(console1);
    fireEvent.click(screen.getByRole('tab', { name: 'Demo tab' }));
    expect(screen.getByTestId('zz-tab').textContent).toBe('/srv/www/test');
    expect(screen.getByTestId('devconsole-window')).toBe(console1);
    expect(console1.parentElement!.style.display).toBe('none');
  });
});
