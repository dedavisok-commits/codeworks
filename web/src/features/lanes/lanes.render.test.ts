import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { SessionView } from '../../lib/types';
import type { FeatureInfo } from '../types';
import { pickEntries } from '../Slot';
import { feature } from './index';
import CopySite, { type LanesAnswer } from './CopySite';
import SiteButton from './SiteButton';

// Own site per copy, drawn: the slots only while on; the Copy site tab (make with a database, the login box at home, the
// card, the .env list by name, the copy-in, Take away asking for the typed name, sites whose copy is gone); the Preview
// button only for a copy with a site; and nothing breaks on a partial answer.
//   cd web && NODE_ENV=test npx vitest run src/features/lanes

const P = '/srv/p/shop';
const C1 = '/srv/copies/k/copy-1';
const C2 = '/srv/copies/k/copy-2';
const own = { name: 'copy-1', path: C1, project: P, branch: 'cw/copy-1', base: 'a'.repeat(40) };
const session = { id: 'S1', tmux: 'cw-shop-2', cwd: C1, ownCopy: own } as unknown as SessionView;
const lane = { copy: C1, name: 'copy-1', project: P, port: 7800, at: 1, listening: true, database: { id: 'shop', source: 'shop', name: 'cw_lane_abc_copy_1', structureOnly: false, state: 'ready' as const, notes: [] } };
const answer = (over: Partial<LanesAnswer> = {}): LanesAnswer => ({
  project: P, clean: false, login: { user: 'lanes' }, loginTarget: '`cw\\_lane\\_abc\\_%`.*', databases: [{ id: 'shop', database: 'shop', readWith: 'restore' }],
  copies: [{ copy: C1, name: 'copy-1', branch: 'cw/copy-1', lane }, { copy: C2, name: 'copy-2', branch: 'cw/copy-2', lane: null }],
  gone: [], settings: { portFrom: 7800, portTo: 7899, maxDbMb: 1024, maxLanes: 10 }, ...over,
});
let calls: Array<{ url: string; method: string; body: unknown }> = [];
let answers: Record<string, unknown> = {};
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  answers = {
    '/api/lanes': answer(),
    '/api/lanes/env': { copy: C1, lane: lane.database.name, files: [{ file: '.env', bytes: 40, inProject: true, inCopy: false, namesDatabase: true, keys: ['DB_DATABASE', 'DB_PASSWORD'] }] },
    '/api/lanes/make': { lane: { ...lane, copy: C2, name: 'copy-2', port: 7801 } },
    '/api/lanes/env-post': { env: [{ file: '.env', copied: true, keys: [{ key: 'DB_DATABASE', from: 'shop', to: 'cw_lane_abc_copy_1' }] }] },
    '/api/lanes/take-away': { kept: '/keep/x.sql.gz' },
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const key = url.split('?')[0] + (method === 'POST' && url.startsWith('/api/lanes/env') ? '-post' : '');
    const a = answers[key];
    return a instanceof Response ? a : json(a ?? {});
  }));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('slots', () => {
  it('are drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'lanes', title: 'Own site per copy', description: '', group: 'eng', edition: 'both', on, switchable: true });
    for (const slot of ['changes.tab', 'preview.button'] as const) {
      expect(pickEntries([feature], [info(true)], slot)).toHaveLength(1);
      expect(pickEntries([feature], [info(false)], slot)).toHaveLength(0);
    }
  });
});

