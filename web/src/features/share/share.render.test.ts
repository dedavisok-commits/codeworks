import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { FeatureInfo } from '../types';
import type { ShareList } from './types';

// The Share button and dialog. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/share
const { default: ShareButton } = await import('./ShareButton');
const { feature } = await import('./index');
const { pickEntries } = await import('../Slot');

const session = { id: 'S1', cwd: '/srv/p/demo' } as unknown as SessionView;
const list = (over: Partial<ShareList> = {}): ShareList => ({
  available: true, why: '', ports: [{ port: 5173, title: '5173 · demo · Vite dev server' }],
  shares: [
    { id: 'aaaaaaaaaaaa', port: 5173, what: 'Vite dev server', email: 'friend@example.com', minutes: 60, created: 1, endsAt: 1793600000000, state: 'live', url: 'https://brave-ocean.trycloudflare.com', endedAt: null, endReason: null, endWords: '', note: '' },
    { id: 'bbbbbbbbbbbb', port: 5173, what: 'Vite dev server', email: 'old@example.com', minutes: 15, created: 1, endsAt: 2, state: 'ended', url: '', endedAt: 2, endReason: 'expired', endWords: 'Its time ran out.', note: '' },
  ],
  limits: { durations: [15, 60, 240], defaultMinutes: 60, maxActive: 3 }, ...over,
});
let answer: ShareList | Record<string, unknown>;
let posted: Array<{ url: string; body: unknown }> = [];
let failGets = false;
let getStatus = 200;
let gets = 0;
beforeEach(() => {
  posted = []; answer = list(); failGets = false; getStatus = 200; gets = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.body) { posted.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) }); return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }); }
    gets++;
    if (failGets) throw new TypeError('Failed to fetch');
    if (getStatus !== 200) return new Response(JSON.stringify({ error: 'refused' }), { status: getStatus, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const draw = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ShareButton, { session, url: null })));

describe('Share', () => {
  it('is a preview.button entry, drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'share', title: 'Share a preview', description: '', group: 'serv', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'preview.button')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'preview.button')).toHaveLength(0);
  });
  it('draws nothing where Share is not available (a home server), or for a partial answer', async () => {
    answer = { available: false, why: 'Share works only on a clean CodeWorks server.' };
    draw();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId('share-open')).toBeNull();
  });
  it('says what a link exposes, sends one address with the port and length, and stops a live link', async () => {
    draw();
    const btn = await screen.findByTestId('share-open');
    expect(btn.textContent).toBe('Share (1 live)');
    fireEvent.click(btn);
    expect((await screen.findByTestId('share-exposes')).textContent).toMatch(/only that address gets in/);
    expect(screen.getByText('https://brave-ocean.trycloudflare.com')).toBeTruthy();
    expect(screen.getByText(/Its time ran out/)).toBeTruthy();
    const make = screen.getByTestId('share-make') as HTMLButtonElement;
    expect(make.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText('friend@example.com'), { target: { value: 'pal@example.com' } });
    fireEvent.click(make);
    await waitFor(() => expect(posted.some((p) => p.url === '/api/share')).toBe(true));
    expect(posted.find((p) => p.url === '/api/share')!.body).toEqual({ project: '/srv/p/demo', port: 5173, email: 'pal@example.com', minutes: 60 });
    fireEvent.click(screen.getByTestId('share-stop'));
    await waitFor(() => expect(posted.some((p) => p.url === '/api/share/stop')).toBe(true));
    expect(posted.find((p) => p.url === '/api/share/stop')!.body).toEqual({ id: 'aaaaaaaaaaaa' });
  });
  it('picks up a dev server that started after the list was first loaded (one port, so the Select never changes)', async () => {
    answer = list({ ports: [] });
    draw();
    const btn = await screen.findByTestId('share-open');
    answer = list();
    fireEvent.click(btn);
    await screen.findByText('5173 · demo · Vite dev server');
    fireEvent.change(screen.getByPlaceholderText('friend@example.com'), { target: { value: 'pal@example.com' } });
    const make = screen.getByTestId('share-make') as HTMLButtonElement;
    expect(make.disabled).toBe(false);
    fireEvent.click(make);
    await waitFor(() => expect(posted.some((p) => p.url === '/api/share')).toBe(true));
    expect((posted.find((p) => p.url === '/api/share')!.body as { port: number }).port).toBe(5173);
  });
  it('keeps the dialog, its Stop sharing button and the Share button when one reload fails, and says so', async () => {
    draw();
    fireEvent.click(await screen.findByTestId('share-open'));
    await screen.findByTestId('share-exposes');
    failGets = true; // a moment without a connection: the reload after Stop sharing fails
    fireEvent.click(screen.getByTestId('share-stop'));
    await waitFor(() => expect(posted.some((p) => p.url === '/api/share/stop')).toBe(true));
    expect(await screen.findByText(/Couldn't refresh the list/)).toBeTruthy();
    expect(screen.getByTestId('share-exposes')).toBeTruthy();
    expect(screen.getByTestId('share-stop')).toBeTruthy();
    expect(screen.getByTestId('share-open')).toBeTruthy();
  });
  it('counts only live links on the button, and keeps the count current after the dialog is closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const [live] = list().shares;
      answer = list({ shares: [live, { ...live, id: 'cccccccccccc', email: 'new@example.com', state: 'starting', url: '' }] });
      draw();
      const btn = await screen.findByTestId('share-open');
      expect(btn.textContent).toBe('Share (1 live)'); // the one still starting isn't live yet
      // The live link's time runs out while the dialog is closed.
      answer = list({ shares: [{ ...live, state: 'ended', endedAt: 3, endReason: 'expired', endWords: 'Its time ran out.' }] });
      await vi.advanceTimersByTimeAsync(16_000);
      await waitFor(() => expect(screen.getByTestId('share-open').textContent).toBe('Share'));
    } finally { vi.useRealTimers(); }
  });
  it('tries again when the very first load fails, so Share shows once the server answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      failGets = true;
      draw();
      await vi.advanceTimersByTimeAsync(100);
      expect(screen.queryByTestId('share-open')).toBeNull();
      failGets = false;
      await vi.advanceTimersByTimeAsync(16_000);
      await waitFor(() => expect(screen.getByTestId('share-open')).toBeTruthy());
    } finally { vi.useRealTimers(); }
  });
  it('does not keep asking after the server says no (a 4xx) to the first load', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getStatus = 400;
      draw();
      await vi.advanceTimersByTimeAsync(100);
      const asked = gets;
      expect(asked).toBeGreaterThan(0);
      getStatus = 200;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(gets).toBe(asked);
      expect(screen.queryByTestId('share-open')).toBeNull();
    } finally { vi.useRealTimers(); }
  });
  it('never draws for a session on another box', async () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ShareButton, { session: { ...session, host: 'other' } as unknown as SessionView, url: null })));
    await new Promise((r) => setTimeout(r, 20));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('share-open')).toBeNull();
  });
});
