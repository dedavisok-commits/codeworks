import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import KeysTab from './KeysTab';
import { cleanCards, rotation, rotateWords, today, type KeyCard } from './keyRing';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { scan } from '../../test/a11y/scan';

// The Dev Console's Keys tab. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/key-ring/KeysTab.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const card = (x: Partial<KeyCard> = {}): KeyCard => ({
  id: 'r1', jobId: 'k3', sessionId: 'S1', name: 'Maps API key', kind: 'api-key', site: 'Google Cloud Console', consoleProject: 'my-app', where: '/srv/p/demo/.env (MAPS_KEY)',
  can: 'Calls the Maps API from the site only', rotateBy: '2027-05-01', rotateWhy: 'Provider advises 90 days', rotateBySetBy: 'helper', state: 'active', createdAt: Date.now() - 60_000, ...x,
});

describe('the cards and their days', () => {
  it('reads the list field by field and drops what is broken', () => {
    const good = card();
    expect(cleanCards({ cards: [good, { ...good, id: 7 }, { ...good, kind: 'password' }, { ...good, state: 'lost' }, null] })).toEqual([good]);
    expect(cleanCards({ cards: [{ ...good, rotateBy: 'soon' }] })[0]).toMatchObject({ rotateBy: null, rotateWhy: '', rotateBySetBy: null });
    expect(cleanCards(null)).toEqual([]);
    expect(cleanCards({ cards: 'x' })).toEqual([]);
  });
  it('marks a key in use past, due soon, fine or unset; a rotated or deleted key is never due', () => {
    expect(rotation({ rotateBy: '2026-11-01', state: 'active' }, '2026-11-02')).toBe('past');
    expect(rotation({ rotateBy: '2026-11-02', state: 'active' }, '2026-11-02')).toBe('soon');
    expect(rotation({ rotateBy: '2026-12-02', state: 'active' }, '2026-11-02')).toBe('soon');
    expect(rotation({ rotateBy: '2026-12-03', state: 'active' }, '2026-11-02')).toBe('ok');
    expect(rotation({ rotateBy: null, state: 'active' }, '2026-11-02')).toBe('unset');
    expect(rotation({ rotateBy: '2020-01-01', state: 'rotated' }, '2026-11-02')).toBe('done');
    expect(today(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
  it('says the rotate-by day in plain words: who set it, why, and "not set" when there is none', () => {
    expect(rotateWords(card(), '2026-11-02')).toBe("Rotate by: 2027-05-01 (the helper's reason: Provider advises 90 days)");
    expect(rotateWords(card({ rotateWhy: '' }), '2026-11-02')).toBe('Rotate by: 2027-05-01 (set by the helper)');
    expect(rotateWords(card({ rotateBySetBy: 'owner', rotateBy: '2026-10-01' }), '2026-11-02')).toBe('Rotate by: 2026-10-01 (set by you) · past its rotate-by day');
    expect(rotateWords(card({ rotateBy: null }), '2026-11-02')).toBe('Rotate by: not set');
  });
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'key-ring', title: 'Key ring', description: '', group: 'safety', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'devconsole.tab')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'devconsole.tab')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('KeysTab', () => {
  let cards: KeyCard[] = [];
  let calls: Array<{ url: string; method: string; body?: string }> = [];
  let refuse = '';
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  beforeEach(() => {
    calls = [];
    refuse = '';
    cards = [card(), card({ id: 'r2', name: 'Upload key', kind: 'signing-key', rotateBy: '2020-01-01', rotateWhy: '', rotateBySetBy: 'owner', createdAt: Date.now() - 120_000 })];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
      if (refuse) return json({ error: refuse }, 403);
      if (url === '/api/key-ring/list') return json({ project: '/srv/p/demo', cards });
      if (url === '/api/key-ring/edit') return json({ card: cards[0] });
      return json({});
    }));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  const session = { id: 'S1', cwd: '/srv/p/demo' } as unknown as SessionView;
  const show = () => render(createElement(KeysTab, { session, project: '/srv/p/demo' }));

  it('lists the keys with where each is kept and what it can do, marks the overdue one, and asks with a POST', async () => {
    show();
    await waitFor(() => screen.getByTestId('key-r1'));
    expect(screen.getByTestId('keyring-what').textContent).toMatch(/^Recorded by console jobs only/);
    expect(screen.getByTestId('key-r1').textContent).toMatch(/Maps API key · API key · In use.*Google Cloud Console · my-app.*Kept in: \/srv\/p\/demo\/\.env \(MAPS_KEY\).*Can: Calls the Maps API.*by console job k3/);
    expect(screen.getByTestId('key-r2').getAttribute('data-rotation')).toBe('past');
    expect(screen.getByTestId('keyring-past').textContent).toBe('1 key is past its rotate-by day.');
    const list = calls.find((c) => c.url === '/api/key-ring/list')!;
    expect(list.method).toBe('POST');
    expect(JSON.parse(list.body!)).toEqual({ project: '/srv/p/demo' });
    expect(await scan(document.body)).toEqual([]);
  });

  it("sends the owner's edits: a new day, and Mark rotated", async () => {
    show();
    await waitFor(() => screen.getByTestId('key-r1'));
    fireEvent.change(screen.getByLabelText('Rotate-by day for Maps API key'), { target: { value: '2026-12-24' } });
    fireEvent.click(screen.getByTestId('key-r1-save-date'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/key-ring/edit')).toBe(true));
    expect(JSON.parse(calls.find((c) => c.url === '/api/key-ring/edit')!.body!)).toEqual({ project: '/srv/p/demo', card: 'r1', rotateBy: '2026-12-24' });
    await waitFor(() => expect((screen.getByTestId('key-r1-rotated') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('key-r1-rotated'));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/key-ring/edit')).toHaveLength(2));
    expect(JSON.parse(calls.filter((c) => c.url === '/api/key-ring/edit')[1].body!)).toEqual({ project: '/srv/p/demo', card: 'r1', state: 'rotated' });
  });

  it('says plainly when there are no keys, and shows a refusal', async () => {
    cards = [];
    show();
    await waitFor(() => screen.getByTestId('keyring-empty'));
    cleanup();
    refuse = 'Only you can see or change the Key ring, from the Dev Console\'s Keys tab.';
    show();
    await waitFor(() => screen.getByTestId('keyring-error'));
    expect(screen.getByTestId('keyring-error').textContent).toMatch(/^Only you can see or change the Key ring/);
  });
});
