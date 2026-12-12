import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { FeatureInfo, NewSessionFill, SlotProps } from '../../features/types';

// A row can fill the dialog's first values (slot newSession.row `fill`), and a row with order below 0 sits at the top.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/NewSessionDialog.fill.render.test.ts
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

const hoisted = vi.hoisted(() => ({ info: [] as unknown[], fill: null as null | ((f: NewSessionFill | null) => void), coordinator: null as null | boolean }));
const Top = (p: SlotProps['newSession.row']) => {
  hoisted.fill = p.fill ?? null; hoisted.coordinator = p.coordinator ?? null;
  return createElement('span', { 'data-testid': 'top-row' }, 'top');
};
const Bottom = () => createElement('span', { 'data-testid': 'bottom-row' }, 'bottom');
vi.mock('../../features/all', () => ({
  WEB_FEATURES: [
    { id: 'zz-top', slots: [{ slot: 'newSession.row', label: 'Top row', order: -10, render: Top }] },
    { id: 'zz-bottom', slots: [{ slot: 'newSession.row', label: 'Bottom row', render: Bottom }] },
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

const info = (id: string): FeatureInfo => ({ id, title: id, description: '', group: 'add', edition: 'both', on: true, switchable: true });
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/work/demo' })));
const started = () => calls.find((c) => c.path === '/api/sessions')?.body;
const press = async () => { fireEvent.click(screen.getByRole('button', { name: 'Start session' })); await waitFor(() => expect(started()).toBeTruthy()); return started()!; };

beforeEach(() => {
  calls.length = 0; hoisted.fill = null; hoisted.coordinator = null; localStorage.clear();
  hoisted.info = [info('zz-top'), info('zz-bottom')];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'test', path: '/work/demo', root: '/work' }] as never, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('New session › a row that fills first values', () => {
  it('draws a row with order below 0 before the Model box and the others after it', async () => {
    show();
    const top = await screen.findByTestId('top-row');
    const bottom = screen.getByTestId('bottom-row');
    const model = screen.getByTestId('ns-model');
    expect(top.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(model.compareDocumentPosition(bottom) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('puts model, mode, effort, first message and name into the dialog, and the start carries them', async () => {
    show();
    await screen.findByTestId('top-row');
    fireEvent.click(screen.getByRole('radio', { name: 'Plan only' })); // the person's own pick first: the fill replaces it
    hoisted.fill!({ model: 'haiku', mode: 'manual', effort: 'low', prompt: 'Read the diff.', name: 'reviewer' });
    await waitFor(() => expect((screen.getByPlaceholderText('Describe the task…') as HTMLTextAreaElement).value).toBe('Read the diff.'));
    const body = await press();
    expect(body).toMatchObject({ model: 'haiku', permissionMode: 'manual', effort: 'low', prompt: 'Read the diff.', name: 'reviewer' });
  });

  it('asks before replacing a first message the person typed, and keeps it when they say no', async () => {
    show();
    await screen.findByTestId('top-row');
    fireEvent.change(screen.getByPlaceholderText('Describe the task…'), { target: { value: 'my own words' } });
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    hoisted.fill!({ mode: 'manual', prompt: 'From the role.' });
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Ask me first' }) as HTMLInputElement).checked).toBe(true));
    expect(ask).toHaveBeenCalledOnce();
    expect((screen.getByPlaceholderText('Describe the task…') as HTMLTextAreaElement).value).toBe('my own words');
    ask.mockReturnValue(true);
    hoisted.fill!({ prompt: 'From the role.' });
    await waitFor(() => expect((screen.getByPlaceholderText('Describe the task…') as HTMLTextAreaElement).value).toBe('From the role.'));
  });

  it('fill(null) puts back what the fill replaced, but not a box the person changed since', async () => {
    show();
    await screen.findByTestId('top-row');
    hoisted.fill!({ model: 'haiku', mode: 'manual', prompt: 'Role text', name: 'rev' });
    await waitFor(() => expect((screen.getByPlaceholderText('Describe the task…') as HTMLTextAreaElement).value).toBe('Role text'));
    fireEvent.click(screen.getByRole('radio', { name: 'Plan only' })); // the person changes the mode after the fill
    hoisted.fill!(null);
    await waitFor(() => expect((screen.getByPlaceholderText('Describe the task…') as HTMLTextAreaElement).value).toBe(''));
    const body = await press();
    expect(body).toMatchObject({ model: 'opus', permissionMode: 'plan' });
    expect(body.name).toBeUndefined();
  });

  it('never sets Bypass, and ignores a model, mode or effort the dialog does not offer', async () => {
    show();
    await screen.findByTestId('top-row');
    hoisted.fill!({ mode: 'bypassPermissions', model: 'gpt', effort: 'ultra' });
    const body = await press();
    expect(body).toMatchObject({ model: 'opus', permissionMode: 'auto', effort: 'high', allowBypass: false });
  });

  it('leaves the model alone while Coordinator is ticked, and tells the row so', async () => {
    show();
    await screen.findByTestId('top-row');
    fireEvent.click(screen.getByTestId('ns-coordinator').querySelector('input') ?? screen.getByTestId('ns-coordinator'));
    await waitFor(() => expect(hoisted.coordinator).toBe(true));
    hoisted.fill!({ model: 'haiku', mode: 'plan' });
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Plan only' }) as HTMLInputElement).checked).toBe(true));
    const body = await press();
    expect(body).toMatchObject({ model: 'opus', permissionMode: 'plan', coordinator: true });
  });
});
