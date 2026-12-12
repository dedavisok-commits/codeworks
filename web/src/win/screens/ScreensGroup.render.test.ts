import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { Layout, Sheet, ViewKind } from '../workbook';
import { restoreProps, stubProp } from './testkit';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/screens/ScreensGroup.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// What main's ribbon (Shell.tsx) hands to the screens: stand-ins that record it.
const sh = vi.hoisted(() => ({
  starts: 0, stops: 0, reloads: [] as boolean[], applied: [] as Array<[unknown, unknown]>, shown: null as unknown, answered: [] as unknown[][],
  template: null as unknown,
}));

// Main's real screen store and window opening (placement), without the routing parts the group doesn't use.
vi.mock('./index', async () => ({
  ...(await import('./protocol')), ...(await import('./registry')), ...(await import('./placement')),
  startScreens: () => { sh.starts++; return () => { sh.stops++; }; },
  reloadAll: (newVersion: boolean) => { sh.reloads.push(newVersion); },
  templateFromScreens: () => sh.template,
  applyTemplateEverywhere: async (sheet: unknown, t: unknown) => { sh.applied.push([sheet, t]); },
}));
// The rest of main's title bar and pages: not what these tests look at.
vi.mock('../pages/Workbook', () => ({ default: () => null, addWindow: () => undefined }));
vi.mock('../pages/Wrapped', () => ({ default: () => null }));
vi.mock('../parts/LayoutPicker', () => ({ default: () => null }));
vi.mock('../parts/NewSessionDialog', () => ({ default: () => null }));
vi.mock('../parts/ErrorAlerts', () => ({ default: () => null }));
vi.mock('../parts/AndroidBadge', () => ({ default: () => null }));
vi.mock('../parts/ContextGauge', () => ({ ContextAlerts: () => null }));
vi.mock('../parts/ClipboardHistory', () => ({ default: () => null, ClipboardButton: () => null }));
vi.mock('../parts/tokens', async (orig) => ({ ...(await orig<typeof import('../parts/tokens')>()), useProjectTokens: () => null }));
vi.mock('../../lib/answer', async (orig) => ({
  ...(await orig<typeof import('../../lib/answer')>()),
  shownPrompt: () => sh.shown,
  answerShown: async (...a: unknown[]) => { sh.answered.push(a); return null; },
}));

const { default: ScreensGroup, recountScreens } = await import('./ScreensGroup');
const { default: Shell } = await import('../Shell');
const { useScreens } = await import('./registry');
const { stopOpening } = await import('./placement');
const { useWorkbook } = await import('../workbook');
const { useApp } = await import('../../store/app');
const { go } = await import('../nav');
const { subscribe } = await import('../../lib/channel');
const { MS } = await import('./protocol');

const L = (...views: ViewKind[]): Layout => ({ cols: [{ id: 'c', size: 100, windows: views.map((v, i) => ({ id: `${v}${i}`, view: v, size: 100 / views.length, scale: 1 })) }] });
const sheet = (sessionId: string, cwd: string, extra: Partial<Sheet> = {}): Sheet => ({ sessionId, cwd, layout: L('conversation'), ...extra });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/** What GET /api/layouts?folder= answers per folder: each screen's saved row. */
let rows: Record<string, Record<string, Layout | null>> = {};
let templates: Record<string, unknown> = {};
let asked: string[] = [];
let writes: Array<{ path: string; body: unknown }> = [];
let opened: Array<[string, string, string]> = [];
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ScreensGroup)));
const addScreen = () => screen.queryByTestId('add-screen') as HTMLButtonElement | null;
const chip = (n: 2 | 3) => screen.queryByTestId(`screen-chip-${n}`);
/** The tooltip Fluent keeps rendered for an element (relationship "description"). */
const tip = (el: Element) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent;
/** Let the counts' fetch answer. */
const answered = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const asOwner = () => useScreens.setState({ supported: true, joined: true, isOwner: true });

