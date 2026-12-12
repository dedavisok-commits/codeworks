import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { LaunchList } from './types';

// The Dev servers popover (read only). Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/preview-launch
configure({ defaultHidden: true });
const calls = vi.hoisted(() => ({ list: [] as string[], posts: 0, answer: null as unknown, fail: '' }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string, o?: { body?: unknown }) => {
    if (o?.body) { calls.posts++; return {}; }
    calls.list.push(path);
    if (calls.fail) throw new Error(calls.fail);
    return calls.answer;
  }) };
});
const { PreviewLaunch } = await import('./PreviewLaunch');
const { feature } = await import('./index');
const SESSION = { id: 'S1', project: 'test', cwd: '/projects/test', status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const list = (over: Partial<LaunchList> = {}): LaunchList => ({
  project: '/projects/test', state: 'ok', why: null, version: '0.0.1', more: 5,
  entries: [
    { name: 'web', argv: ['npm', 'run', 'dev'], command: 'npm run dev', copy: "cd /projects/test/web && npm run dev", cwd: 'web', port: 5173, url: null, autoPort: true, envNames: ['MODE'], ignored: [], problem: null },
    { name: 'bad', command: 'npm', copy: 'cd /projects/test && npm', cwd: '.', port: null, url: null, autoPort: true, envNames: [], ignored: ['extra'], problem: 'It has no port, so Preview could not show it.' },
  ], ...over,
});
beforeEach(() => { calls.list = []; calls.posts = 0; calls.fail = ''; calls.answer = list(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const mount = () => render(wrap(createElement(PreviewLaunch, { session: SESSION, url: null })));
const openIt = async () => { mount(); await waitFor(() => screen.getByTestId('preview-launch')); fireEvent.click(screen.getByTestId('preview-launch')); await waitFor(() => screen.getByText('web')); };

describe('the Dev servers button', () => {
  it('is a preview.button slot entry', () => { expect(feature.slots?.[0]).toMatchObject({ slot: 'preview.button', label: 'Dev servers' }); });
  it('stays out of sight with no launch file, on an error, or on a partial answer', async () => {
    calls.answer = list({ state: 'missing', entries: [] });
    let r = mount();
    await waitFor(() => expect(calls.list.length).toBe(1));
    expect(r.container.querySelector('[data-testid="preview-launch"]')).toBeNull();
    cleanup(); calls.fail = 'nope'; r = mount();
    await waitFor(() => expect(calls.list.length).toBe(2));
    expect(r.container.querySelector('[data-testid="preview-launch"]')).toBeNull();
    cleanup(); calls.fail = ''; calls.answer = {}; r = mount();
    await waitFor(() => expect(calls.list.length).toBe(3));
    expect(r.container.querySelector('[data-testid="preview-launch"]')).toBeNull();
  });
  it('lists each server with its exact command, folder, port and env NAMES; says CodeWorks does not start them; has no Start or Stop', async () => {
    await openIt();
    expect(document.querySelector('code')!.textContent).toBe('npm run dev');
    expect(screen.getByText(/Runs in web, port 5173, with environment MODE \(their values are in the file/)).toBeTruthy();
    expect(screen.getByText(/CodeWorks does not start these/)).toBeTruthy();
    expect(screen.getByText(/Can't be used: It has no port/)).toBeTruthy();
    expect(screen.getByText(/Not read: extra/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^(Start|Stop|Trust)/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Copy command' })).toHaveLength(1);
    expect(screen.getByText(/5 more entries are in the file and not shown/)).toBeTruthy();
    expect(calls.posts).toBe(0);
  });
  it('shows the program and each argument on its own line, exactly as run', async () => {
    await openIt();
    const list = screen.getByRole('list', { name: 'What web runs, one item per line' });
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['npm', 'run', 'dev']);
  });
  it('Copy command puts the folder change and the shown command on the clipboard', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await openIt();
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('cd /projects/test/web && npm run dev'));
    await waitFor(() => screen.getByText('Copied.'));
  });
});
