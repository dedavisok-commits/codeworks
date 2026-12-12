import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import type { Settings } from '../../lib/types';

// Settings in the clean edition: no "Other boxes" card, and the Console helper has no Google login (its Sites list
// starts empty). IS_CLEAN is a build constant, so it is mocked.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Settings/Settings.clean.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../profile', async () => {
  const { CLEAN_PROFILE } = await import('../../profile/clean');
  return { EDITION: 'clean', IS_CLEAN: true, PROFILE: CLEAN_PROFILE };
});
vi.mock('../../win/Shell', () => ({ VERSION: '3.1-test' }));

const { default: SettingsPanel } = await import('./index');
const { useApp } = await import('../../store/app');

const base: Settings = {
  projectRoots: ['/home/dev/projects'], theme: 'dark', fontSize: 14, fontFamily: 'monospace', linkTarget: 'window',
  copyOnSelect: false, sounds: false, notifications: false, hostname: '', snippets: [], androidRoot: '',
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const calls: string[] = [];

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    calls.push(path);
    if (path === '/api/console/settings') return json(200, { google: { email: '', hasPassword: false, signedIn: false }, sites: [] });
    if (path === '/api/settings') return json(200, base);
    if (path === '/api/projects') return json(200, { projects: [] });
    return json(404, { error: 'Not found' });
  }));
  useApp.setState({ settings: { ...base }, projects: [], hearing: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('Settings in the clean edition', () => {
  it('has no Other boxes card and never asks for the boxes', async () => {
    render(createElement(SettingsPanel));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Console helper' })).toBeTruthy());
    expect(screen.queryByRole('heading', { name: 'Other boxes' })).toBeNull();
    expect(calls.some((c) => c.startsWith('/api/boxes'))).toBe(false);
  });

  it('the Console helper has no Google login fields, and its Sites list starts empty', async () => {
    render(createElement(SettingsPanel));
    await waitFor(() => expect(screen.getByText('No sites yet. Add one below.')).toBeTruthy());
    expect(screen.queryByLabelText('Google email')).toBeNull();
    expect(screen.queryByLabelText('Google password')).toBeNull();
    expect(screen.queryByText(/Google may ask you to tap Yes/)).toBeNull();
    expect(screen.getByLabelText('Site name')).toBeTruthy();
  });

  it('the Project roots card words itself for this server, with no home folders named', () => {
    render(createElement(SettingsPanel));
    expect(screen.getByPlaceholderText('/home/dev/projects')).toBeTruthy();
    expect(document.body.textContent).not.toContain('/data');
    expect(document.body.textContent).toContain('Claude Code command center on this server');
  });
});
