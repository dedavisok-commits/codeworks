import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import RetentionCard, { DEFAULTS, periodsOf, type Plan } from './RetentionCard';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import { useApp } from '../../store/app';
import { scan } from '../../test/a11y/scan';

// Data and retention's card. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/retention/RetentionCard.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const PLAN: Plan = {
  project: { name: 'demo', path: '/srv/p/demo' }, blocked: [],
  records: [{ id: 'core:events', label: 'Activity events', count: 12 }, { id: 'feature:fleet-search:x', label: 'Search index (fleet-search)' }],
  folder: { path: '/srv/p/demo', partial: false, files: 3, bytes: 2048, git: { repo: true, unread: false, uncommitted: 1, unpushed: 2, remotes: 0 } },
  notRemoved: ["Claude Code's own records of the conversations (its transcripts)."], token: 'tok',
};
let calls: Array<{ url: string; body?: unknown }> = [];
let plan: unknown = PLAN;
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  plan = PLAN;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.startsWith('/api/retention/erase-preview')) return json(plan);
    if (url === '/api/retention/erase') return json({ removed: [{ id: 'core:events', label: 'Activity events', count: 12 }], failed: [], folder: { path: '/srv/p/demo', removed: false, note: "CodeWorks doesn't remove project folders yet: remove it yourself." }, notRemoved: [] });
    return json({});
  }));
  useApp.setState({ projects: [{ name: 'demo', path: '/srv/p/demo', root: '/srv/p' }] as never, loadProjects: async () => {} } as never);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('slot and values', () => {
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'retention', title: 'Data and retention', description: '', group: 'serv', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'settings.card')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'settings.card')).toHaveLength(0);
  });
  it('periodsOf: odd values take their defaults', () => {
    expect(periodsOf(undefined)).toEqual(DEFAULTS);
    expect(periodsOf({ eventsDays: 90, clipboardKeep: 0, restoreHours: 'x' })).toEqual({ ...DEFAULTS, eventsDays: 90 });
  });
});

describe.skipIf(!reactDevBuild)('RetentionCard', () => {
  const type = (id: string, v: string) => { const el = screen.getByTestId(id); fireEvent.change(el.querySelector('input') ?? el, { target: { value: v } }); };

  it('saves the periods, and warns when one gets shorter', async () => {
    const save = vi.fn(async () => null);
    render(createElement(RetentionCard, { value: { ...DEFAULTS }, save }));
    type('retention-eventsDays', '7');
    expect(screen.getByTestId('retention-shorter').textContent).toMatch(/Shorter than now: activity events/);
    expect(screen.queryByTestId('retention-restore-short')).toBeNull();
    type('retention-restoreHours', '24');
    expect(screen.getByTestId('retention-restore-short').textContent).toMatch(/under 48 hours/);
    type('retention-restoreHours', '48');
    fireEvent.click(screen.getByTestId('retention-save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ ...DEFAULTS, eventsDays: 7 }));
    type('retention-eventsDays', '0');
    expect((screen.getByTestId('retention-save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows what goes first and the folder it keeps, and needs the typed name', async () => {
    render(createElement(RetentionCard, { value: {}, save: async () => null }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Project to delete' }));
    fireEvent.click(await screen.findByRole('option', { name: 'demo' }));
    fireEvent.click(screen.getByTestId('retention-preview'));
    await waitFor(() => screen.getByTestId('retention-plan'));
    expect(screen.getByTestId('retention-plan').textContent).toMatch(/Activity events: 12/);
    expect(screen.getByTestId('retention-folder').textContent).toMatch(/holds 3 files, 2 KB\. Git: 1 changes not committed, 2 commits on no remote \(it has no remote/);
    expect(screen.getByTestId('retention-folder-note').textContent).toBe("CodeWorks doesn't remove project folders yet: remove it yourself.");
    expect((screen.getByTestId('retention-folder-path').querySelector('input') ?? screen.getByTestId('retention-folder-path') as HTMLInputElement).getAttribute('value')).toBe('/srv/p/demo');
    expect(screen.queryByTestId('retention-with-folder')).toBeNull();
    const erase = () => screen.getByTestId('retention-erase') as HTMLButtonElement;
    expect(erase().disabled).toBe(true);
    type('retention-confirm', 'demo');
    expect(erase().disabled).toBe(false);
    expect(await scan(document.body)).toEqual([]);
    fireEvent.click(erase());
    await waitFor(() => screen.getByTestId('retention-result'));
    expect(calls.find((c) => c.url === '/api/retention/erase')?.body).toEqual({ project: '/srv/p/demo', token: 'tok', confirm: 'demo' });
    expect(screen.getByTestId('retention-result').textContent).toMatch(/Activity events: 12.*The folder \/srv\/p\/demo is kept\. CodeWorks doesn't remove project folders yet/);
  });

  it("says when the git state couldn't be read, and when the size is only a part", async () => {
    plan = { ...PLAN, folder: { path: '/srv/p/demo', partial: true, files: 9, bytes: 10, git: { repo: true, unread: true } } };
    render(createElement(RetentionCard, { value: {}, save: async () => null }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Project to delete' }));
    fireEvent.click(await screen.findByRole('option', { name: 'demo' }));
    fireEvent.click(screen.getByTestId('retention-preview'));
    await waitFor(() => screen.getByTestId('retention-folder'));
    expect(screen.getByTestId('retention-folder').textContent).toMatch(/at least 9 files.*only part of it could be counted.*git state couldn't be read/);
  });

  it('a blocked plan cannot be confirmed, and a partial answer never throws', async () => {
    plan = { blocked: ['A session is running in this project (alpha). End it first.'] };
    render(createElement(RetentionCard, { value: {}, save: async () => null }));
    fireEvent.click(screen.getByRole('combobox', { name: 'Project to delete' }));
    fireEvent.click(await screen.findByRole('option', { name: 'demo' }));
    fireEvent.click(screen.getByTestId('retention-preview'));
    await waitFor(() => screen.getByText(/End it first/));
    expect((screen.getByTestId('retention-erase') as HTMLButtonElement).disabled).toBe(true);
  });
});
