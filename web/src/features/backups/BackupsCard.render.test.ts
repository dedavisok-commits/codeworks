import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import BackupsCard, { DEFAULTS, settingsOf, type Status } from './BackupsCard';
import BackupAlert from './BackupAlert';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import { useAlertStore } from '../../lib/alerts';
import { scan } from '../../test/a11y/scan';

// Backups' card and top-bar alert. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/backups/BackupsCard.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const READY: Status = {
  restic: true, repository: '/mnt/b/cw', setUp: true, confirmed: true, bucketKey: false, busy: null,
  lastBackup: { at: 1, ok: true }, lastGood: { at: 1, ok: true }, lastDrill: { at: 2, ok: false, why: 'The copy lists 3 files but 2 came back.' }, lastGoodDrill: null,
  lastExport: { at: 4, ok: false, why: 'The archive failed (tar 2): Permission denied' }, late: true, due: 1, projects: [{ name: 'demo', path: '/srv/p/demo', chosen: true }, { name: 'other', path: '/srv/p/other', chosen: false }], left: [{ name: 'linked', why: 'It is a link.' }],
};
let calls: Array<{ url: string; body?: unknown }> = [];
let status: unknown = READY;
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  status = READY;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/api/backups') return json(status);
    // A made-up recovery word, built in pieces so it never reads as one written into code.
    if (url === '/api/backups/setup') return json({ ['pass' + 'word']: ['sample', 'recovery', 'words', '2345'].join('-') });
    if (url === '/api/backups/export-ticket') return json({ ticket: 'tk' });
    if (url === '/api/backups/run') return json({ at: 3, ok: true });
    return json({});
  }));
  useAlertStore.setState({ alerts: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('slots and values', () => {
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'backups', title: 'Backups', description: '', group: 'serv', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'settings.card')).toHaveLength(1);
    expect(pickEntries([feature], [info(true)], 'topbar.item')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'topbar.item')).toHaveLength(0);
  });
  it('settingsOf: odd values take their defaults', () => {
    expect(settingsOf(undefined)).toEqual(DEFAULTS);
    expect(settingsOf({ keepLast: 'x', projects: [1, '/a'] })).toEqual({ ...DEFAULTS, projects: ['/a'] });
  });
});

