import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, useEffect } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { FeatureInfo, SlotProps } from '../../features/types';

// Rows features add to New session (slot newSession.row): each row's value goes to the start as parts[<feature id>], and
// the start carries no `parts` at all while no row set anything.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/NewSessionDialog.parts.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => {
    calls.push({ path: p, ...opts });
    if (p === '/api/sessions') return { tmux: 'cw-test-1', sessionId: 'S1' };
    if (p === '/api/folders/recent') return { recent: [] };
    return {};
  }) };
});
vi.mock('./actions', () => ({ openSheet: vi.fn(async () => undefined) }));

const hoisted = vi.hoisted(() => ({ info: [] as unknown[], seen: [] as unknown[], setters: new Set<unknown>(), effect: false }));
const Row = (p: SlotProps['newSession.row']) => {
  hoisted.seen.push({ project: p.project, folder: p.folder, value: p.value });
  hoisted.setters.add(p.setValue);
  if (hoisted.effect) useEffect(() => { p.setValue('from-effect'); }, [p.setValue]);
  return createElement('button', { type: 'button', 'data-testid': 'zz-row', onClick: () => p.setValue('picked') }, 'Pick');
};
vi.mock('../../features/all', () => ({
  WEB_FEATURES: [
    { id: 'zz-demo', slots: [{ slot: 'newSession.row', label: 'Demo row', render: Row }] },
    { id: 'zz-off', slots: [{ slot: 'newSession.row', label: 'Off row', render: () => createElement('span', { 'data-testid': 'off-row' }, 'no') }] },
  ],
  WEB_FEATURE_PROBLEMS: [],
}));
vi.mock('../../features/state', () => ({
  useFeatures: () => hoisted.info,
  useFeatureOn: (id: string) => !!(hoisted.info as FeatureInfo[]).find((f) => f.id === id)?.on,
  featureOnNow: (id: string) => !!(hoisted.info as FeatureInfo[]).find((f) => f.id === id)?.on,
  refreshFeatures: async () => undefined,
}));

const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { useApp } = await import('../../store/app');

const info = (id: string, on: boolean): FeatureInfo => ({ id, title: id, description: '', group: 'add', edition: 'both', on, switchable: true });
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/srv/www/test' })));
const start = () => screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement;
const started = () => calls.find((c) => c.path === '/api/sessions');

beforeEach(() => {
  calls.length = 0; hoisted.seen.length = 0; hoisted.setters.clear(); hoisted.effect = false; localStorage.clear();
  hoisted.info = [info('zz-demo', true), info('zz-off', false)];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }] as never, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('New session › rows features add', () => {
  it('draws the rows of the features that are on, handing each the project, the folder and its value', async () => {
    show();
    expect(await screen.findByTestId('zz-row')).toBeTruthy();
    expect(screen.queryByTestId('off-row')).toBeNull();
    expect(screen.getByRole('group', { name: 'Demo row, from zz-demo' })).toBeTruthy();
    expect(hoisted.seen.at(-1)).toEqual({ project: '/srv/www/test', folder: '/srv/www/test', value: undefined });
  });

  it('starts with parts[<feature id>] once a row set its value', async () => {
    show();
    fireEvent.click(await screen.findByTestId('zz-row'));
    await waitFor(() => expect((hoisted.seen.at(-1) as { value: unknown }).value).toBe('picked'));
    fireEvent.click(start());
    await waitFor(() => expect(started()).toBeTruthy());
    expect(started()!.body).toMatchObject({ project: '/srv/www/test', parts: { 'zz-demo': 'picked' } });
  });

  it('sends no parts at all while no row set anything', async () => {
    show();
    await screen.findByTestId('zz-row');
    fireEvent.click(start());
    await waitFor(() => expect(started()).toBeTruthy());
    expect(started()!.body).not.toHaveProperty('parts');
  });

  it('a row\'s setValue is the same function on every render, so a row that sets its value in an effect settles', async () => {
    hoisted.effect = true;
    show();
    await waitFor(() => expect((hoisted.seen.at(-1) as { value: unknown }).value).toBe('from-effect'));
    await new Promise((r) => setTimeout(r, 50));
    expect(hoisted.setters.size).toBe(1);
    const n = hoisted.seen.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(hoisted.seen.length).toBe(n);
  });

  it('sends only the values of rows drawn now: a feature turned off after it set its value sends nothing', async () => {
    const view = show();
    fireEvent.click(await screen.findByTestId('zz-row'));
    await waitFor(() => expect((hoisted.seen.at(-1) as { value: unknown }).value).toBe('picked'));
    hoisted.info = [info('zz-demo', false), info('zz-off', false)];
    view.rerender(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/srv/www/test' })));
    await waitFor(() => expect(screen.queryByTestId('zz-row')).toBeNull());
    fireEvent.click(start());
    await waitFor(() => expect(started()).toBeTruthy());
    expect(started()!.body).not.toHaveProperty('parts');
  });
});
