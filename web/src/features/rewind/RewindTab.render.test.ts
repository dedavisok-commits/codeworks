import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import RewindTab, { filesWord, messagePlace, ordinal, type Moment, type Rail } from './RewindTab';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { scan } from '../../test/a11y/scan';
import { setFeatures } from '../state';

// The Changes window's Rewind tab (the files part). Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/rewind/RewindTab.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const H = 3_600_000;
const NOW = Date.now();
const RAIL: Rail = {
  session: 'S1', folder: '/srv/p/demo', enabled: true, working: false, others: [], messages: 2, keepMs: 48 * H,
  moments: [
    { kind: 'commit', at: NOW - 1000, text: 'Add login', n: 2, hash: 'a'.repeat(40) },
    { kind: 'message', at: NOW - 2 * H, text: 'and fix the tests', n: 2, fromNewest: 1 },
    { kind: 'message', at: NOW - 3 * H, text: 'rewrite the login', n: 1, fromNewest: 2, point: { id: '111', at: NOW - 3 * H, changed: 2 } },
  ],
};
const session = { id: 'S1', cwd: '/srv/p/demo' } as unknown as SessionView;
let rail: Rail = RAIL;
let calls: Array<{ url: string; method: string; body?: string }> = [];
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  rail = RAIL;
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.startsWith('/api/rewind?')) return json(rail);
    if (url.startsWith('/api/restore/changes')) return json({ changes: [{ path: 'login.js', status: 'changed' }, { path: 'new.js', status: 'added-since' }] });
    if (url === '/api/rewind/fork') return json({ copy: { name: 'copy-3', path: '/c/copy-3', branch: 'cw/copy-3' }, tmux: 'cw-demo-7', sessionId: 'F1', files: { put: true, written: 4, failed: [], notInPoint: [] } });
    if (url === '/api/rewind/restore') return json({ restored: [{ path: 'login.js', action: 'written' }, { path: 'new.js', action: 'deleted' }], failed: [], undoId: '222' });
    return json({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('helpers', () => {
  it('says what is kept for a moment', () => {
    const m = (x: Partial<Moment>): Moment => ({ kind: 'message', at: NOW - H, text: '', n: 1, ...x });
    expect(filesWord(m({ point: { id: '1', at: NOW - 31 * H, changed: 3 } }), 48 * H, true, NOW)).toBe('Files: copy kept from 31 hours ago · 3 files differ from now');
    expect(filesWord(m({ point: { id: '1', at: NOW - 60_000, changed: 0 } }), 48 * H, true, NOW)).toBe('Files: copy kept from less than an hour ago · same as now');
    expect(filesWord(m({ at: NOW - 50 * H }), 48 * H, true, NOW)).toBe('Files: none, older than 48 hours (copies are kept 48 hours)');
    expect(filesWord(m({}), 48 * H, true, NOW)).toMatch(/^Files: no copy was taken for this message/);
    expect(filesWord(m({}), 48 * H, false, NOW)).toBe('Files: none (restore points are off for this project)');
    expect(filesWord(m({ skipped: 'Skipped: the restore points store is full.' } as Partial<Moment>), 48 * H, true, NOW)).toBe('Files: no copy was taken for this message. Skipped: the restore points store is full.');
    expect(filesWord(m({ kind: 'commit' }), 48 * H, true, NOW)).toBe('');
  });
  it("says a message's place: N of M when the whole log was read, else counted from the newest", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st']);
    const m: Moment = { kind: 'message', at: 0, text: '', n: 3, fromNewest: 2 };
    expect(messagePlace(m, 4)).toBe('Your message 3 of 4');
    expect(messagePlace(m, null)).toBe('Your message, the 2nd from the newest');
  });
  it('is drawn only while the feature is on', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'rewind', title: 'Rewind rail', description: '', group: 'eng', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'changes.tab')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'changes.tab')).toHaveLength(0);
  });
});

