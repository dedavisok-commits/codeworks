import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import FleetSearchCard, { type Answer } from './FleetSearchCard';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import { scan } from '../../test/a11y/scan';

// Home's "What Claude did" card. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/fleet-search/FleetSearchCard.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const FULL: Answer = {
  hits: [{ eventId: 7, at: Date.now() - 60_000, session: 'S1', sessionName: 'cw-demo-1', project: '/srv/p/demo', folder: '/srv/p/demo', kind: 'command', tool: 'Bash', label: 'Running: mysqldump shop', failed: false }],
  hidden: 2, more: false, days: 30, indexing: { indexedTo: 10, latest: 175, toGo: 65 },
};
let calls: string[] = [];
let answer: unknown = FULL;
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  answer = FULL;
  // The error bar (Fluent's MessageBar) watches its own size; jsdom has no ResizeObserver.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(url); return json(answer); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('slot', () => {
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'fleet-search', title: 'Fleet search', description: '', group: 'sess', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'home.card')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'home.card')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('FleetSearchCard', () => {
  const searchFor = async (words: string) => {
    fireEvent.change(screen.getByTestId('fleet-search-q').querySelector('input') ?? screen.getByTestId('fleet-search-q'), { target: { value: words } });
    fireEvent.click(screen.getByTestId('fleet-search-go'));
  };

  it('searches and lists each step with its session, project and time, the hidden count and the indexing still to do', async () => {
    render(createElement(FleetSearchCard));
    await searchFor('mysqldump');
    await waitFor(() => screen.getByTestId('fleet-hit-7'));
    expect(calls[0]).toBe('/api/fleet-search?q=mysqldump');
    expect(screen.getByTestId('fleet-hit-7').textContent).toMatch(/Running: mysqldump shop.*cw-demo-1 · demo/);
    expect(screen.getByTestId('fleet-search-count').textContent).toBe('1 step found · 2 more in hidden sessions · still reading older steps (65 to go)');
    expect(await scan(document.body)).toEqual([]);
  });

  it('says to narrow the search when there are more matches than shown, even with none shown, and hides a small backlog', async () => {
    answer = { hits: [], hidden: 0, more: true, days: 30, indexing: { indexedTo: 10, latest: 400, toGo: 40 } };
    render(createElement(FleetSearchCard));
    await searchFor('platypus');
    await waitFor(() => screen.getByTestId('fleet-search-count'));
    expect(screen.getByTestId('fleet-search-count').textContent).toBe('Nothing found · more matches than shown: narrow the search');
  });

  it('asks for three characters before calling', async () => {
    render(createElement(FleetSearchCard));
    await searchFor('ab');
    await waitFor(() => screen.getByText('Type at least 3 characters to search.'));
    expect(calls).toEqual([]);
  });

  it('never throws on a partial or empty answer', async () => {
    answer = {};
    render(createElement(FleetSearchCard));
    await searchFor('anything');
    await waitFor(() => screen.getByTestId('fleet-search-count'));
    expect(screen.getByTestId('fleet-search-count').textContent).toBe('Nothing found');
  });
});
