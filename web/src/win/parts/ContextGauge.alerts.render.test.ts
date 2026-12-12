import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// The title bar's red "context … full" alert, and its notification, never for CodeWorks' own test sessions (the feature
// "Keep CodeWorks' own test runs out of your way"); the test browser (cw-e2e) still sees them.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/ContextGauge.alerts.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, o: { body?: unknown } = {}) => { calls.push({ path: p, ...o }); return {}; }) };
});

const { ContextAlerts } = await import('./ContextGauge');
const { useApp } = await import('../../store/app');
import type { ContextLive, ContextZone, SessionView } from '../../lib/types';

const sess = (id: string, extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, project: 'p', cwd: '/srv/www/p', status: 'working', since: 1, activity: 'Working',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks', ...extra,
});
const gauge = (id: string, zone: ContextZone): ContextLive => ({
  id, tokens: 900_000, window: 1_000_000, threshold: 967_000, thresholdExact: true, autoCompact: true, percent: zone === 'red' ? 93 : 40, zone, at: Date.now(), compactedAt: null,
});
const alert = () => screen.queryByTestId('context-alert');
const shown: string[] = [];
class FakeNotification { static permission = 'granted'; constructor(title: string, o?: { body?: string }) { shown.push(`${title}: ${o?.body?.split(':')[0]}`); } }
const opened: string[] = [];
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ContextAlerts, { label: (s: SessionView) => s.name ?? s.id, open: (s: SessionView) => { opened.push(s.id); } })));

afterEach(() => {
  cleanup(); shown.length = 0; calls.length = 0; opened.length = 0; localStorage.clear(); vi.unstubAllGlobals();
  useApp.setState({ sessions: [], contextLive: {}, showHidden: false, connected: false, settings: null, health: null });
});

describe.skipIf(!reactDevBuild)("context alert and CodeWorks' own test sessions", () => {
  it('a test session nearly full lights nothing; the owner\'s own session nearly full still does', () => {
    useApp.setState({ sessions: [sess('e2e', { name: 'context check', test: true })], contextLive: { e2e: gauge('e2e', 'red') } });
    show();
    expect(alert()).toBeNull();
    act(() => useApp.setState({ sessions: [sess('e2e', { name: 'context check', test: true }), sess('mine', { name: 'Login fix' })], contextLive: { e2e: gauge('e2e', 'red'), mine: gauge('mine', 'red') } }));
    expect(alert()?.textContent).toBe('Login fix: context 93% full');
  });

  it('a test session turning red sends no notification; the owner\'s own does', () => {
    vi.stubGlobal('Notification', FakeNotification);
    const sessions = [sess('e2e', { name: 'context check', test: true }), sess('mine', { name: 'Login fix' })];
    useApp.setState({ connected: true, settings: { notifications: true } as never, health: {} as never, sessions, contextLive: { e2e: gauge('e2e', 'green'), mine: gauge('mine', 'green') } });
    show();
    act(() => useApp.setState({ contextLive: { e2e: gauge('e2e', 'red'), mine: gauge('mine', 'green') } }));
    expect(shown).toEqual([]);
    act(() => useApp.setState({ contextLive: { e2e: gauge('e2e', 'red'), mine: gauge('mine', 'red') } }));
    expect(shown).toEqual(['CodeWorks: context nearly full: Login fix']);
  });

  it('a hidden session nearly full lights nothing until Show them is on; the switch takes effect at once', () => {
    useApp.setState({ sessions: [sess('h', { name: 'Mail desk', hidden: true })], contextLive: { h: gauge('h', 'red') }, showHidden: false });
    show();
    expect(alert()).toBeNull();
    act(() => useApp.setState({ showHidden: true }));
    expect(alert()?.textContent).toBe('Mail desk: context 93% full');
    act(() => useApp.setState({ showHidden: false }));
    expect(alert()).toBeNull();
  });

  it('the test browser (cw-e2e) still sees its own sessions nearly full', () => {
    localStorage.setItem('cw-e2e', '1');
    useApp.setState({ sessions: [sess('e2e', { name: 'context check', test: true })], contextLive: { e2e: gauge('e2e', 'red') } });
    show();
    expect(alert()?.textContent).toBe('context check: context 93% full');
  });
});

