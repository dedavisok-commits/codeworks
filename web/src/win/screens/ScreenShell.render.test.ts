import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { restoreProps, stubProp } from './testkit';
import { VIEWS } from '../workbook';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/screens/ScreenShell.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// What the stand-ins saw, and what they answer.
const h = vi.hoisted(() => ({
  starts: 0, stops: 0, closes: 0, reloads: [] as boolean[], asks: 0,
  supported: true, extended: false, asked: false, permission: 'prompt' as 'granted' | 'denied' | 'prompt' | 'unsupported',
}));

// This page is Screen 2. Its lead (startScreens) and what it does to its own window are stand-ins; the store it reads
// (useScreens) and the rest are the real ones, without the routing parts.
vi.mock('./protocol', async (orig) => ({ ...(await orig<typeof import('./protocol')>()), SCREEN: 2 }));
vi.mock('./index', async () => ({
  ...(await import('./protocol')),
  ...(await import('./registry')),
  ...(await import('./placement')),
  startScreens: () => { h.starts++; return () => { h.stops++; }; },
  screensSupported: () => h.supported,
  closeThisScreen: () => { h.closes++; },
  reloadAll: (newVersion: boolean) => { h.reloads.push(newVersion); },
  askWindowPlacement: async () => { h.asks++; h.permission = 'granted'; return true; },
  wmPermission: async () => h.permission,
  wasAsked: () => h.asked,
  isExtended: () => h.extended,
}));
vi.mock('../pages/Workbook', async () => {
  const { createElement: el } = await import('react');
  return { default: ({ mode }: { mode?: string }) => el('div', { 'data-testid': 'workbook', 'data-mode': mode ?? '' }) };
});
vi.mock('../parts/LayoutPicker', async () => {
  const { createElement: el } = await import('react');
  return { default: ({ sessionId }: { sessionId?: string }) => el('span', { 'data-testid': 'layout-picker', 'data-session': sessionId ?? '' }) };
});
vi.mock('../parts/ClipboardHistory', () => ({ default: () => null, ClipboardButton: () => null }));

const { default: ScreenShell } = await import('./ScreenShell');
const { useScreens } = await import('./registry');
const { useWorkbook } = await import('../workbook');
const { membersOf } = await import('../docking');
const { useApp } = await import('../../store/app');
type SessionView = import('../../lib/types').SessionView;

const session = (id: string, name: string, status: SessionView['status'] = 'working') => ({ id, name, status, cwd: '/p', tmux: `cw-${id}` }) as unknown as SessionView;
const sheet = (sessionId: string) => ({ sessionId, cwd: '/p', layout: { cols: [] } });
const show = () => render(createElement(ScreenShell));
const text = (id: string) => screen.getByTestId(id).textContent;

beforeEach(() => {
  Object.assign(h, { starts: 0, stops: 0, closes: 0, reloads: [], asks: 0, supported: true, extended: false, asked: false, permission: 'prompt' });
  useScreens.setState({ supported: true, joined: true, mainGone: false, duplicate: false, follow: null, entries: {} });
  useWorkbook.setState({ sheets: [], active: null });
  useApp.setState({ connected: true, sessions: [], newVersion: false, settings: null });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })));
});
afterEach(() => {
  cleanup();
  restoreProps();
  vi.unstubAllGlobals();
  document.documentElement.style.removeProperty('zoom');
  document.documentElement.style.removeProperty('--cw-scale');
});

