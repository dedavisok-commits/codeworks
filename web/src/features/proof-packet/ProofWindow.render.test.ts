import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import ProofWindow, { type Preview } from './ProofWindow';
import ProofButton from './ProofButton';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { scan } from '../../test/a11y/scan';

// The Proof window. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/proof-packet/ProofWindow.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const NOW = Date.now();
const PREVIEW: Preview = {
  runs: { runs: [{ label: 'Running: npm test', kind: 'test', at: NOW - 5000, result: 'passed', tail: 'ok', times: 2 }], lastEditAt: NOW - 1000, read: true },
  changes: { files: [{ path: 'a.ts', add: 2, del: 1 }], uncommitted: 1, commits: [] },
  recording: { on: false, frames: 0 }, pictures: 0, frames: 0,
  notVerified: ['The tests last ran before the last edit, so they did not run on the final code.'],
  include: { tests: true, changes: true, pictures: true, recording: true },
};
const session = { id: 'S1', cwd: '/srv/p/demo', project: 'demo' } as unknown as SessionView;
let calls: Array<{ url: string; method: string; body?: unknown }> = [];
let packets: unknown[] = [];
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  packets = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith('/api/proof-packet?')) return json({ preview: PREVIEW, packets });
    if (url === '/api/proof-packet') { packets = [{ id: '1700000000000-abcdef01', at: NOW, notVerified: PREVIEW.notVerified, files: ['index.html'], video: true, bytes: 2_000_000 }]; return json({ ...(packets[0] as object), recordingStopped: true }); }
    if (url === '/api/proof-packet/picture') return json({ taken: 1, refused: ['the page has (or may have) a password field'] });
    return json({ ok: true });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('slot', () => {
  it('is drawn only while the feature is on, and brings its window', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'proof-packet', title: 'Proof packet', description: '', group: 'eng', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'conversation.header')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'conversation.header')).toHaveLength(0);
    expect(Object.keys(feature.views ?? {})).toEqual(['proof']);
  });
});

describe.skipIf(!reactDevBuild)('ProofWindow', () => {
  const show = () => render(createElement(ProofWindow, { session, scale: 1, winId: 'w1' }));

  it('shows what was not verified first, then the runs and the changes', async () => {
    show();
    await waitFor(() => screen.getByTestId('proof-not-verified'), { timeout: 3000 });
    expect(screen.getByTestId('proof-not-verified').textContent).toMatch(/before the last edit/);
    expect(screen.getByTestId('proof-runs').textContent).toMatch(/Running: npm test: passed, .* \(before the last edit\) · ran 2 times/);
    expect(screen.getByTestId('proof-changes').textContent).toBe('1 file changed, 1 not committed yet, 0 commits.');
    expect(await scan(document.body)).toEqual([]);
  });

  it('records, takes a picture, and makes a packet with the parts ticked; a saved packet opens and can be deleted', async () => {
    show();
    await waitFor(() => screen.getByTestId('proof-make'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('proof-record'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/proof-packet/record' && (c.body as { on: boolean }).on === true)).toBe(true), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('proof-picture'));
    await waitFor(() => screen.getByText(/Picture taken\. Not taken: the page has \(or may have\) a password field\./), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('proof-inc-recording'));
    fireEvent.click(screen.getByTestId('proof-make'));
    await waitFor(() => screen.getByTestId('proof-packets'), { timeout: 3000 });
    expect(screen.getByText(/The recording was still running: it was stopped/)).toBeTruthy();
    expect(calls.find((c) => c.url === '/api/proof-packet' && c.method === 'POST')?.body).toEqual({ session: 'S1', include: { tests: true, changes: true, pictures: true, recording: false } });
    expect(screen.getByText('Open').getAttribute('href')).toBe('/api/proof-packet/files/1700000000000-abcdef01/index.html');
    fireEvent.click(screen.getByTestId('proof-delete-1700000000000-abcdef01'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === '/api/proof-packet/1700000000000-abcdef01')).toBe(true), { timeout: 3000 });
  });

  it('keeps the recording line live: the count moves, and a recorder that stopped at its limit says so without Reload', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let rec: Preview['recording'] = { on: true, frames: 0 };
      const base = fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>;
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => url.startsWith('/api/proof-packet?') ? json({ preview: { ...PREVIEW, recording: rec }, packets }) : base(url, init)));
      show();
      await waitFor(() => expect(screen.getByTestId('proof-recording').textContent).toMatch(/0 frames so far/), { timeout: 3000 });
      rec = { on: true, frames: 12 };
      vi.advanceTimersByTime(5000);
      await waitFor(() => expect(screen.getByTestId('proof-recording').textContent).toMatch(/12 frames so far/), { timeout: 3000 });
      rec = { on: false, frames: 300, full: 'The recording reached its limit and stopped.' };
      vi.advanceTimersByTime(5000);
      await waitFor(() => expect(screen.getByTestId('proof-recording').textContent).toMatch(/reached its limit/), { timeout: 3000 });
      expect(screen.getByTestId('proof-record').textContent).toBe('Record the Browser window');
    } finally { vi.useRealTimers(); }
  });

  it('the button is not drawn for a session on another box', () => {
    render(createElement(ProofButton, { session: { ...session, host: 'otherbox' } as SessionView }));
    expect(screen.queryByTestId('proof-open')).toBeNull();
  });
});