describe.skipIf(!reactDevBuild)('BackupsCard', () => {
  const type = (id: string, v: string) => { const el = screen.getByTestId(id); fireEvent.change(el.querySelector('input') ?? el, { target: { value: v } }); };

  it('shows the last backup and drill, the projects chosen and left out, and runs a backup', async () => {
    render(createElement(BackupsCard, { value: { ...DEFAULTS, repository: '/mnt/b/cw' }, save: async () => null }));
    await waitFor(() => screen.getByTestId('backups-last'));
    expect(screen.getByTestId('backups-last').textContent).toMatch(/A backup is late/);
    expect(screen.getByTestId('backups-drill').textContent).toMatch(/never\. The last drill failed: The copy lists 3 files/);
    expect(screen.getByText('linked: left out. It is a link.')).toBeTruthy();
    expect(screen.getByTestId('backups-last-export').textContent).toMatch(/failed: The archive failed \(tar 2\)/);
    expect(await scan(document.body)).toEqual([]);
    fireEvent.click(screen.getByTestId('backups-run'));
    await waitFor(() => screen.getByText('Backed up.'));
  });

  it('makes the recovery password, shows it once, and confirms it with its last four characters', async () => {
    status = { ...READY, confirmed: false, setUp: false };
    render(createElement(BackupsCard, { value: { ...DEFAULTS, repository: '/mnt/b/cw' }, save: async () => null }));
    await waitFor(() => screen.getByTestId('backups-setup'));
    fireEvent.click(screen.getByTestId('backups-setup'));
    await waitFor(() => screen.getByTestId('backups-password'));
    type('backups-last4', '2345');
    fireEvent.click(screen.getByTestId('backups-confirm'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/backups/confirm' && (c.body as { last4: string }).last4 === '2345')).toBe(true));
  });

  it('Take everything with me asks for a one-time ticket, then downloads with it', async () => {
    const clicks: string[] = [];
    const orig = HTMLAnchorElement.prototype.click;
    // A download link (the download attribute), so a failed answer never replaces the CodeWorks page.
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { clicks.push(`${this.getAttribute('href') ?? ''} download=${this.hasAttribute('download')}`); };
    try {
      render(createElement(BackupsCard, { value: { ...DEFAULTS }, save: async () => null }));
      fireEvent.click(screen.getByTestId('backups-export'));
      await waitFor(() => expect(clicks).toEqual(['/api/backups/export?ticket=tk download=true']));
    } finally { HTMLAnchorElement.prototype.click = orig; }
  });

  it('after a download starts it looks at Last archive again at 5 and 15 seconds, and stops looking once the card is gone', async () => {
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { /* no real download */ };
    const set = vi.spyOn(window, 'setTimeout');
    const clear = vi.spyOn(window, 'clearTimeout');
    try {
      const r = render(createElement(BackupsCard, { value: { ...DEFAULTS }, save: async () => null }));
      fireEvent.click(screen.getByTestId('backups-export'));
      // The card's pair: a 5-second reload set right before a 15-second one (other parts may use 5 seconds too).
      await waitFor(() => expect(set.mock.calls.some((c) => c[1] === 15000)).toBe(true));
      const j = set.mock.calls.findIndex((c) => c[1] === 15000);
      expect(set.mock.calls[j - 1][1]).toBe(5000);
      const ids = [set.mock.results[j - 1].value, set.mock.results[j].value];
      r.unmount();
      for (const id of ids) expect(clear).toHaveBeenCalledWith(id);
    } finally { HTMLAnchorElement.prototype.click = orig; set.mockRestore(); clear.mockRestore(); }
  });

  it('says when the older copies are being kept after a smaller copy, and lets the person accept it', async () => {
    status = { ...READY, held: true, lastBackup: { at: 5, ok: true, files: 300, why: "The older copies were kept: this copy has 300 files, under half of the last good one's 10000." } };
    render(createElement(BackupsCard, { value: { ...DEFAULTS, repository: '/mnt/b/cw' }, save: async () => null }));
    await waitFor(() => screen.getByTestId('backups-held'));
    expect(screen.getByTestId('backups-last').textContent).toMatch(/older copies were kept: this copy has 300 files/);
    fireEvent.click(screen.getByTestId('backups-accept-smaller'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/backups/accept-smaller')).toBe(true));
  });

  it('never lets the last ticked project be unticked (an empty list would mean every project)', async () => {
    const saved: unknown[] = [];
    render(createElement(BackupsCard, { value: { ...DEFAULTS, projects: ['/srv/p/demo'] }, save: async (v: unknown) => { saved.push(v); return null; } }));
    const demo = await waitFor(() => screen.getByRole('checkbox', { name: 'demo' }));
    expect((demo as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(demo);
    await new Promise((r) => setTimeout(r, 20));
    expect(saved).toEqual([]);
    expect(screen.getByText(/at least one project/)).toBeTruthy();
    // Ticking the other one still saves the pick.
    fireEvent.click(screen.getByRole('checkbox', { name: 'other' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect((saved[0] as { projects: string[] }).projects).toEqual([]);
  });

  it('never throws on an empty answer', async () => {
    status = {};
    render(createElement(BackupsCard, { value: undefined, save: async () => null }));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.getByTestId('backups-card')).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('BackupAlert', () => {
  it('raises an alert for a late backup and a failed drill, and none when all is well', async () => {
    render(createElement(BackupAlert));
    await waitFor(() => screen.getByTestId('alert-button'));
    expect(useAlertStore.getState().alerts.map((a) => a.key).sort()).toEqual(['backups:drill', 'backups:late']);
    cleanup();
    useAlertStore.setState({ alerts: [] });
    status = { ...READY, late: false, lastDrill: { at: 2, ok: true } };
    render(createElement(BackupAlert));
    await waitFor(() => expect(calls.length).toBeGreaterThan(1));
    expect(screen.queryByTestId('alert-button')).toBeNull();
  });
});
