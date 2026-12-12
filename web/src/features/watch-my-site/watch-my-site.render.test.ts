import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Watch my site, drawn: the card lists sites and jobs with plain states, adds a site, shows a new job's token once with its cron
// line, and the top-bar alert raises what the server holds. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/watch-my-site
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const T = 1793600000000;
const h = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body?: unknown }>, watch: null as unknown, alerts: [] as unknown[] }));
vi.mock('../../lib/api', () => ({
  api: async (path: string, o?: { method?: string; body?: unknown }) => {
    h.calls.push({ path, method: o?.method, body: o?.body });
    if (path === '/api/watch-my-site/jobs' && o?.method === 'POST') return { job: { name: 'Nightly backup' }, token: 'T0KEN', cronLine: "&& curl -X POST -H 'X-Heartbeat: T0KEN' http://127.0.0.1:7600/api/mod/heartbeat" };
    if (path === '/api/watch-my-site/alerts') return { alerts: h.alerts };
    if (path === '/api/watch-my-site') return h.watch;
    return {};
  },
}));

const { default: WatchCard } = await import('./WatchCard');
const { default: WatchAlert } = await import('./WatchAlert');
const { useAlertStore } = await import('../../lib/alerts');
const { isWatch, words } = await import('./types');
const { drawAndScan } = await import('../../test/a11y/harness');
const wrap = (el: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, el as never));
const watch = () => ({
  now: T, limits: { sites: 20, jobs: 20 },
  sites: [{ id: 'aaaaaaaaaaaa', name: 'Shop', url: 'https://example.com/', everyMin: 5, state: 'down', fails: 3, since: Date.now() - 600_000, lastCheck: Date.now(), lastStatus: null, lastMs: 3, lastError: 'Could not connect (ECONNREFUSED)' }],
  jobs: [{ id: 'bbbbbbbbbbbb', name: 'Nightly backup', periodMin: 1440, graceMin: 144, lastBeat: null, late: true, lateSince: Date.now() - 60_000, dueAt: T }],
  log: [{ at: Date.now() - 1000, what: 'site-down', text: 'Shop stopped answering' }],
});

describe('helpers', () => {
  it('says minutes in words, and checks the server answer', () => {
    expect([1, 5, 60, 90, 1440, 10080].map(words)).toEqual(['1 minute', '5 minutes', '1 hour', '90 minutes', '1 day', '7 days']);
    expect(isWatch(watch())).toBe(true);
    expect(isWatch({ sites: 'x' })).toBe(false);
    expect(isWatch(null)).toBe(false);
  });
});

describe.skipIf(!reactDevBuild)('the card', () => {
  beforeEach(() => { h.calls.length = 0; h.watch = watch(); });
  afterEach(() => cleanup());
  it('lists a site that is not answering and a job that is late, in plain words, and says where the check is made', async () => {
    wrap(createElement(WatchCard));
    await waitFor(() => expect(screen.getByTestId('watch-sites').textContent).toMatch(/Shop.*Not answering since.*Could not connect/));
    expect(screen.getByTestId('watch-jobs').textContent).toMatch(/Nightly backup.*Late: did not check in/);
    expect(document.body.textContent).toMatch(/from inside this server/);
    expect(screen.getByTestId('watch-log').textContent).toMatch(/Shop stopped answering/);
  });
  it('adds a site with the interval picked, and a partial answer from the server never throws', async () => {
    wrap(createElement(WatchCard));
    await waitFor(() => screen.getByLabelText('Web address'));
    fireEvent.change(screen.getByLabelText('Web address'), { target: { value: 'https://example.org/' } });
    fireEvent.click(screen.getByRole('button', { name: 'Watch this address' }));
    await waitFor(() => expect(h.calls.find((c) => c.method === 'POST')).toEqual({ path: '/api/watch-my-site/sites', method: 'POST', body: { url: 'https://example.org/', name: '', everyMin: 5 } }));
    cleanup();
    h.watch = { odd: true };
    wrap(createElement(WatchCard));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/shape this page does not know/));
  });
  it('shows a new job\'s heartbeat line once and hides it on request', async () => {
    wrap(createElement(WatchCard));
    await waitFor(() => screen.getByLabelText('Job name'));
    fireEvent.change(screen.getByLabelText('Job name'), { target: { value: 'Nightly backup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Give it a heartbeat' }));
    await waitFor(() => expect(screen.getByTestId('watch-made').textContent).toMatch(/X-Heartbeat: T0KEN/));
    expect(screen.getByTestId('watch-made').textContent).toMatch(/shown once/);
    fireEvent.click(screen.getByRole('button', { name: 'Done, hide it' }));
    expect(screen.queryByTestId('watch-made')).toBeNull();
  });
  it('passes the accessibility scan', async () => {
    const run = await drawAndScan(createElement(WatchCard));
    expect(run.why ?? '').toBe('');
    expect(run.checked).toBe(true);
    expect(run.problems).toEqual([]);
  }, 45_000);
});

describe.skipIf(!reactDevBuild)('the top-bar alert', () => {
  const row = { key: 'watch-my-site:site:aaaaaaaaaaaa', kind: 'site', level: 'error', text: 'Shop is not answering', detail: 'd', since: 1 };
  beforeEach(() => { h.calls.length = 0; h.alerts = [row]; useAlertStore.setState({ alerts: [] }); });
  afterEach(() => { cleanup(); useAlertStore.setState({ alerts: [] }); });
  it('shows what the server holds and sends Not now to the server', async () => {
    wrap(createElement(WatchAlert));
    await waitFor(() => expect(screen.getByTestId('alert-button').textContent).toBe('Shop is not answering'));
    act(() => { useAlertStore.getState().clear(row.key); });
    await waitFor(() => expect(h.calls.filter((c) => c.method === 'POST')).toEqual([{ path: '/api/watch-my-site/dismiss', method: 'POST', body: { key: row.key } }]));
  });
});
