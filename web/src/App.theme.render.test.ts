import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, type ComponentType } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import type { Settings } from './lib/types';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/App.theme.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// The desktop shell is a stand-in that shows the real Settings pane (set once it is loaded below).
const h = vi.hoisted(() => ({ Panel: null as ComponentType | null }));
vi.mock('./win/Shell', async () => {
  const { createElement: el } = await import('react');
  return { VERSION: '3.1-test', default: () => (h.Panel ? el(h.Panel) : null) };
});
vi.mock('./shell/MobileShell', () => ({ default: () => null }));
vi.mock('./shell/Overlays', () => ({ default: () => null }));
vi.mock('./shell/Shortcuts', () => ({ default: () => null }));
vi.mock('./lib/ws', () => ({ connectHub: () => () => undefined }));
vi.mock('./lib/keepAlive', async (orig) => ({ ...(await orig<typeof import('./lib/keepAlive')>()), keepLoginFresh: () => () => undefined }));

const { default: App } = await import('./App');
h.Panel = (await import('./panels/Settings')).default;
const { useApp } = await import('./store/app');

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const base: Settings = {
  projectRoots: ['/srv/www'], theme: 'dark', fontSize: 14, fontFamily: 'monospace', linkTarget: 'window',
  copyOnSelect: false, sounds: false, notifications: false, hostname: '', snippets: [], androidRoot: '/srv/www/apphub',
};
let saved: Settings = { ...base };
function serve(path: string, init?: RequestInit): Response {
  if (path === '/api/me') return json(200, { user: 'owner', csrf: 'c1' });
  if (path === '/api/settings' && init?.method === 'PUT') { saved = { ...saved, ...JSON.parse(String(init.body)) }; return json(200, saved); }
  if (path === '/api/settings') return json(200, saved);
  if (path === '/api/projects') return json(200, { projects: [] });
  if (path === '/api/hooks/status') return json(404, { error: 'Not found' });
  return json(200, { ok: true });
}

const themeOfPage = () => document.documentElement.dataset.theme;
const themeButton = (name: 'Light' | 'Dark') => within(screen.getByRole('group', { name: 'Theme' })).getByRole('button', { name });

beforeEach(() => {
  delete document.documentElement.dataset.theme;
  useApp.setState({ settings: null, projects: [] });
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => serve(path, init)));
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('the theme setting reaches the page', () => {
  it('a saved light theme sets data-theme="light" on the page; a saved dark theme sets "dark"', async () => {
    saved = { ...base, theme: 'light' };
    render(createElement(App));
    await waitFor(() => expect(themeOfPage()).toBe('light'));
    cleanup();

    saved = { ...base, theme: 'dark' };
    useApp.setState({ settings: null });
    render(createElement(App));
    await screen.findByRole('group', { name: 'Theme' });
    await waitFor(() => expect(themeOfPage()).toBe('dark'));
  });

  it('choosing Light, then Dark, in Settings saves the theme and switches the page at once', async () => {
    saved = { ...base, theme: 'dark' };
    render(createElement(App));
    await screen.findByRole('group', { name: 'Theme' });
    expect(themeOfPage()).toBe('dark');

    fireEvent.click(themeButton('Light'));
    await waitFor(() => expect(themeOfPage()).toBe('light'));
    expect(saved.theme).toBe('light');

    fireEvent.click(themeButton('Dark'));
    await waitFor(() => expect(themeOfPage()).toBe('dark'));
    expect(saved.theme).toBe('dark');
  });
});
