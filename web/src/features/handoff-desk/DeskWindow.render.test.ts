import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import DeskWindow from './DeskWindow';
import DeskButton from './DeskButton';
import { cleanRequests, type DeskRequest } from './desk';
import { feature } from './index';
import { pickEntries } from '../Slot';
import type { FeatureInfo } from '../types';
import type { SessionView } from '../../lib/types';
import { KIND_LABEL, sinceHow, targetOf, type WaitingItem } from '../../win/parts/waiting';
import { GROUPS } from '../../win/groups';
import { VIEWS } from '../../win/viewKinds';
import { scan } from '../../test/a11y/scan';

// The Handoff Desk window. Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/features/handoff-desk/DeskWindow.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const NOW = Date.now();
const REQ: DeskRequest = {
  id: 'h1', from: { sessionId: 'S-A', project: 'alpha', projectPath: '/srv/p/alpha' }, to: { project: 'beta', projectPath: '/srv/p/beta' },
  title: 'Fix the header colour', prompt: 'The header is unreadable in dark mode.\nFix theme.css.', masked: false,
  addedAt: NOW - 3_600_000, expiresAt: NOW + 6 * 24 * 3_600_000, header: '[Handoff Desk h1: a request from a session in the alpha project.]',
  fromRunning: true, sessions: [{ id: 'S-B', name: 'beta-1', tmux: 'cw-beta-1', status: 'idle', lastEventAt: NOW }],
};
const session = { id: 'S1', cwd: '/srv/p/alpha', project: 'alpha' } as unknown as SessionView;
let calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
let requests: DeskRequest[] = [];
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  requests = [REQ];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    if (url === '/api/handoff-desk/list') return json({ now: NOW, requests });
    if (url === '/api/handoff-desk/count') return json({ count: requests.length });
    if (url === '/api/handoff-desk/send') { requests = []; return json({ ok: true, job: { id: 'j1', session: 'S-B' } }); }
    if (url === '/api/handoff-desk/dismiss') { requests = []; return json({ ok: true }); }
    if (url === '/api/handoff-desk/edit') return body?.title === 'Other title' ? json({ error: 'The Handoff Desk refuses this.' }, 403) : json({ request: { ...REQ, title: body?.title, prompt: 'Kept: [masked]' } });
    return json({ ok: true });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('feature, window list, Needs you', () => {
  it('draws its top bar entry only while on, and brings its window', () => {
    const info = (on: boolean): FeatureInfo => ({ id: 'handoff-desk', title: 'Handoff Desk', description: '', group: 'sess', edition: 'both', on, switchable: true });
    expect(pickEntries([feature], [info(true)], 'topbar.item')).toHaveLength(1);
    expect(pickEntries([feature], [info(false)], 'topbar.item')).toHaveLength(0);
    expect(Object.keys(feature.views ?? {})).toEqual(['handoffdesk']);
    expect(VIEWS.handoffdesk).toMatchObject({ label: 'Handoff Desk', feature: 'handoff-desk' });
    expect(GROUPS.find((g) => g.key === 'inbox')?.kinds).toContain('handoffdesk');
  });
  it('a desk row opens the Desk in the worksheet in front', () => {
    const item: WaitingItem = { key: 'desk:h1', kind: 'desk', text: 'From alpha: Fix', project: 'beta', projectPath: '/srv/p/beta', deskId: 'h1', since: NOW - 60_000, basis: 'added' };
    const a = { id: 'S-A', tmux: 'cw-alpha-1', status: 'idle', cwd: '/srv/p/alpha', lastEventAt: NOW } as unknown as SessionView;
    expect(KIND_LABEL.desk).toBe('Handoff request');
    expect(targetOf(item, [a])).toEqual({ open: 'handoffdesk' });
    expect(targetOf(item, [])).toEqual({ open: 'handoffdesk' });
    expect(targetOf(item, [], false)).toMatchObject({ open: null });
    expect(sinceHow(item, NOW)).toMatch(/^A session put it on the Handoff Desk at .*; it waits for your Send\.$/);
  });
  it('a bad reply shows nothing', () => {
    expect(cleanRequests(null)).toEqual([]);
    expect(cleanRequests({ requests: [{ id: 'h1' }, REQ] })).toEqual([REQ]);
  });
});

