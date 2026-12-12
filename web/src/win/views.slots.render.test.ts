import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { FeatureInfo, SlotProps } from '../features/types';
import type { CwEvent, SessionView } from '../lib/types';

// Windows that host slots: Status & helpers (status.section) and Timeline & notes (timeline.row, which draws a row for the
// kinds an entry names and lists those kinds too). A feature that is off adds nothing.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/views.slots.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../lib/api', async (orig) => {
  const real = await orig<typeof import('../lib/api')>();
  return { ...real, api: vi.fn(async () => ({})) };
});
vi.mock('../panels/Files/monaco', () => ({ monaco: {} }));
vi.mock('@monaco-editor/react', () => ({ default: () => null, DiffEditor: () => null }));
vi.mock('./parts/MicButton', () => ({ default: () => null }));

const hoisted = vi.hoisted(() => ({ info: [] as unknown[] }));
const Section = (p: SlotProps['status.section']) => createElement('div', { 'data-testid': 'zz-section' }, `section for ${p.session.id}`);
const Row = (p: SlotProps['timeline.row']) => createElement('div', { 'data-testid': 'zz-row' }, `zz row: ${p.event.summary}`);
vi.mock('../features/all', () => ({
  WEB_FEATURES: [
    { id: 'zz-demo', slots: [{ slot: 'status.section', label: 'Demo section', render: Section }, { slot: 'timeline.row', label: 'Demo row', render: Row, kinds: ['zz_event'] }] },
  ],
  WEB_FEATURE_PROBLEMS: [],
}));
vi.mock('../features/state', () => ({
  useFeatures: () => hoisted.info,
  useFeatureOn: (id: string) => !!(hoisted.info as FeatureInfo[]).find((f) => f.id === id)?.on,
  featureOnNow: (id: string) => !!(hoisted.info as FeatureInfo[]).find((f) => f.id === id)?.on,
  refreshFeatures: async () => undefined,
}));

const { StatusView, TimelineView } = await import('./views');
const { useApp } = await import('../store/app');

const info = (on: boolean): FeatureInfo => ({ id: 'zz-demo', title: 'Zz demo', description: '', group: 'add', edition: 'both', on, switchable: true });
const session = { id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', since: Date.now(), subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const ev = (id: number, kind: string, summary: string) => ({ id, ts: Date.now(), session_id: 'S1', kind, summary }) as unknown as CwEvent;
const wrap = (c: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, c as never));

beforeEach(() => { vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); hoisted.info = [info(true)]; });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Status & helpers › status.section', () => {
  it('draws a feature\'s section while the feature is on, and nothing while it is off', () => {
    wrap(createElement(StatusView, { session }));
    expect(screen.getByTestId('zz-section').textContent).toBe('section for S1');
    cleanup();
    hoisted.info = [info(false)];
    wrap(createElement(StatusView, { session }));
    expect(screen.queryByTestId('zz-section')).toBeNull();
    expect(screen.getByText('Helpers running (0)')).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('Timeline & notes › timeline.row', () => {
  beforeEach(() => { useApp.setState({ events: [ev(1, 'prompt', 'the prompt'), ev(2, 'zz_event', 'a feature event'), ev(3, 'unlisted_kind', 'never listed')] }); });

  it('lists the kinds an entry names, and the entry draws their rows; the usual rows stay as they were', () => {
    wrap(createElement(TimelineView, { session }));
    expect(screen.getByText('the prompt')).toBeTruthy();
    expect(screen.getByTestId('zz-row').textContent).toBe('zz row: a feature event');
    expect(screen.queryByText('never listed')).toBeNull();
  });

  it('with the feature off the kinds are not listed', () => {
    hoisted.info = [info(false)];
    wrap(createElement(TimelineView, { session }));
    expect(screen.getByText('the prompt')).toBeTruthy();
    expect(screen.queryByTestId('zz-row')).toBeNull();
    expect(screen.queryByText('a feature event')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('Timeline & notes › launch parts (server features/launch.ts)', () => {
  it('lists a launch part left out and two parts clashing, as the launch itself', () => {
    useApp.setState({ events: [ev(1, 'cw_session_launch', 'Launched session cw-test-1 (opus, manual)'), ev(2, 'cw_launch_skip', "Left out the launch part of zz-demo: args: --model is CodeWorks' own"), ev(3, 'cw_launch_conflict', 'Feature launch parts clashed: env A: aa set it, kept; bb wanted another value')] });
    wrap(createElement(TimelineView, { session }));
    expect(screen.getByText(/^Left out the launch part of zz-demo/)).toBeTruthy();
    expect(screen.getByText(/^Feature launch parts clashed/)).toBeTruthy();
  });
});