describe('the Copy site tab', () => {
  it('shows a copy\'s site, its database and the .env files by name only', async () => {
    render(createElement(CopySite, { cwd: C1, session }));
    expect((await screen.findByTestId('lanes-card')).textContent).toContain('7800');
    expect((screen.getByTestId('lanes-card')).textContent).toContain('cw_lane_abc_copy_1');
    expect((await screen.findByTestId('lanes-env')).textContent).toContain('.env');
    expect((screen.getByTestId('lanes-env')).textContent).toContain('names a database');
    fireEvent.click(screen.getByTestId('lanes-env-go'));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/lanes/env')).toBe(true));
    expect((await screen.findByRole('status')).textContent).toContain('DB_DATABASE shop → cw_lane_abc_copy_1');
  });

  it('gives a copy without a site its own, with the database picked', async () => {
    render(createElement(CopySite, { cwd: C1, session }));
    fireEvent.change(await screen.findByTestId('lanes-pick'), { target: { value: C2 } });
    // No copy database ready: the button says the files naming a database stay out.
    expect((await screen.findByTestId('lanes-env-go')).textContent).toContain('name no database');
    fireEvent.click(await screen.findByTestId('lanes-make-go'));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/lanes/make')?.body).toEqual({ copy: C2, database: 'shop', structureOnly: false }));
    expect((await screen.findByRole('status')).textContent).toContain('port 7801');
  });

  it('keeps None (the port only) picked when the tab reloads', async () => {
    answers['/api/lanes/make'] = json({ error: 'no' }, 409);
    render(createElement(CopySite, { cwd: C1, session }));
    fireEvent.change(await screen.findByTestId('lanes-pick'), { target: { value: C2 } });
    fireEvent.change(await screen.findByTestId('lanes-db'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /Refresh/ }));
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith('/api/lanes?')).length).toBeGreaterThan(1));
    expect((screen.getByTestId('lanes-db') as HTMLSelectElement).value).toBe('');
    // A failed press reloads too, and the next press still asks for no database.
    fireEvent.click(screen.getByTestId('lanes-make-go'));
    await screen.findByRole('status');
    expect((screen.getByTestId('lanes-db') as HTMLSelectElement).value).toBe('');
    answers['/api/lanes/make'] = { lane: { ...lane, copy: C2, name: 'copy-2', port: 7801 } };
    fireEvent.click(screen.getByTestId('lanes-make-go'));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/lanes/make').at(-1)?.body).toEqual({ copy: C2, database: null, structureOnly: false }));
  });

  it('says when a site\'s project folder is gone', async () => {
    answers['/api/lanes'] = answer({ gone: [{ copy: '/gone/copy-4', name: 'copy-4', project: '/srv/p/old', port: 7803, at: 1, projectGone: true }] });
    render(createElement(CopySite, { cwd: C1, session }));
    expect((await screen.findByTestId('lanes-gone')).textContent).toContain('/srv/p/old');
  });

  it('Take away of a site whose project folder is gone says no last copy of its database can be kept', async () => {
    const db = { id: 'shop', source: 'shop', name: 'cw_lane_old_copy_5', structureOnly: false, state: 'ready' as const, notes: [], at: 1 };
    answers['/api/lanes'] = answer({ gone: [{ copy: '/gone/copy-5', name: 'copy-5', project: '/srv/p/old', port: 7804, at: 1, projectGone: true, database: db }] });
    const ask = vi.spyOn(window, 'prompt').mockReturnValue(null);
    render(createElement(CopySite, { cwd: C1, session }));
    await screen.findByTestId('lanes-gone');
    fireEvent.click(screen.getAllByTestId('lanes-take-away').at(-1)!);
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(ask.mock.calls[0][0]).toMatch(/no last copy can be made: its database cw_lane_old_copy_5 is dropped with none kept/);
    // Typed: it goes in one step, with no last copy, as the question said.
    ask.mockReturnValue('cw_lane_old_copy_5');
    fireEvent.click(screen.getAllByTestId('lanes-take-away').at(-1)!);
    await waitFor(() => expect(calls.find((c) => c.url === '/api/lanes/take-away')?.body).toEqual({ copy: '/gone/copy-5', confirm: 'cw_lane_old_copy_5', withoutCopy: true }));
  });

  it('asks for the copy-database login at home before a database can be copied', async () => {
    answers['/api/lanes'] = answer({ login: null });
    render(createElement(CopySite, { cwd: C1, session }));
    fireEvent.change(await screen.findByTestId('lanes-pick'), { target: { value: C2 } });
    expect((await screen.findByTestId('lanes-login')).textContent).toContain('cw\\_lane\\_abc');
    expect((screen.getByTestId('lanes-make-go') as HTMLButtonElement).disabled).toBe(true);
  });

  it('takes a site away only with the typed name, and lists sites whose copy is gone', async () => {
    answers['/api/lanes'] = answer({ gone: [{ copy: '/gone/copy-3', name: 'copy-3', project: P, port: 7802, at: 1 }] });
    const ask = vi.spyOn(window, 'prompt').mockReturnValue(null);
    render(createElement(CopySite, { cwd: C1, session }));
    expect((await screen.findByTestId('lanes-gone')).textContent).toContain('copy-3');
    fireEvent.click(screen.getAllByTestId('lanes-take-away')[0]);
    await waitFor(() => expect(ask).toHaveBeenCalled());
    expect(calls.some((c) => c.url === '/api/lanes/take-away')).toBe(false);
    ask.mockReturnValue('cw_lane_abc_copy_1');
    fireEvent.click(screen.getAllByTestId('lanes-take-away')[0]);
    await waitFor(() => expect(calls.find((c) => c.url === '/api/lanes/take-away')?.body).toEqual({ copy: C1, confirm: 'cw_lane_abc_copy_1' }));
  });

  it('offers to drop a database too big for a last copy without one, only on a second yes', async () => {
    vi.spyOn(window, 'prompt').mockReturnValue('cw_lane_abc_copy_1');
    const yes = vi.spyOn(window, 'confirm').mockReturnValue(false);
    let first = true;
    answers['/api/lanes/take-away'] = undefined;
    const prev = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/lanes/take-away') {
        calls.push({ url, method: 'POST', body: JSON.parse(String(init?.body)) });
        if (first) { first = false; return json({ error: 'cw_lane_abc_copy_1 is over 20480 MB before compression, too big to keep a last copy of, so nothing was dropped.' }, 413); }
        return json({ kept: null });
      }
      return prev(url, init);
    }));
    render(createElement(CopySite, { cwd: C1, session }));
    fireEvent.click((await screen.findAllByTestId('lanes-take-away'))[0]);
    await waitFor(() => expect(yes).toHaveBeenCalled());
    // A no: nothing more is sent, and the refusal shows.
    expect(calls.filter((c) => c.url === '/api/lanes/take-away')).toHaveLength(1);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('too big to keep a last copy'));
    first = true;
    yes.mockReturnValue(true);
    fireEvent.click(screen.getAllByTestId('lanes-take-away')[0]);
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/lanes/take-away')).toHaveLength(3));
    expect(calls.filter((c) => c.url === '/api/lanes/take-away')[2].body).toEqual({ copy: C1, confirm: 'cw_lane_abc_copy_1', withoutCopy: true });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('without a last copy'));
  });

  it('draws on a partial or failed answer without throwing', async () => {
    answers['/api/lanes'] = { project: P };
    answers['/api/lanes/env'] = {};
    render(createElement(CopySite, { cwd: P, session: { id: 'S2', cwd: P } as unknown as SessionView }));
    expect(await screen.findByTestId('lanes-none')).toBeTruthy();
    cleanup();
    answers['/api/lanes'] = json({ error: 'nope' }, 500);
    render(createElement(CopySite, { cwd: P, session: { id: 'S2', cwd: P } as unknown as SessionView }));
    expect(await screen.findByRole('status')).toBeTruthy();
  });
});

describe('the Preview button', () => {
  it('shows for a copy with a site, and not for a session outside a copy', async () => {
    render(createElement(SiteButton, { session, url: '' }));
    expect((await screen.findByTestId('lanes-preview')).textContent).toContain('7800');
    cleanup();
    render(createElement(SiteButton, { session: { id: 'S2', cwd: P } as unknown as SessionView, url: '' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('lanes-preview')).toBeNull();
  });
});