// Handoff in one flow: the alert is a menu, with Handoff (or Start the new session), Compact now and Open per session.
describe.skipIf(!reactDevBuild)('the context alert\'s menu', () => {
  const openMenu = () => { fireEvent.click(alert()!); };
  const item = (name: string | RegExp) => screen.findByRole('menuitem', { name });

  it('lists each nearly full session with Handoff, Compact now and Open; Open opens it', async () => {
    useApp.setState({ sessions: [sess('a', { name: 'Login fix', status: 'idle' }), sess('b', { name: 'Invoices', status: 'idle' })], contextLive: { a: gauge('a', 'red'), b: gauge('b', 'red') } });
    show();
    expect(alert()?.textContent).toBe('2 sessions nearly full');
    openMenu();
    await screen.findAllByRole('menuitem', { name: 'Open' });
    expect(screen.getByText('Login fix · context 93% full')).toBeTruthy();
    expect(screen.getByText('Invoices · context 93% full')).toBeTruthy();
    expect(screen.getAllByRole('menuitem', { name: 'Handoff' })).toHaveLength(2);
    expect(screen.getAllByRole('menuitem', { name: 'Handoff to a new session' })).toHaveLength(2);
    expect(screen.getAllByRole('menuitem', { name: 'Compact now…' })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('menuitem', { name: 'Open' })[1]);
    expect(opened).toEqual(['b']);
  });

  it('Handoff sends the request and names its file, without opening anything', async () => {
    useApp.setState({ sessions: [sess('a', { name: 'Login fix', status: 'idle' })], contextLive: { a: gauge('a', 'red') } });
    show();
    openMenu();
    fireEvent.click(await item('Handoff'));
    // CodeWorks is told the file and way first, then the request is typed (a refusal would stop it).
    await waitFor(() => expect(calls.map((c) => c.path)).toEqual(['/api/sessions/a/handoff', '/api/sessions/cw-a/input']));
    expect((calls[1].body as { text: string }).text).toMatch(/^Handoff, please/);
    expect((calls[0].body as { file: string }).file).toMatch(/^handoff-\d{4}-\d\d-\d\d-\d{4}\.md$/);
    // The plain Handoff is the default, "continue here, fresh": the request says so and the server is told.
    expect((calls[1].body as { text: string }).text).toContain('continues here in this same session');
    expect((calls[0].body as { mode: string }).mode).toBe('fresh');
    expect(opened).toEqual([]);
  });

  it('Handoff to a new session is the other way: the older request, and the server is told "new"', async () => {
    useApp.setState({ sessions: [sess('a', { name: 'Login fix', status: 'idle' })], contextLive: { a: gauge('a', 'red') } });
    show();
    openMenu();
    fireEvent.click(await item('Handoff to a new session'));
    await waitFor(() => expect(calls.map((c) => c.path)).toEqual(['/api/sessions/a/handoff', '/api/sessions/cw-a/input']));
    expect((calls[1].body as { text: string }).text).toContain('the work continues in a new session');
    expect((calls[0].body as { mode: string }).mode).toBe('new');
  });

  it('a fresh handoff under way shows that it is clearing instead of offering a new session, and the alert stops once it went through', async () => {
    const now = Date.now();
    const fresh = sess('a', { name: 'Login fix', status: 'idle', handoff: { file: '/srv/www/p/.codeworks/handoff-x.md', askedAt: now - 60_000, writtenAt: now - 30_000, mode: 'fresh' } });
    useApp.setState({ sessions: [fresh], contextLive: { a: gauge('a', 'red') } });
    show();
    openMenu();
    const status = await item('Handoff written: clearing and continuing here…');
    expect(status.getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('menuitem', { name: 'Start the new session' })).toBeNull();
    cleanup();
    // It failed: the new-session way is offered again.
    useApp.setState({ sessions: [{ ...fresh, handoff: { ...fresh.handoff!, fresh: { state: 'failed', at: now, why: 'timed out' } } }] });
    show();
    openMenu();
    expect(await item('Start the new session')).toBeTruthy();
    cleanup();
    // It went through: the session was cleared, so it no longer lights the alert.
    useApp.setState({ sessions: [{ ...fresh, handoff: { ...fresh.handoff!, fresh: { state: 'done', at: now } } }] });
    show();
    expect(alert()).toBeNull();
    cleanup();
    // ...but only for the hour its note shows: the continued conversation fills up again, and then the alert works.
    useApp.setState({ sessions: [{ ...fresh, handoff: { ...fresh.handoff!, fresh: { state: 'done', at: now - 2 * 3600_000 } } }] });
    show();
    expect(alert()).not.toBeNull();
  });

  it('a fresh handoff waiting for the input line says so in the menu, and the alert stays', async () => {
    const now = Date.now();
    const waiting = sess('a', { name: 'Login fix', status: 'idle', handoff: { file: '/srv/www/p/.codeworks/handoff-x.md', askedAt: now - 60_000, writtenAt: now - 30_000, mode: 'fresh', fresh: { state: 'waiting', at: now, waiting: 'draft' } } });
    useApp.setState({ sessions: [waiting], contextLive: { a: gauge('a', 'red') } });
    show();
    openMenu();
    expect((await item(/^Handoff written: waiting to clear/)).getAttribute('aria-disabled')).toBe('true');
  });

  it('while the file is awaited it says so; once written it offers Start the new session', async () => {
    const asked = sess('a', { name: 'Login fix', status: 'idle', handoff: { file: '/srv/www/p/.codeworks/handoff-x.md', askedAt: Date.now() } });
    useApp.setState({ sessions: [asked], contextLive: { a: gauge('a', 'red') } });
    show();
    openMenu();
    const waiting = await item(/^Handoff asked at .*: waiting for the file$/);
    expect(waiting.getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('menuitem', { name: 'Handoff' })).toBeNull();
    cleanup();
    useApp.setState({ sessions: [{ ...asked, handoff: { ...asked.handoff!, writtenAt: Date.now() } }] });
    show();
    openMenu();
    const seen: unknown[] = [];
    const h = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('cw-new-session', h);
    fireEvent.click(await item('Start the new session'));
    window.removeEventListener('cw-new-session', h);
    expect(seen).toEqual([expect.objectContaining({ home: true, handoff: '/srv/www/p/.codeworks/handoff-x.md', from: 'a', folder: '/srv/www/p' })]);
  });

  it('once a file is written, Handoff stays next to Start the new session and asks for a fresh one', async () => {
    const written = sess('a', { name: 'Login fix', status: 'idle', handoff: { file: '/srv/www/p/.codeworks/handoff-x.md', askedAt: Date.now() - 60_000, writtenAt: Date.now() - 30_000 } });
    useApp.setState({ sessions: [written], contextLive: { a: gauge('a', 'red') } });
    show();
    openMenu();
    expect(await item('Start the new session')).toBeTruthy();
    const again = await item('Handoff');
    expect(again.getAttribute('aria-disabled')).not.toBe('true');
    fireEvent.click(again);
    await waitFor(() => expect(calls.map((c) => c.path)).toEqual(['/api/sessions/a/handoff', '/api/sessions/cw-a/input']));
  });

  it('a written handoff a day old is stale: only Handoff is offered', async () => {
    const day = 24 * 3600_000;
    useApp.setState({ sessions: [sess('a', { name: 'Login fix', status: 'idle', handoff: { file: '/srv/www/p/.codeworks/handoff-x.md', askedAt: Date.now() - day - 120_000, writtenAt: Date.now() - day - 60_000 } })], contextLive: { a: gauge('a', 'red') } });
    show();
    openMenu();
    expect(await item('Handoff')).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: 'Start the new session' })).toBeNull();
  });

  it('Handoff waits while Claude is asking something, so the request never cancels the question unseen', async () => {
    useApp.setState({ sessions: [sess('a', { name: 'Login fix', status: 'needs_input' })], contextLive: { a: gauge('a', 'red') } });
    show();
    openMenu();
    const h = await item('Handoff');
    expect(h.getAttribute('aria-disabled')).toBe('true');
    expect(h.getAttribute('title')).toMatch(/answer it first/);
    fireEvent.click(h);
    expect(calls).toEqual([]);
  });

  it('Compact now asks what to keep, then compacts; it waits while Claude is working', async () => {
    useApp.setState({ sessions: [sess('a', { name: 'Login fix', status: 'idle' }), sess('b', { name: 'Busy one', status: 'working' })], contextLive: { a: gauge('a', 'red'), b: gauge('b', 'red') } });
    show();
    openMenu();
    await screen.findAllByRole('menuitem', { name: 'Open' });
    const [idle, busy] = screen.getAllByRole('menuitem', { name: 'Compact now…' });
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(idle);
    const box = await screen.findByRole('textbox', { name: 'What the summary should keep' });
    expect(screen.getByText('Compact Login fix now?')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'the open bugs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compact' }));
    await waitFor(() => expect(calls).toEqual([{ path: '/api/sessions/cw-a/compact', body: { instructions: 'the open bugs' } }]));
    await waitFor(() => expect(screen.queryByText('Compact Login fix now?')).toBeNull());
  });

  it('a session a new one already carries on from no longer lights the alert or notifies', () => {
    vi.stubGlobal('Notification', FakeNotification);
    const old = sess('a', { name: 'Old one', handoff: { file: '/f/handoff-x.md', askedAt: 1, writtenAt: 2, next: 'b' } });
    useApp.setState({ connected: true, settings: { notifications: true } as never, health: {} as never, sessions: [old], contextLive: { a: gauge('a', 'green') } });
    show();
    act(() => useApp.setState({ contextLive: { a: gauge('a', 'red') } }));
    expect(alert()).toBeNull();
    expect(shown).toEqual([]);
  });
});