beforeEach(() => {
  rows = {};
  templates = {};
  asked = [];
  writes = [];
  opened = [];
  Object.assign(sh, { starts: 0, stops: 0, reloads: [], applied: [], shown: null, answered: [], template: null });
  localStorage.clear();
  useScreens.setState({ supported: false, joined: false, isOwner: false, owner: null, entries: {}, follow: null, opening: {}, blocked: [], mainGone: false, duplicate: false });
  useWorkbook.setState({ sheets: [], active: null, templates: {}, defaultName: null });
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const u = new URL(String(path), 'https://cw.test');
    if (init?.method && init.method !== 'GET') {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
      writes.push({ path: u.pathname, body });
      return json(u.pathname === '/api/settings' ? body : { ok: true });
    }
    if (u.pathname !== '/api/layouts') return json({});
    // The counts ask with a folder; the template list without one.
    if (u.searchParams.has('folder')) asked.push(u.search);
    const folder = u.searchParams.get('folder') ?? '';
    return json({ layout: null, screens: rows[folder] ?? { 2: null, 3: null }, templates, defaultName: null });
  }));
  stubProp(window, 'open', vi.fn((url: string, target: string, features: string) => { opened.push([url, target, features]); return null; }));
});
afterEach(() => {
  cleanup();
  stopOpening();
  restoreProps();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.skipIf(!reactDevBuild)("main's Screens group", () => {
  it('not shown where screens cannot work (a phone or tablet)', () => {
    show();
    expect(addScreen()).toBeNull();
    expect(screen.queryByRole('group', { name: 'Screens' })).toBeNull();
  });

  it('Add screen opens the lowest free screen as its own pop-up window, with or without a session open', () => {
    asOwner();
    show();
    expect(screen.getByRole('group', { name: 'Screens' })).toBeTruthy();
    const b = addScreen()!;
    expect(b.disabled).toBe(false);
    expect(b.textContent).toBe('Add screen');
    expect(tip(b)).toBe("Open another CodeWorks window for more of this session's windows, to put on another monitor");
    fireEvent.click(b);
    expect(opened).toHaveLength(1);
    expect(opened[0][0]).toBe('/?screen=2');
    expect(opened[0][1]).toBe('_blank');
    expect(opened[0][2]).toMatch(/^noopener,popup,left=-?\d+,top=-?\d+,width=\d+,height=\d+$/);
    expect(chip(2)?.textContent).toBe('Screen 2 · opening…');
    fireEvent.click(addScreen()!);
    expect(opened.map((o) => o[0])).toEqual(['/?screen=2', '/?screen=3']);
    expect(chip(3)?.textContent).toBe('Screen 3 · opening…');
    // Both on their way: nothing more to open.
    expect(addScreen()!.disabled).toBe(true);
    expect(tip(addScreen()!)).toBe('Screen 2 and Screen 3 are both open');
  });

  it('chips by state: open, opening, blocked (a click opens it), and the button off once both are open', () => {
    asOwner();
    useScreens.setState({ entries: { 2: { screen: 2, sessionId: null, layout: null } }, opening: { 3: true } });
    show();
    expect(chip(2)?.textContent).toBe('Screen 2 · open');
    expect(chip(2)?.tagName).toBe('SPAN');
    expect(tip(chip(2)!)).toContain('Move to');
    expect(chip(3)?.textContent).toBe('Screen 3 · opening…');
    expect(addScreen()!.disabled).toBe(true);

    // No hello from Screen 3 in time: the browser blocked it. Its chip opens it with a click (a gesture it allows).
    act(() => useScreens.setState({ opening: {}, blocked: [3] }));
    const c3 = chip(3)!;
    expect(c3.textContent).toBe('Screen 3 · reopen');
    expect(tip(c3)).toBe("The browser blocked the window. Click to open it. To have screens come back by themselves, allow pop-ups for CodeWorks in the browser's site settings.");
    expect(addScreen()!.disabled).toBe(false);
    fireEvent.click(c3);
    expect(opened.map((o) => o[0])).toEqual(['/?screen=3']);
    expect(chip(3)?.textContent).toBe('Screen 3 · opening…');
    expect(useScreens.getState().blocked).toEqual([]);

    // Both open: Add screen is off and says why.
    act(() => useScreens.setState({ opening: {}, entries: { 2: { screen: 2, sessionId: null, layout: null }, 3: { screen: 3, sessionId: 'A', layout: null } } }));
    expect(chip(3)?.textContent).toBe('Screen 3 · open');
    expect(addScreen()!.disabled).toBe(true);
    expect(tip(addScreen()!)).toBe('Screen 2 and Screen 3 are both open');
  });

  it('no screen opened in time counts as blocked after MS.hello', async () => {
    vi.useFakeTimers();
    asOwner();
    show();
    fireEvent.click(addScreen()!);
    expect(chip(2)?.textContent).toBe('Screen 2 · opening…');
    await act(async () => { await vi.advanceTimersByTimeAsync(MS.hello); });
    expect(chip(2)?.textContent).toBe('Screen 2 · reopen');
  });

  it('another CodeWorks window of this browser has the screens: Add screen is off and says so, and no chips', async () => {
    useScreens.setState({ supported: true, joined: false, isOwner: false, blocked: [2], entries: { 3: { screen: 3, sessionId: null, layout: null } } });
    useWorkbook.setState({ sheets: [sheet('A', '/p')], active: 'A' });
    rows['/p'] = { 2: L('conversation', 'activity'), 3: null };
    show();
    await answered();
    const b = addScreen()!;
    expect(b.disabled).toBe(true);
    expect(tip(b)).toBe('Another CodeWorks window in this browser has the screens');
    expect(chip(2)).toBeNull();
    expect(chip(3)).toBeNull();
    expect(asked).toEqual([]);
    fireEvent.click(b);
    expect(opened).toEqual([]);
  });

  it("a closed screen with windows for this project: its chip counts them and brings them back", async () => {
    vi.useFakeTimers();
    asOwner();
    rows['/p'] = { 2: L('conversation', 'timeline'), 3: { cols: [], floats: [{ id: 'f', view: 'activity', size: 33, scale: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] } };
    rows['/q'] = { 2: null, 3: null };
    useWorkbook.setState({ sheets: [sheet('A', '/p'), sheet('B', '/q')], active: 'A' });
    show();
    await answered();
    expect(asked).toEqual([`?folder=${encodeURIComponent('/p')}`]);
    expect(chip(2)?.textContent).toBe('Screen 2 · 2 windows');
    expect(chip(3)?.textContent).toBe('Screen 3 · 1 window');
    expect(tip(chip(2)!)).toBe('Screen 2 is closed. Click to open it with its 2 windows for this project.');
    // Another project: its own rows (nothing parked there), never the last project's counts while they are asked for.
    act(() => useWorkbook.setState({ active: 'B' }));
    expect(chip(2)).toBeNull();
    await answered();
    expect(asked.at(-1)).toBe(`?folder=${encodeURIComponent('/q')}`);
    expect(chip(2)).toBeNull();
    expect(chip(3)).toBeNull();
    act(() => useWorkbook.setState({ active: 'A' }));
    await answered();
    expect(chip(2)?.textContent).toBe('Screen 2 · 2 windows');
    // Blocked at the last start: that comes first (the same click opens it).
    act(() => useScreens.setState({ blocked: [2] }));
    expect(chip(2)?.textContent).toBe('Screen 2 · reopen');
    act(() => useScreens.setState({ blocked: [] }));
    expect(chip(2)?.textContent).toBe('Screen 2 · 2 windows');
    fireEvent.click(chip(2)!);
    expect(opened.map((o) => o[0])).toEqual(['/?screen=2']);
    expect(chip(2)?.textContent).toBe('Screen 2 · opening…');
  });

  it('counted again when a screen opens or closes, again a moment later (its last save), and after a template', async () => {
    vi.useFakeTimers();
    asOwner();
    rows['/p'] = { 2: L('conversation', 'activity', 'timeline'), 3: null };
    useWorkbook.setState({ sheets: [sheet('A', '/p')], active: 'A' });
    show();
    await answered();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(asked).toHaveLength(2);
    act(() => useScreens.setState({ entries: { 2: { screen: 2, sessionId: 'A', layout: null } } }));
    await answered();
    expect(asked).toHaveLength(3);
    expect(chip(2)?.textContent).toBe('Screen 2 · open');

    // Screen 2 closes: counted at once, but its last change (Activity moved back to main) is saved as its page goes.
    act(() => useScreens.setState({ entries: {} }));
    await answered();
    expect(asked).toHaveLength(4);
    expect(chip(2)?.textContent).toBe('Screen 2 · 3 windows');
    rows['/p'] = { 2: L('conversation', 'timeline'), 3: null };
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(asked).toHaveLength(5);
    expect(chip(2)?.textContent).toBe('Screen 2 · 2 windows');

    // A template wrote Screen 3's row while it was closed.
    rows['/p'] = { 2: L('conversation', 'timeline'), 3: L('preview') };
    act(() => recountScreens());
    await answered();
    expect(asked).toHaveLength(6);
    expect(chip(3)?.textContent).toBe('Screen 3 · 1 window');
  });

  it('an interview: its screens start empty and are never saved, so nothing is counted', async () => {
    asOwner();
    rows['/p'] = { 2: L('conversation', 'activity'), 3: null };
    useWorkbook.setState({ sheets: [sheet('I', '/p', { ownLayout: true })], active: 'I' });
    show();
    await answered();
    expect(asked).toEqual([]);
    expect(chip(2)).toBeNull();
    // A blocked screen still offers its chip.
    act(() => useScreens.setState({ blocked: [2] }));
    expect(chip(2)?.textContent).toBe('Screen 2 · reopen');
  });
});

describe.skipIf(!reactDevBuild)("main's ribbon and title bar with screens (Shell.tsx)", () => {
  const prompt = { question: 'Run it?', context: [], canCancel: true, signature: 's1', choices: [{ key: '1', label: 'Yes', selected: true }, { key: '2', label: 'No', selected: false }] };
  const mainShell = () => render(createElement(Shell));
  const groups = () => screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'));

  beforeEach(() => {
    asOwner();
    useApp.setState({ sessions: [], newVersion: false, settings: { theme: 'light' } as never, limits: null });
    stubProp(window, 'matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    stubProp(window, 'alert', vi.fn());
    go({ page: 'sessions' });
  });

  it('starts the screens once, and the Screens group comes right after Windows', async () => {
    const { unmount } = mainShell();
    expect([sh.starts, sh.stops]).toEqual([1, 0]);
    expect(groups()).toEqual(['Windows', 'Screens', 'Layout templates', 'Answer Claude']);
    // Enabled with no session open (a screen can wait for one).
    expect(addScreen()!.disabled).toBe(false);
    await answered();
    unmount();
    expect(sh.stops).toBe(1);
  });

  it('Save as template keeps what the open screens show; Apply template goes to every screen, then counts again', async () => {
    useWorkbook.setState({ sheets: [sheet('A', '/p')], active: 'A' });
    templates = { T1: { ...L('terminal'), screens: { 2: L('activity') } } };
    sh.template = { ...L('conversation'), screens: { 2: L('timeline') } };
    stubProp(window, 'prompt', () => 'T1');
    mainShell();
    await answered();
    fireEvent.click(screen.getByRole('button', { name: 'Save as template' }));
    await answered();
    expect(writes).toEqual([{ path: '/api/layout-templates', body: { name: 'T1', layout: sh.template } }]);

    const before = asked.length;
    fireEvent.click(screen.getByRole('button', { name: /Apply template/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'T1' }));
    await answered();
    expect(sh.applied).toEqual([[useWorkbook.getState().sheets[0], templates.T1]]);
    expect(asked.length).toBe(before + 1);
  });

  it('Allow answers what a Conversation window shows, on this window or another screen', async () => {
    useApp.setState({ sessions: [{ id: 'A', name: 'alpha', status: 'needs_input', cwd: '/p', tmux: 'cw-a' } as never] });
    useWorkbook.setState({ sheets: [sheet('A', '/p')], active: 'A' });
    sh.shown = prompt;
    mainShell();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await answered();
    expect(sh.answered).toEqual([['cw-a', prompt, prompt.choices[0]]]);
    expect(window.alert).not.toHaveBeenCalled();
  });

  it('Reload: the screens wait for main; New version: they reload too', () => {
    mainShell();
    fireEvent.click(screen.getByRole('button', { name: 'Reload CodeWorks (same as Ctrl+R)' }));
    expect(sh.reloads).toEqual([false]);
    act(() => useApp.setState({ newVersion: true }));
    fireEvent.click(screen.getByRole('button', { name: /New version available · Reload/ }));
    expect(sh.reloads).toEqual([false, true]);
  });

  it('theme and text size: saved, then the other windows (the screens) are told to read the settings again', async () => {
    const told: string[] = [];
    const off = subscribe((m) => told.push(m.t));
    go({ page: 'settings' });
    mainShell();
    for (const name of ['Dark', 'Light', /^Bigger/, 'Smaller', 'Automatic']) {
      fireEvent.click(screen.getByRole('button', { name }));
      await answered();
    }
    off();
    expect(writes.map((w) => w.body)).toEqual([{ theme: 'dark' }, { theme: 'light' }, { uiScale: 1.1 }, { uiScale: 1 }, { uiScale: 0 }]);
    expect(told).toEqual(['settings', 'settings', 'settings', 'settings', 'settings']);
  });
});