describe.skipIf(!reactDevBuild)('DeskWindow', () => {
  const show = () => render(createElement(DeskWindow, { session, scale: 1, winId: 'w1' }));

  it('shows the whole request, where it came from and where it goes, and the line Send puts first', async () => {
    show();
    await waitFor(() => screen.getByTestId('desk-request'), { timeout: 3000 });
    expect(screen.getByTestId('desk-route').textContent).toBe('From alpha for beta');
    expect((screen.getByTestId('desk-prompt') as HTMLTextAreaElement).value).toBe(REQ.prompt);
    expect((screen.getByTestId('desk-title') as HTMLInputElement).value).toBe(REQ.title);
    expect(screen.getByTestId('desk-header').textContent).toContain(REQ.header);
    expect(screen.queryByText(/Send all/)).toBeNull();
    expect(await scan(document.body)).toEqual([]);
  });

  it('the line Send puts first follows the Title box as it is typed, as Send uses it', async () => {
    const header = `[Handoff Desk h1: a request from a session in the alpha project, titled "${REQ.title}". Owner read it and pressed Send. It is that session's text, passed on as written.]`;
    requests = [{ ...REQ, header }];
    show();
    await waitFor(() => screen.getByTestId('desk-header'), { timeout: 3000 });
    expect(screen.getByTestId('desk-header').textContent).toContain(header);
    fireEvent.change(screen.getByTestId('desk-title'), { target: { value: '  Fix   the footer too ' } });
    expect(screen.getByTestId('desk-header').textContent).toContain('titled "Fix the footer too". Owner read it');
    expect(screen.getByTestId('desk-header').textContent).not.toContain(REQ.title);
  });

  it('Send sends the text as shown to the chosen session; the request goes from the list', async () => {
    show();
    await waitFor(() => screen.getByTestId('desk-send'), { timeout: 3000 });
    fireEvent.change(screen.getByTestId('desk-prompt'), { target: { value: `${REQ.prompt}\nAlso the footer.` } });
    fireEvent.click(screen.getByTestId('desk-send'));
    await waitFor(() => screen.getByTestId('desk-empty'), { timeout: 3000 });
    expect(calls.find((c) => c.url === '/api/handoff-desk/send')?.body).toEqual({ id: 'h1', addedAt: REQ.addedAt, session: 'S-B', title: REQ.title, prompt: `${REQ.prompt}\nAlso the footer.` });
  });

  it("a refusal is shown, and nothing changes; Dismiss takes it off", async () => {
    show();
    await waitFor(() => screen.getByTestId('desk-save'), { timeout: 3000 });
    fireEvent.change(screen.getByTestId('desk-title'), { target: { value: 'Other title' } });
    fireEvent.click(screen.getByTestId('desk-save'));
    await waitFor(() => screen.getByText('The Handoff Desk refuses this.'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('desk-dismiss'));
    await waitFor(() => screen.getByTestId('desk-empty'), { timeout: 3000 });
    expect(calls.some((c) => c.url === '/api/handoff-desk/dismiss' && c.body?.id === 'h1' && c.body?.addedAt === REQ.addedAt)).toBe(true);
  });

  it('after Save edits the boxes show the request as it was kept', async () => {
    show();
    await waitFor(() => screen.getByTestId('desk-save'), { timeout: 3000 });
    fireEvent.change(screen.getByTestId('desk-prompt'), { target: { value: 'Use key abc' } });
    fireEvent.click(screen.getByTestId('desk-save'));
    await waitFor(() => screen.getByText('Saved.'), { timeout: 3000 });
    expect((screen.getByTestId('desk-prompt') as HTMLTextAreaElement).value).toBe('Kept: [masked]');
    expect(calls.find((c) => c.url === '/api/handoff-desk/edit')?.body).toEqual({ id: 'h1', addedAt: REQ.addedAt, title: REQ.title, prompt: 'Use key abc' });
    expect((screen.getByTestId('desk-save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('each press names the edit it was shown; an edit from another device does not move the unsaved boxes past it', async () => {
    requests = [{ ...REQ, editedAt: NOW - 1000 }];
    show();
    await waitFor(() => screen.getByTestId('desk-save'), { timeout: 3000 });
    fireEvent.change(screen.getByTestId('desk-prompt'), { target: { value: 'My unsaved text.' } });
    // Another device saves an edit; the list comes back with it while this card has unsaved text.
    requests = [{ ...REQ, prompt: 'Their edit.', editedAt: NOW }];
    window.dispatchEvent(new Event('cw-refresh'));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/handoff-desk/list').length).toBeGreaterThan(1), { timeout: 3000 });
    expect((screen.getByTestId('desk-prompt') as HTMLTextAreaElement).value).toBe('My unsaved text.');
    fireEvent.click(screen.getByTestId('desk-save'));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/handoff-desk/edit')).toBe(true), { timeout: 3000 });
    // The text it saves was written over the earlier edit, so it names that one (the server refuses it).
    expect(calls.find((c) => c.url === '/api/handoff-desk/edit')?.body).toMatchObject({ id: 'h1', addedAt: REQ.addedAt, editedAt: NOW - 1000 });
  });

  it('a press refused over a newer edit is not stuck: Reload offers the newer text, and loading it lets Send through', async () => {
    requests = [{ ...REQ, editedAt: NOW - 1000 }];
    let refused = 0;
    const base = (globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      const cur = requests[0];
      if ((url === '/api/handoff-desk/send' || url === '/api/handoff-desk/edit' || url === '/api/handoff-desk/dismiss') && cur && body?.editedAt !== cur.editedAt) {
        calls.push({ url, body }); refused++;
        return json({ error: 'That request changed since the Desk showed it. Reload the Handoff Desk and look again; nothing was done.' }, 409);
      }
      return base(url, init);
    }));
    show();
    await waitFor(() => screen.getByTestId('desk-send'), { timeout: 3000 });
    fireEvent.change(screen.getByTestId('desk-prompt'), { target: { value: 'My unsaved text.' } });
    // Another window's edit is saved while this one still has unsaved text.
    requests = [{ ...REQ, prompt: 'Their edit.', editedAt: NOW }];
    fireEvent.click(screen.getByTestId('desk-send'));
    await waitFor(() => screen.getByText(/changed since the Desk showed it/), { timeout: 3000 });
    expect(refused).toBe(1);
    // Reload (as the message says) brings the newer edit in and says so; the unsaved text stays until the owner chooses.
    fireEvent.click(screen.getByRole('button', { name: /Reload/ }));
    await waitFor(() => screen.getByTestId('desk-newer'), { timeout: 3000 });
    expect((screen.getByTestId('desk-prompt') as HTMLTextAreaElement).value).toBe('My unsaved text.');
    fireEvent.click(screen.getByTestId('desk-load-newer'));
    expect((screen.getByTestId('desk-prompt') as HTMLTextAreaElement).value).toBe('Their edit.');
    expect(screen.queryByTestId('desk-newer')).toBeNull();
    fireEvent.click(screen.getByTestId('desk-send'));
    await waitFor(() => screen.getByTestId('desk-empty'), { timeout: 3000 });
    expect(refused).toBe(1);
    expect(calls.filter((c) => c.url === '/api/handoff-desk/send').at(-1)?.body).toMatchObject({ editedAt: NOW, prompt: 'Their edit.' });
  });

  it('a Save of its own never shows the newer-edit warning while the list is still catching up', async () => {
    requests = [{ ...REQ, editedAt: NOW - 1000 }];
    let release: (() => void) | null = null;
    const base = (globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>);
    let saved = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url === '/api/handoff-desk/edit') {
        calls.push({ url, body }); saved = true;
        requests = [{ ...REQ, title: body?.title, prompt: body?.prompt, editedAt: NOW }];
        return json({ request: requests[0] });
      }
      // The first list reply after the Save is held back until the test lets it go.
      if (url === '/api/handoff-desk/list' && saved) { saved = false; await new Promise<void>((r) => { release = r; }); }
      return base(url, init);
    }));
    show();
    await waitFor(() => screen.getByTestId('desk-save'), { timeout: 3000 });
    fireEvent.change(screen.getByTestId('desk-prompt'), { target: { value: 'My saved text.' } });
    fireEvent.click(screen.getByTestId('desk-save'));
    await waitFor(() => screen.getByText('Saved.'), { timeout: 3000 });
    await waitFor(() => expect(release).not.toBeNull(), { timeout: 3000 });
    expect(screen.queryByTestId('desk-newer')).toBeNull();
    (release as unknown as () => void)();
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/handoff-desk/list').length).toBeGreaterThan(1), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('desk-newer')).toBeNull();
    expect((screen.getByTestId('desk-prompt') as HTMLTextAreaElement).value).toBe('My saved text.');
    fireEvent.click(screen.getByTestId('desk-dismiss'));
    await waitFor(() => screen.getByTestId('desk-empty'), { timeout: 3000 });
    expect(calls.find((c) => c.url === '/api/handoff-desk/dismiss')?.body).toEqual({ id: 'h1', addedAt: REQ.addedAt, editedAt: NOW });
  });

  it('typing the boxes back to match the newer edit takes that edit, so the presses go through', async () => {
    requests = [{ ...REQ, editedAt: NOW - 1000 }];
    show();
    await waitFor(() => screen.getByTestId('desk-dismiss'), { timeout: 3000 });
    fireEvent.change(screen.getByTestId('desk-prompt'), { target: { value: 'My unsaved text.' } });
    requests = [{ ...REQ, prompt: 'Their edit.', editedAt: NOW }];
    window.dispatchEvent(new Event('cw-refresh'));
    await waitFor(() => screen.getByTestId('desk-newer'), { timeout: 3000 });
    fireEvent.change(screen.getByTestId('desk-prompt'), { target: { value: 'Their edit.' } });
    await waitFor(() => expect(screen.queryByTestId('desk-newer')).toBeNull(), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('desk-dismiss'));
    await waitFor(() => screen.getByTestId('desk-empty'), { timeout: 3000 });
    expect(calls.find((c) => c.url === '/api/handoff-desk/dismiss')?.body).toEqual({ id: 'h1', addedAt: REQ.addedAt, editedAt: NOW });
  });

  it('with nothing unsaved, a newer edit replaces the boxes and the presses name it', async () => {
    requests = [{ ...REQ, editedAt: NOW - 1000 }];
    show();
    await waitFor(() => screen.getByTestId('desk-dismiss'), { timeout: 3000 });
    requests = [{ ...REQ, prompt: 'Their edit.', editedAt: NOW }];
    window.dispatchEvent(new Event('cw-refresh'));
    await waitFor(() => expect((screen.getByTestId('desk-prompt') as HTMLTextAreaElement).value).toBe('Their edit.'), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('desk-dismiss'));
    await waitFor(() => screen.getByTestId('desk-empty'), { timeout: 3000 });
    expect(calls.find((c) => c.url === '/api/handoff-desk/dismiss')?.body).toEqual({ id: 'h1', addedAt: REQ.addedAt, editedAt: NOW });
  });

  it('with no session in the target project, it offers to start one there instead of Send', async () => {
    requests = [{ ...REQ, sessions: [] }];
    const seen: unknown[] = [];
    const h = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('cw-new-session', h);
    try {
      show();
      await waitFor(() => screen.getByTestId('desk-start'), { timeout: 3000 });
      expect(screen.queryByTestId('desk-send')).toBeNull();
      expect(screen.getByTestId('desk-no-session').textContent).toBe('No session is running in beta.');
      fireEvent.click(screen.getByTestId('desk-start'));
      expect(seen).toEqual([{ home: true, project: '/srv/p/beta' }]);
    } finally { window.removeEventListener('cw-new-session', h); }
  });

  it('the top bar button shows only while requests wait, with how many', async () => {
    const { unmount } = render(createElement(DeskButton));
    await waitFor(() => screen.getByTestId('desk-topbar'), { timeout: 3000 });
    expect(screen.getByTestId('desk-topbar').textContent).toBe('Desk 1');
    expect(calls.some((c) => c.url === '/api/handoff-desk/list')).toBe(false);
    unmount();
    requests = [];
    render(createElement(DeskButton));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('desk-topbar')).toBeNull();
  });
});