describe.skipIf(!reactDevBuild)('RewindTab', () => {
  const show = () => render(createElement(RewindTab, { cwd: '/srv/p/demo', session }));

  it('lists the moments newest first, says what moves, and what is kept for each', async () => {
    show();
    await waitFor(() => screen.getByTestId('moment-message-1'));
    expect(screen.getByTestId('rewind-what-moves').textContent).toMatch(/changes only the project's files\. The conversation stays/);
    expect(screen.getByTestId('moment-message-1').textContent).toMatch(/Your message 1 of 2.*rewrite the login.*copy kept from 3 hours ago · 2 files differ from now/);
    expect(screen.getByTestId('moment-message-2').textContent).toMatch(/no copy was taken/);
    expect(screen.getByTestId('moment-commit-2').textContent).toMatch(/Commit aaaaaaa \(during message 2\)/);
    expect(await scan(document.body)).toEqual([]);
  });

  it('puts the confirmed files back, then offers Undo with only the files it put back', async () => {
    show();
    await waitFor(() => screen.getByTestId('moment-message-1'));
    fireEvent.click(screen.getByTestId('moment-message-1').querySelector('button')!);
    expect(screen.getByTestId('rewind-hint').textContent).toMatch(/type \/rewind in the Terminal and pick the message that starts “rewrite the login”, the 2nd of your messages counted from the newest/);
    fireEvent.click(screen.getByTestId('rewind-put-back'));
    await waitFor(() => screen.getByTestId('rewind-confirm'));
    expect(screen.getByTestId('rewind-confirm').textContent).toMatch(/Only files move: the conversation stays where it is/);
    fireEvent.click(screen.getByTestId('rewind-confirm-go'));
    await waitFor(() => screen.getByTestId('rewind-result'));
    const sent = calls.find((c) => c.url === '/api/rewind/restore')!;
    expect(JSON.parse(sent.body!)).toEqual({ session: 'S1', folder: '/srv/p/demo', point: '111', paths: [{ path: 'login.js', status: 'changed' }, { path: 'new.js', status: 'added-since' }] });
    fireEvent.click(screen.getByTestId('rewind-undo'));
    await waitFor(() => screen.getByTestId('rewind-confirm'));
    expect(screen.getByTestId('rewind-confirm').textContent).toMatch(/Undo the rewind/);
  });

  it('while Claude works, says so and offers no Put back; with restore points off, offers to turn them on', async () => {
    rail = { ...RAIL, working: true, others: ['cw-demo-2'] };
    show();
    await waitFor(() => screen.getByTestId('rewind-working'));
    expect(screen.getByTestId('rewind-others').textContent).toMatch(/cw-demo-2/);
    fireEvent.click(screen.getByTestId('moment-message-1').querySelector('button')!);
    expect((screen.getByTestId('rewind-put-back') as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    rail = { ...RAIL, enabled: false, moments: [] };
    show();
    await waitFor(() => screen.getByTestId('rewind-off'));
    fireEvent.click(screen.getByTestId('rewind-turn-on'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/restore/enabled' && c.method === 'PUT')).toBe(true));
  });
});

describe('Start a new session from here', () => {
  const copies = (on: boolean): FeatureInfo => ({ id: 'own-copies', title: 'Own-copy sessions', description: '', group: 'eng', edition: 'both', on, switchable: true });
  afterEach(() => { setFeatures([]); });

  it('is offered on a message only while own copies are on, and sends the message number, the folder and the files choice', async () => {
    setFeatures([copies(false)]);
    render(createElement(RewindTab, { cwd: '/srv/p/demo', session }));
    fireEvent.click((await screen.findByTestId('moment-message-1')).querySelector('button')!);
    expect(screen.queryByTestId('rewind-fork')).toBeNull();
    cleanup();
    setFeatures([copies(true)]);
    render(createElement(RewindTab, { cwd: '/srv/p/demo', session }));
    fireEvent.click((await screen.findByTestId('moment-message-1')).querySelector('button')!);
    fireEvent.click(await screen.findByTestId('rewind-fork'));
    expect((screen.getByTestId('rewind-fork-files') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId('rewind-fork-go'));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/rewind/fork')?.body).toBe(JSON.stringify({ session: 'S1', n: 1, folder: '/srv/p/demo', withFiles: true })));
    expect((await screen.findByRole('status')).textContent).toMatch(/Started cw-demo-7 in own copy copy-3.*put back to that moment \(4 written\).*This session didn't move/);
  });

  it('a message with no copy of its files forks with the files as they are now (the box is off and can\'t be ticked)', async () => {
    setFeatures([copies(true)]);
    render(createElement(RewindTab, { cwd: '/srv/p/demo', session }));
    fireEvent.click((await screen.findByTestId('moment-message-2')).querySelector('button')!);
    fireEvent.click(await screen.findByTestId('rewind-fork'));
    const box = screen.getByTestId('rewind-fork-files') as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
  });
});