describe.skipIf(!reactDevBuild)('an extra screen', () => {
  it('slim bar: Screen 2, connection, the session main shows, Add window, Layout, Reload, Close screen; its windows below', async () => {
    useApp.setState({ sessions: [session('A', 'alpha')], settings: { theme: 'dark', uiScale: 1.25 } as never });
    useWorkbook.setState({ sheets: [sheet('A')], active: 'A' });
    const { unmount } = show();
    // The screen's own part starts once (startScreens), and the page gets main's look and text size.
    expect([h.starts, h.stops]).toEqual([1, 0]);
    expect(document.body.classList.contains('win')).toBe(true);
    expect(document.documentElement.style.getPropertyValue('zoom')).toBe('1.25');
    expect(document.documentElement.style.getPropertyValue('--cw-scale')).toBe('1.25');

    const bar = screen.getByTestId('screen-bar');
    expect(bar.tagName).toBe('HEADER');
    expect(bar.className).toContain('cw-titlebar');
    expect(text('screen-name')).toBe('Screen 2');
    expect(text('screen-session')).toBe('alpha');
    expect(screen.getByLabelText('Connected to this server')).toBeTruthy();
    expect(screen.getByTestId('layout-picker').dataset.session).toBe('A');
    expect((screen.getByRole('button', { name: /Add window/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((await screen.findByTestId('workbook')).dataset.mode).toBe('screen');
    expect(document.title).toBe('CodeWorks · Screen 2 · alpha');
    // Only main has the worksheet tabs' ribbon, the "needs you" button and the usage meters.
    expect(screen.queryByText('New version · Reload')).toBeNull();
    expect(screen.queryByTestId('screen-remember')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Reload Screen 2' }));
    expect(h.reloads).toEqual([false]);
    act(() => useApp.setState({ newVersion: true, connected: false }));
    fireEvent.click(screen.getByRole('button', { name: /New version · Reload/ }));
    expect(h.reloads).toEqual([false, true]);
    expect(screen.getByLabelText('Reconnecting…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close screen' }));
    expect(h.closes).toBe(1);

    unmount();
    expect(h.stops).toBe(1);
    expect(document.body.classList.contains('win')).toBe(false);
  });

  it('Add window puts the window on this screen, floating in front', async () => {
    useApp.setState({ sessions: [session('A', 'alpha')] });
    useWorkbook.setState({ sheets: [sheet('A')], active: 'A' });
    show();
    fireEvent.click(screen.getByRole('button', { name: /Add window/ }));
    const items = await screen.findAllByRole('menuitem');
    const groupItems = items.filter((i) => i.hasAttribute('data-group'));
    // One item per window kind, however many there are (a feature's kind only while it is on: no feature list is loaded here).
    expect(items.length - groupItems.length).toBe(Object.values(VIEWS).filter((v) => !('feature' in v)).length);
    expect(groupItems.length).toBeGreaterThan(0); // then the ready-made groups, after the single windows
    expect(items.indexOf(groupItems[0])).toBe(items.length - groupItems.length);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Timeline & notes' }));
    const sh = useWorkbook.getState().sheets[0];
    expect(sh.layout.cols).toEqual([]);
    expect(sh.layout.floats?.map((f) => f.view)).toEqual(['timeline']);
    expect(sh.activeWin).toBe(sh.layout.floats?.[0].id);
  });

  it('Add window also offers the ready-made groups; picking Inbox adds all its tabs in front', async () => {
    useApp.setState({ sessions: [session('A', 'alpha')] });
    useWorkbook.setState({ sheets: [sheet('A')], active: 'A' });
    show();
    fireEvent.click(screen.getByRole('button', { name: /Add window/ }));
    await screen.findAllByRole('menuitem');
    expect(screen.getByText('Window groups')).toBeTruthy();
    const inbox = document.querySelector('[data-group="inbox"]') as HTMLElement;
    expect(inbox.textContent).toBe('Inbox · Waiting On You, Ask AI, Error inbox');
    fireEvent.click(inbox);
    const sh = useWorkbook.getState().sheets[0];
    const spot = sh.layout.floats?.[0];
    expect(sh.layout.floats).toHaveLength(1);
    expect(membersOf(spot!).map((x) => x.view)).toEqual(['waitingonyou', 'askclaude', 'errors']);
    expect(sh.activeWin).toBeTruthy();
  });

  it('no session yet, then the one main opens; a session it has no record of yet shows its id', async () => {
    show();
    expect(text('screen-session')).toBe('No session');
    expect(document.title).toBe('CodeWorks · Screen 2');
    expect((screen.getByRole('button', { name: /Add window/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('layout-picker').dataset.session).toBe('');

    act(() => useWorkbook.setState({ sheets: [sheet('0123456789ab')], active: '0123456789ab' }));
    expect(text('screen-session')).toBe('01234567');
    expect(document.title).toBe('CodeWorks · Screen 2 · 01234567');
    act(() => useApp.setState({ sessions: [session('0123456789ab', 'beta', 'needs_input')] }));
    expect(text('screen-session')).toBe('beta');
    expect(document.title).toBe('CodeWorks · Screen 2 · beta');
    // Main moved to another session: the bar follows.
    act(() => useWorkbook.setState({ sheets: [sheet('0123456789ab'), sheet('C')], active: 'C' }));
    expect(text('screen-session')).toBe('C');
    act(() => useWorkbook.setState({ sheets: [], active: null }));
    expect(text('screen-session')).toBe('No session');
    expect(document.title).toBe('CodeWorks · Screen 2');
  });

  it('main gone: a notice over the windows until main is back; the bar stays usable', () => {
    show();
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => useScreens.setState({ mainGone: true }));
    expect(text('screen-main-gone')).toBe('The main CodeWorks window is closed. This screen closes in a few seconds unless it comes back.');
    fireEvent.click(screen.getByRole('button', { name: 'Close screen' }));
    expect(h.closes).toBe(1);
    act(() => useScreens.setState({ mainGone: false }));
    expect(screen.queryByTestId('screen-main-gone')).toBeNull();
  });

  it('main presenting: nothing of the screen is drawn, not the session\'s name, its windows or the title, until main stops', () => {
    useApp.setState({ sessions: [session('A', 'alpha-decoy')], settings: null });
    useWorkbook.setState({ sheets: [sheet('A')], active: 'A' });
    useScreens.setState({ follow: { t: 'follow', owner: 'o', sheets: [], active: 'A', present: true } as never });
    const { container } = show();
    expect(screen.getByTestId('screen-presenting')).toBeTruthy();
    expect(screen.queryByTestId('screen-bar')).toBeNull();
    expect(screen.queryByTestId('workbook')).toBeNull();
    expect(container.textContent).not.toContain('alpha-decoy');
    expect(document.title).not.toContain('alpha-decoy');
    act(() => { useScreens.setState({ follow: { t: 'follow', owner: 'o', sheets: [], active: 'A' } as never }); });
    expect(screen.getByTestId('screen-bar')).toBeTruthy();
    expect(screen.queryByTestId('screen-presenting')).toBeNull();
  });

  it('a second copy of this screen says so (it closes itself)', () => {
    show();
    act(() => useScreens.setState({ duplicate: true }));
    expect(text('screen-duplicate')).toBe('Screen 2 is already open in another window.');
    // Its main going away doesn't matter to a copy that is closing anyway.
    act(() => useScreens.setState({ mainGone: true }));
    expect(text('screen-duplicate')).toBe('Screen 2 is already open in another window.');
    expect(screen.queryByTestId('screen-main-gone')).toBeNull();
  });

  it('where screens cannot work, says so', async () => {
    h.supported = false;
    h.extended = true;
    show();
    expect(text('screen-unsupported')).toBe('Screens need Chrome or Edge on a computer.');
    act(() => useScreens.setState({ duplicate: true }));
    expect(screen.queryByTestId('screen-duplicate')).toBeNull();
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('screen-remember')).toBeNull();
  });

  it('Remember this monitor: with two monitors, until it was asked once; the tip explains it and can be hidden', async () => {
    h.extended = true;
    show();
    const btn = await screen.findByTestId('screen-remember');
    expect(btn.textContent).toBe('Remember this monitor');
    expect(screen.getByTestId('screen-tip').textContent).toContain('Drag this window to the monitor you want, then click Remember this monitor');
    fireEvent.click(screen.getByRole('button', { name: 'Hide this tip' }));
    expect(screen.queryByTestId('screen-tip')).toBeNull();
    expect(screen.getByTestId('screen-remember')).toBeTruthy();
    fireEvent.click(screen.getByTestId('screen-remember'));
    expect(h.asks).toBe(1);
    expect(screen.queryByTestId('screen-remember')).toBeNull();
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('screen-remember')).toBeNull();
  });

  it('no Remember this monitor with one monitor, once asked, or when the browser already decided', async () => {
    for (const setup of [() => { h.extended = false; }, () => { h.extended = true; h.asked = true; }, () => { h.extended = true; h.permission = 'granted'; }, () => { h.extended = true; h.permission = 'denied'; }, () => { h.extended = true; h.permission = 'unsupported'; }]) {
      Object.assign(h, { extended: false, asked: false, permission: 'prompt' });
      setup();
      show();
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByTestId('screen-remember')).toBeNull();
      expect(screen.queryByTestId('screen-tip')).toBeNull();
      cleanup();
    }
  });

  it('a second monitor plugged in while the screen is open brings the button', async () => {
    let onChange: (() => void) | undefined;
    stubProp(screen_(), 'addEventListener', (t: string, f: () => void) => { if (t === 'change') onChange = f; });
    stubProp(screen_(), 'removeEventListener', () => { onChange = undefined; });
    const { unmount } = show();
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('screen-remember')).toBeNull();
    h.extended = true;
    act(() => onChange?.());
    await waitFor(() => expect(screen.getByTestId('screen-remember')).toBeTruthy());
    unmount();
    expect(onChange).toBeUndefined();
  });
});

/** The browser's `screen` object (named apart from Testing Library's `screen`). */
function screen_() { return window.screen as unknown as object; }

describe.skipIf(!reactDevBuild)('the Minimized bar in the screen bar (Windows 11 windows)', () => {
  it('shows a chip for each minimized window of this screen, after the spacer; a chip brings it back', async () => {
    useApp.setState({ sessions: [session('A', 'alpha')] });
    const f = (id: string, view: string, min?: boolean) => ({ id, view, size: 33, scale: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.3, ...(min ? { min: true } : {}) });
    useWorkbook.setState({ sheets: [{ sessionId: 'A', cwd: '/p', layout: { cols: [], floats: [f('n1', 'notepad', true), f('t1', 'todo')] } }] as never, active: 'A' });
    show();
    const bar = screen.getByTestId('screen-bar');
    const mins = screen.getByTestId('min-bar');
    expect(bar.contains(mins)).toBe(true);
    expect(mins.getAttribute('aria-label')).toBe('Minimized windows');
    const chips = screen.getAllByTestId('min-chip');
    expect(chips.map((c) => c.textContent)).toEqual(['Notepad']);
    expect(chips[0].getAttribute('aria-label')).toBe('Bring back the Notepad window');
    fireEvent.click(chips[0]);
    expect(useWorkbook.getState().sheets[0].layout.floats?.[0]).not.toHaveProperty('min');
    expect(useWorkbook.getState().sheets[0].activeWin).toBe('n1');
    expect(screen.queryByTestId('min-bar')).toBeNull();
  });
});
