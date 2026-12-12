import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import FinishedWork from './FinishedWork';
import HomeCard from './HomeCard';
import { cleanList, type FinishedCard } from './useFinished';
import { age, PARK_CHOICES } from './text';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import { GROUPS } from '../../win/groups';
import { VIEWS } from '../../win/viewKinds';
import { scan } from '../../test/a11y/scan';
import { deriveNeeds } from '../../panels/NeedsYou/logic';
import type { SessionView } from '../../lib/types';

// The Finished work window. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/finished-work/FinishedWork.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const NOW = Date.now();
const CARD: FinishedCard = {
  id: 1, lastEvent: 7, sessionId: 'S1', label: 'cw-alpha-1', project: 'alpha', projectPath: '/srv/p/alpha', copy: null, status: 'open', parkedUntil: null,
  firstAt: NOW - 5 * 3_600_000, lastAt: NOW - 3_600_000, note: '', reviewedAt: null, session: { live: true, status: 'idle', cwd: '/srv/p/alpha', tmux: 'cw-alpha-1' },
  facts: { asked: 'Add the cart page.', reply: 'Done.', files: [{ path: 'src/cart.ts', edits: 2, at: NOW }], fileCount: 1, commits: [], turns: 2, lastEditAt: NOW, lastCheckAt: null, failedChecks: [] },
  line: '1 file changed, 2 turns', notVerified: ['No test or build ran in this job.'], uncommitted: 1,
};
let cards: FinishedCard[] = [];
let calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
let landReply: Record<string, unknown> = { landed: true };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  cards = [CARD];
  landReply = { landed: true };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    if (url === '/api/finished-work') return json({ now: NOW, debt: cards.length, oldest: cards[0]?.firstAt ?? null, cards, reviewed: [] });
    if (url === '/api/finished-work/count') return json({ count: cards.length, oldest: cards[0]?.firstAt ?? null, rows: cards.map((c) => ({ id: c.id, label: c.label, project: c.project, line: c.line, firstAt: c.firstAt, notVerified: c.notVerified.length })) });
    if (url === '/api/finished-work/land') { if (landReply.landed) cards = []; return json(landReply); }
    if (url === '/api/finished-work/send-back') { cards = []; return json({ sent: true, live: true }); }
    if (url === '/api/finished-work/park') { cards = []; return json({ parked: true }); }
    return json({ ok: true });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('feature, window list, the old rows', () => {
  it('draws its Home card and top bar count only while on, and brings its window', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'finished-work', title: 'Finished-work queue', description: '', group: 'sess', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'topbar.item')).toHaveLength(1);
    expect(pickEntries([feature], [info(true)], 'home.card')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'home.card')).toHaveLength(0);
    expect(Object.keys(feature.views ?? {})).toEqual(['finished']);
    expect(VIEWS.finished).toMatchObject({ label: 'Finished work', feature: 'finished-work' });
    expect(GROUPS.find((g) => g.key === 'inbox')?.kinds).toContain('finished');
  });
  it('Needs you no longer lists a session for 30 minutes after it finished a turn', () => {
    const s = { id: 'i', project: 'p', cwd: '/x', status: 'idle', since: NOW, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: NOW, source: 'codeworks' } as unknown as SessionView;
    const stop = { id: 1, ts: NOW - 1000, session_id: 'i', project: 'p', agent: 'main', kind: 'stop', summary: '', payload: {} };
    expect(deriveNeeds([s], [stop], new Set(), NOW)).toEqual([]);
  });
  it('a bad reply shows nothing, and ages are in whole units', () => {
    expect(cleanList(null)).toMatchObject({ debt: 0, cards: [] });
    expect(cleanList({ cards: [{ id: 'x' }, CARD] }).cards).toHaveLength(1);
    expect(age(NOW - 30_000, NOW)).toBe('just now');
    expect(age(NOW - 12 * 60_000, NOW)).toBe('12 min');
    expect(age(NOW - 5 * 3_600_000, NOW)).toBe('5 h');
    expect(age(NOW - 4 * 86_400_000, NOW)).toBe('4 days');
    expect(PARK_CHOICES.length).toBeGreaterThan(2);
  });
});

