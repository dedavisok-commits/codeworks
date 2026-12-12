import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import LogMonitorSwitch from './LogMonitorSwitch';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { scan } from '../../test/a11y/scan';

// The Log monitors switch in the Error inbox's button row. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/log-monitors/LogMonitorSwitch.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

describe('the slot', () => {
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'log-monitors', title: 'Log monitors', description: '', group: 'eng', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'errors.button')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'errors.button')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('LogMonitorSwitch', () => {
  let calls: Array<{ url: string; method: string; body?: string }> = [];
  let on = false;
  let refuse = '';
  let statusFails = '';
  const json = (v: unknown, code = 200) => new Response(JSON.stringify(v), { status: code, headers: { 'content-type': 'application/json' } });
  beforeEach(() => {
    calls = [];
    on = false;
    refuse = '';
    statusFails = '';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
      if (url.startsWith('/api/log-monitors/status')) return statusFails ? json({ error: statusFails }, 404) : json({ project: '/srv/p/demo', on });
      if (url === '/api/log-monitors/setting') {
        if (refuse) return json({ error: refuse }, 403);
        on = JSON.parse(String(init?.body)).on === true;
        return json({ project: '/srv/p/demo', on });
      }
      return json({});
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const session = { id: 'S1', tmux: 'cw-demo-1', status: 'idle', cwd: '/srv/p/demo' } as unknown as SessionView;
  const show = (project: string | null = '/srv/p/demo') => render(createElement(LogMonitorSwitch, { session, project }));

  it('shows the project\'s switch (off to start), turns it on with a POST for this project, and passes the a11y check', async () => {
    show();
    const sw = () => screen.getByRole('switch', { name: 'Tell Claude about new errors' }) as HTMLInputElement;
    await waitFor(() => expect(sw().disabled).toBe(false));
    expect(sw().checked).toBe(false);
    fireEvent.click(sw());
    await waitFor(() => expect(sw().checked).toBe(true));
    const post = calls.find((c) => c.url === '/api/log-monitors/setting')!;
    expect(post.method).toBe('POST');
    expect(JSON.parse(post.body!)).toEqual({ project: '/srv/p/demo', on: true });
    expect(await scan(document.body)).toEqual([]);
  });

  it('says why when the switch\'s state can\'t be read, and Try again reads it again', async () => {
    statusFails = 'That project folder no longer exists.';
    show();
    await waitFor(() => screen.getByRole('status'));
    expect(screen.getByRole('status').textContent).toBe('That project folder no longer exists.');
    const sw = () => screen.getByRole('switch', { name: 'Tell Claude about new errors' }) as HTMLInputElement;
    expect(sw().disabled).toBe(true);
    statusFails = '';
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(sw().disabled).toBe(false));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows a refusal, and draws nothing for a session with no project', async () => {
    refuse = 'Only the owner can turn the Log monitors on or off for a project, from the Error inbox.';
    show();
    const sw = () => screen.getByRole('switch', { name: 'Tell Claude about new errors' }) as HTMLInputElement;
    await waitFor(() => expect(sw().disabled).toBe(false));
    fireEvent.click(sw());
    await waitFor(() => screen.getByRole('status'));
    expect(screen.getByRole('status').textContent).toMatch(/^Only the owner can turn the Log monitors/);
    expect(sw().checked).toBe(false);
    cleanup();
    show(null);
    expect(screen.queryByTestId('log-monitors')).toBeNull();
    expect(calls.filter((c) => c.url.startsWith('/api/log-monitors')).length).toBeGreaterThan(0);
  });
});
