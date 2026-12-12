import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Server health, drawn: the chart path breaks at gaps, the History card shows the ranges and the honest notes, and the top-bar
// alert raises what the server holds and sends "Not now" back. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/server-health/server-health.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method?: string; body?: unknown }>,
  history: null as unknown,
  alerts: [] as unknown[],
}));
vi.mock('../../lib/api', () => ({
  api: async (path: string, o?: { method?: string; body?: unknown }) => {
    h.calls.push({ path, method: o?.method, body: o?.body });
    if (path.startsWith('/api/server-health/history')) return h.history;
    if (path === '/api/server-health/alerts') return { alerts: h.alerts };
    return {};
  },
}));

const { linePath } = await import('./chart');
const { default: HistoryCard } = await import('./HistoryCard');
const { default: HealthAlert } = await import('./HealthAlert');
const { useAlertStore } = await import('../../lib/alerts');
const { drawAndScan } = await import('../../test/a11y/harness');

const wrap = (el: unknown) => render(createElement(FluentProvider, { theme: webLightTheme }, el as never));
const pt = (cpu: number | null, mem = 40) => ({ cpu, mem, swap: 0, disks: { '/': 50 } });
const hist = (over: Record<string, unknown> = {}) => ({ range: 'day', from: 0, to: 1, step: 300_000, points: [pt(10), pt(20), null, pt(30)], kernelKills: 0, readings: 3, ...over });

describe('linePath', () => {
  it('joins readings and breaks the line at a gap; a lone reading is a dot', () => {
    expect(linePath([0, 100], 100, 50)).toBe('M0,50L100,0');
    expect(linePath([10, null, 20], 100, 100)).toBe('M0,90 h0.01M100,80 h0.01');
    expect(linePath([10, 20, null, 30, 40], 100, 100)).toBe('M0,90L25,80M75,70L100,60');
    expect(linePath([null, null], 100, 100)).toBe('');
    expect(linePath([], 100, 100)).toBe('');
    expect(linePath([150, -5], 100, 100)).toBe('M0,0L100,100'); // kept inside the chart
  });
});

describe.skipIf(!reactDevBuild)('the History card', () => {
  beforeEach(() => { h.calls.length = 0; h.history = hist(); });
  afterEach(() => cleanup());
  it('draws the charts, asks for the range picked, and says what a break means', async () => {
    wrap(createElement(HistoryCard));
    await waitFor(() => expect(document.querySelector('[data-chart="CPU"]')).toBeTruthy());
    expect(document.querySelector('[data-chart="Disks"]')).toBeTruthy();
    expect(screen.getByTestId('health-kills').textContent).toMatch(/stopped no program for using too much memory in the last 24 hours/);
    expect(document.body.textContent).toMatch(/not an outside check/);
    h.history = hist({ range: 'week' });
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    await waitFor(() => expect(h.calls.some((c) => c.path.endsWith('range=week'))).toBe(true));
  });
  it('says "can\'t read" and not "none" when the kernel gives no count; no readings gives a plain line', async () => {
    h.history = hist({ kernelKills: null });
    wrap(createElement(HistoryCard));
    await waitFor(() => expect(screen.getByTestId('health-kills').textContent).toMatch(/can't be read on this server/));
    cleanup();
    h.history = hist({ readings: 0, points: [] });
    wrap(createElement(HistoryCard));
    await waitFor(() => expect(document.body.textContent).toMatch(/No readings yet/));
  });
  it('has no accessibility violations', async () => {
    const run = await drawAndScan(createElement(HistoryCard));
    expect(run.why ?? '').toBe('');
    expect(run.checked).toBe(true);
    expect(run.problems).toEqual([]);
  }, 45_000);
});

describe.skipIf(!reactDevBuild)('the top-bar alert', () => {
  const row = { key: 'server-health:disk-full:/', kind: 'disk', level: 'error', text: 'Disk / is 95% full', detail: 'd', since: 1 };
  beforeEach(() => { h.calls.length = 0; h.alerts = [row]; useAlertStore.setState({ alerts: [] }); });
  afterEach(() => { cleanup(); useAlertStore.setState({ alerts: [] }); });
  it('shows what the server holds, and Not now goes to the server', async () => {
    wrap(createElement(HealthAlert));
    await waitFor(() => expect(screen.getByTestId('alert-button').textContent).toBe('Disk / is 95% full'));
    act(() => { useAlertStore.getState().clear(row.key); }); // the button's Dismiss
    await waitFor(() => expect(h.calls.filter((c) => c.method === 'POST')).toEqual([{ path: '/api/server-health/dismiss', method: 'POST', body: { key: row.key } }]));
  });
  it('a dismissed alert stays away while the server still lists it, and is allowed again once the server stops listing it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      wrap(createElement(HealthAlert));
      await waitFor(() => expect(useAlertStore.getState().alerts).toHaveLength(1));
      act(() => { useAlertStore.getState().clear(row.key); });
      await waitFor(() => expect(h.calls.filter((c) => c.method === 'POST')).toHaveLength(1));
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); }); // the server still lists it (it has not saved yet)
      expect(useAlertStore.getState().alerts).toHaveLength(0);
      h.alerts = [];
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      h.alerts = [row]; // the trouble came back later
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      await waitFor(() => expect(useAlertStore.getState().alerts).toHaveLength(1));
    } finally { vi.useRealTimers(); }
  });
  it('an alert the server stops holding goes without a Not now being sent', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      wrap(createElement(HealthAlert));
      await waitFor(() => expect(useAlertStore.getState().alerts).toHaveLength(1));
      h.alerts = [];
      await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
      await waitFor(() => expect(useAlertStore.getState().alerts).toHaveLength(0));
      expect(h.calls.filter((c) => c.method === 'POST')).toEqual([]);
    } finally { vi.useRealTimers(); }
  });
});