describe.skipIf(!reactDevBuild)('FinishedWork', () => {
  const show = () => render(createElement(FinishedWork));

  it('shows the card with what was asked, what changed and what could not be seen verified; no accessibility problems', async () => {
    show();
    await waitFor(() => screen.getByTestId('finished-card'), { timeout: 3000 });
    expect(screen.getByTestId('finished-debt').textContent).toMatch(/1 waiting for a look, oldest 5 h/);
    expect(screen.getByTestId('finished-card').textContent).toContain('Add the cart page.');
    expect(screen.getByTestId('finished-notverified').textContent).toContain('No test or build ran in this job.');
    expect(await scan(document.body)).toEqual([]);
  });

  it('a card finished under a minute ago says "Finished just now", never "just now ago"', async () => {
    cards = [{ ...CARD, firstAt: Date.now() - 20_000, lastAt: Date.now() - 10_000 }];
    show();
    await waitFor(() => screen.getByTestId('finished-card'), { timeout: 3000 });
    const text = screen.getByTestId('finished-card').textContent ?? '';
    expect(text).toContain('Finished just now, waiting under a minute');
    expect(text).not.toMatch(/just now ago|waiting just now/);
  });

  it('Land with files not committed offers to ask Claude to commit, or to land anyway', async () => {
    landReply = { landed: false, uncommitted: 3 };
    show();
    await waitFor(() => screen.getByTestId('finished-land'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('finished-land'));
    await waitFor(() => screen.getByTestId('finished-ask-commit'), { timeout: 3000 });
    expect(screen.getByText(/3 changed files are not committed yet/)).toBeTruthy();
    landReply = { landed: true };
    fireEvent.click(screen.getByTestId('finished-land-anyway'));
    await waitFor(() => expect(screen.queryByTestId('finished-card')).toBeNull(), { timeout: 3000 });
    expect(calls.filter((c) => c.url === '/api/finished-work/land').map((c) => c.body)).toEqual([{ id: 1, lastEvent: 7, anyway: false }, { id: 1, lastEvent: 7, anyway: true }]);
  });

  it('a clash is said plainly and the card stays', async () => {
    landReply = { landed: false, conflict: ['app.js'], into: 'main' };
    show();
    await waitFor(() => screen.getByTestId('finished-land'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('finished-land'));
    await waitFor(() => screen.getByText(/clashed in app\.js and was undone/), { timeout: 3000 });
    expect(screen.getByTestId('finished-card')).toBeTruthy();
  });

  it('Send back sends the typed note; Park sends a date in the future', async () => {
    show();
    await waitFor(() => screen.getByTestId('finished-send'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('finished-send'));
    expect((screen.getByTestId('finished-send-go') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId('finished-note'), { target: { value: 'Also add a test.' } });
    fireEvent.click(screen.getByTestId('finished-send-go'));
    await waitFor(() => expect(screen.queryByTestId('finished-card')).toBeNull(), { timeout: 3000 });
    expect(calls.find((c) => c.url === '/api/finished-work/send-back')?.body).toEqual({ id: 1, lastEvent: 7, note: 'Also add a test.' });
    cards = [CARD];
    cleanup();
    show();
    await waitFor(() => screen.getByTestId('finished-park'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('finished-park'));
    fireEvent.click(screen.getByTestId('finished-park-go'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/finished-work/park')).toBe(true), { timeout: 3000 });
    expect(calls.find((c) => c.url === '/api/finished-work/park')?.body?.lastEvent).toBe(7);
    expect(Number(calls.find((c) => c.url === '/api/finished-work/park')?.body?.until)).toBeGreaterThan(Date.now());
  });

  it('Home\'s card shows the debt with the oldest job, and nothing when there is none', async () => {
    render(createElement(HomeCard));
    await waitFor(() => screen.getByTestId('finished-home'), { timeout: 3000 });
    expect(screen.getByTestId('finished-home-debt').textContent).toBe('1 finished job not looked at yet');
    expect(screen.getByTestId('finished-home-row').textContent).toContain('cw-alpha-1 in alpha');
    expect(await scan(document.body)).toEqual([]);
    cleanup();
    cards = [];
    render(createElement(HomeCard));
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByTestId('finished-home')).toBeNull();
  });
});
