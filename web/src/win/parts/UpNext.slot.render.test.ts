import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { FeatureInfo, SlotProps } from '../../features/types';
import type { SessionView } from '../../lib/types';

// Up next › upnext.section: a feature's section gets the session's project folder, and is not drawn at all for a folder
// session or a session on another box (no project).
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/UpNext.slot.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async () => ({ list: [], hold: null, fiveHourReset: null })) };
});
vi.mock('../views', async () => ({ CopyButton: () => null }));
const Section = (p: SlotProps['upnext.section']) => createElement('div', { 'data-testid': 'zz-upnext' }, p.project);
vi.mock('../../features/all', () => ({ WEB_FEATURES: [{ id: 'zz-demo', slots: [{ slot: 'upnext.section', label: 'Demo', render: Section }] }], WEB_FEATURE_PROBLEMS: [] }));
const info: FeatureInfo[] = [{ id: 'zz-demo', title: 'Zz', description: '', group: 'add', edition: 'both', on: true, switchable: true }];
vi.mock('../../features/state', () => ({ useFeatures: () => info, useFeatureOn: () => true, featureOnNow: () => true, refreshFeatures: async () => undefined }));

const { default: UpNextView } = await import('./UpNext');
const { useApp } = await import('../../store/app');

const base = { id: 'S1', tmux: 'cw-test-1', project: 'test', status: 'working', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' };
const show = (over: Record<string, unknown>) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(UpNextView, { session: { ...base, cwd: '/srv/www/test', ...over } as unknown as SessionView })));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ events: [], projects: [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }] as never });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Up next › upnext.section', () => {
  it('hands the section the project folder', async () => {
    show({});
    expect((await screen.findByTestId('zz-upnext')).textContent).toBe('/srv/www/test');
  });
  it('draws nothing for a folder session (its folder is no project) and for a session on another box', async () => {
    show({ cwd: '/home/someone/wip' });
    await screen.findByTestId('up-next');
    expect(screen.queryByTestId('zz-upnext')).toBeNull();
    cleanup();
    show({ host: 'box1' });
    await screen.findByTestId('up-next');
    expect(screen.queryByTestId('zz-upnext')).toBeNull();
  });
});
