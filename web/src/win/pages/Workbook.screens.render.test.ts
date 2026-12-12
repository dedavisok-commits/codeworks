import { describe, it, expect, afterEach, beforeAll, beforeEach, vi, type MockInstance } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet, ViewKind, Win } from '../workbook';
import type { ScreenNo } from '../screens/protocol';
import type { ScreenEntry } from '../screens/registry';
import { winsOf } from '../docking';

// The worksheet in the main window and in Screen 2/3: Move to, the screens' empty states, Layout; and
// main's fallback worksheet when its project's row is read at last.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.screens.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
let handler: (path: string, opts: { method?: string; body?: unknown }) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  // The tab bar's Also here note asks for its session's folder mates (parts/FolderMates.tsx), and the page keeps the console
  // jobs waiting for approval fresh (parts/consoleJobs.ts): not among the calls checked here. The account names (parts/AccountTag.tsx) load the same way.
  return { ...real, api: vi.fn(async (path: string, opts: { method?: string; body?: unknown } = {}) => { if (!path.endsWith('/mates') && path !== '/api/console/jobs' && path !== '/api/accounts') calls.push({ path, ...opts }); return handler(path, opts); }) };
});

type Moved = { ok: true } | { ok: false; reason: string };
// The screens' own runtime is tested in screens/*.test.ts. Here: the real registry and protocol (SCREEN set per test),
// and stand-ins for opening a screen, moving a window and finding a view on another screen.
const openScreen = vi.fn((n?: 2 | 3): 2 | 3 | null => n ?? null);
const waitForScreen = vi.fn(async (_n: 2 | 3, _ms: number) => true);
const moveToScreen = vi.fn(async (_sessionId: string, _winId: string, _to: ScreenNo): Promise<Moved> => ({ ok: true }));
const ensureView = vi.fn(async (_view: ViewKind) => undefined);
/** `../screens` for one load (see load): registered with doMock, since a hoisted vi.mock keeps its first result. */
const screensModule = async () => ({
  ...(await import('../screens/protocol')),
  ...(await import('../screens/registry')),
  openScreen: (n?: 2 | 3) => openScreen(n),
  waitForScreen: (n: 2 | 3, ms: number) => waitForScreen(n, ms),
  moveToScreen: (s: string, w: string, to: ScreenNo) => moveToScreen(s, w, to),
  ensureView: (v: ViewKind) => ensureView(v),
});
const insertIntoMessageBox = vi.fn(async (_sessionId: string, _text: string) => true);
vi.mock('../parts/messageBox', () => ({ insertIntoMessageBox: (id: string, text: string) => insertIntoMessageBox(id, text) }));
// The tabs' status lines ask the server for each session's step every 10 s: not part of what these checks count.
vi.mock('../parts/statusLine', async (orig) => ({ ...(await orig<typeof import('../parts/statusLine')>()), useStepBriefs: () => ({}) }));

/** Windows with unsaved edits (the Files editor marks itself `data-unsaved`). */
const unsaved = new Set<string>();
// What a window shows is tested elsewhere (views.render.test.ts): a stand-in that says its kind.
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return { ViewBody: (p: { kind: string; winId: string }) => h('div', { 'data-testid': `body-${p.kind}`, 'data-unsaved': unsaved.has(p.winId) ? 'true' : undefined }, p.kind) };
});
vi.mock('../Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/ContextGauge', () => ({ TabGauge: () => null }));

const P = '/srv/www/test';
const S1 = { id: 'S1', tmux: 'cw-test-1', name: 'alpha', project: 'test', cwd: P, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const W = (id: string, view: ViewKind): Win => ({ id, view, size: 50, scale: 1 });
const L = (...ws: Win[]): Layout => (ws.length ? { cols: [{ id: 'c1', size: 100, windows: ws }] } : { cols: [] });
const sheet = (layout: Layout, extra: Partial<Sheet> = {}): Sheet => ({ sessionId: 'S1', tmux: 'cw-test-1', cwd: P, layout, ...extra });
const entry = (n: ScreenNo, layout: Layout = L(), sessionId = 'S1'): ScreenEntry => ({ screen: n, sessionId, layout });
const viewsIn = (l: Layout) => [...l.cols.flatMap((c) => c.windows), ...(l.floats ?? [])].map((w) => w.view);

/**
 * Each loaded copy's flushSaves. A copy's layout saves wait 800 ms (workbook.ts persist), so one a test left waiting
 * would otherwise land in a later test's calls; afterEach sends them while their own test ends.
 */
const pendingSaves: Array<() => void> = [];

/** A fresh copy of the page and its stores, as window `n` (1 = main) loads them. */
async function load(n: ScreenNo = 1) {
  vi.resetModules();
  vi.doMock('../screens/protocol', async (orig) => ({ ...(await orig<typeof import('../screens/protocol')>()), SCREEN: n }));
  vi.doMock('../screens', screensModule);
  const page = await import('./Workbook');
  const { default: LayoutPicker } = await import('../parts/LayoutPicker');
  const { useWorkbook, flushSaves } = await import('../workbook');
  pendingSaves.push(flushSaves);
  const { useScreens } = await import('../screens/registry');
  const { useApp } = await import('../../store/app');
  const { useNav } = await import('../nav');
  const { useHelpOverlay } = await import('../../help/open');
  const { HelpOverlay } = await import('./Help');
  const { FluentProvider, webLightTheme } = await import('@fluentui/react-components');
  const fluent = (el: ReactElement) => render(createElement(FluentProvider, { theme: webLightTheme }, el));
  return {
    ...page, useWorkbook, useScreens, useApp, useNav, useHelpOverlay,
    show: (mode?: 'main' | 'screen') => fluent(createElement(page.default, mode ? { mode } : {})),
    /** The page with Help over it, as ScreenShell shows them on Screen 2 and 3. */
    showWithHelp: () => fluent(createElement('div', null, createElement(page.default, { mode: 'screen' }), createElement(HelpOverlay))),
    picker: () => fluent(createElement(LayoutPicker, { sessionId: 'S1' })),
  };
}
type Page = Awaited<ReturnType<typeof load>>;

/** Main, leading the screens, with Screen 2 open (showing S1) and Screen 3 closed. */
async function mainWith(layout: Layout = L(W('wc', 'conversation'), W('wf', 'files'))): Promise<Page> {
  const m = await load(1);
  m.useApp.setState({ sessions: [S1] });
  m.useWorkbook.setState({ sheets: [sheet(layout)], active: 'S1' });
  m.useScreens.setState({ supported: true, joined: true, isOwner: true, entries: { 2: entry(2) } });
  return m;
}

const frameOf = (winId: string) => document.querySelector(`[data-win-id="${winId}"]`) as HTMLElement;
// Menu items by their text (role queries are slow on menus this long).
const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const findItem = (text: string) => items().find((el) => el.textContent === text) ?? null;
function item(text: string) {
  const el = findItem(text);
  if (!el) throw new Error(`No menu item "${text}" among: ${items().map((x) => x.textContent).join(' | ')}`);
  return el;
}
/** Open a window's title menu (returns once its items show). */
async function windowMenu(winId: string) {
  fireEvent.click(within(frameOf(winId)).getByRole('button', { name: 'Choose what this window shows' }));
  await waitFor(() => item('Timeline & notes'));
}
/** Open a window's title menu › Move to (returns once its items show). */
async function moveMenu(winId: string) {
  await windowMenu(winId);
  fireEvent.click(item('Move to'));
  await waitFor(() => expect(items().some((el) => el.textContent?.startsWith('Screen 3'))).toBe(true));
}
/** Move to's three items: their text, and whether they are disabled. */
const labels = () => ['Main', 'Screen 2', 'Screen 3'].map((n) => {
  const el = items().find((x) => x.textContent?.startsWith(n));
  return el ? `${el.textContent}${el.getAttribute('aria-disabled') === 'true' ? ' [disabled]' : ''}` : `${n}: missing`;
});
const message = () => screen.getByTestId('sheet-message').textContent;

let confirmSpy: MockInstance<(message?: string) => boolean>;
// The first load compiles the page and Fluent's menus: done once here, so no test's time limit pays for it.
beforeAll(async () => { await load(1); }, 60_000);
beforeEach(() => {
  calls.length = 0; unsaved.clear();
  handler = () => ({});
  for (const f of [openScreen, waitForScreen, moveToScreen, ensureView, insertIntoMessageBox]) f.mockClear();
  openScreen.mockImplementation((n?: 2 | 3) => n ?? null);
  waitForScreen.mockImplementation(async () => true);
  moveToScreen.mockImplementation(async () => ({ ok: true }));
  insertIntoMessageBox.mockImplementation(async () => true);
  confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
  // jsdom has no ResizeObserver (the floating windows and Fluent use it) and no Element.scrollTo (the Layout wheels).
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  (Element.prototype as unknown as { scrollTo: () => void }).scrollTo = () => undefined;
  sessionStorage.clear(); localStorage.clear();
});
afterEach(() => {
  cleanup();
  for (const flush of pendingSaves.splice(0)) flush();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock('../screens/protocol');
  vi.doUnmock('../screens');
  delete (Element.prototype as unknown as { scrollTo?: () => void }).scrollTo;
});

describe.skipIf(!reactDevBuild)('window menu › Move to', () => {
  it('in the main window that leads the screens: here is disabled, an open screen by name, a closed one opens', async () => {
    const m = await mainWith();
    m.show();
    await moveMenu('wc');
    expect(labels()).toEqual(['Main (here) [disabled]', 'Screen 2', 'Screen 3 (opens it)']);
    fireEvent.click(item('Main (here)'));
    await new Promise((r) => setTimeout(r, 0));
    expect(moveToScreen).not.toHaveBeenCalled();
  });

  it('is not offered where screens do not work, or in a second main window (the first one leads)', async () => {
    const m = await mainWith();
    m.useScreens.setState({ isOwner: false });
    m.show();
    await windowMenu('wc');
    expect(findItem('Move to')).toBeNull();
    cleanup();
    m.useScreens.setState({ isOwner: true, supported: false });
    m.show();
    await windowMenu('wc');
    expect(findItem('Move to')).toBeNull();
  });

  it('on Screen 2: Main while main is there, Screen 2 (here) disabled, Screen 3 opens', async () => {
    const m = await load(2);
    m.useApp.setState({ sessions: [S1] });
    m.useWorkbook.setState({ sheets: [sheet(L(W('wa', 'activity')))], active: 'S1' });
    m.useScreens.setState({ supported: true, joined: true, isOwner: false, entries: { 1: entry(1) } });
    m.show('screen');
    await moveMenu('wa');
    expect(labels()).toEqual(['Main', 'Screen 2 (here) [disabled]', 'Screen 3 (opens it)']);
    // Main has gone (it closed, or is reloading): it can't take the window.
    act(() => m.useScreens.setState({ entries: {} }));
    expect(labels()).toEqual(['Main [disabled]', 'Screen 2 (here) [disabled]', 'Screen 3 (opens it)']);
    act(() => m.useScreens.setState({ entries: { 1: entry(1), 3: entry(3) } }));
    expect(labels()).toEqual(['Main', 'Screen 2 (here) [disabled]', 'Screen 3']);
    fireEvent.click(item('Main'));
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wa', 1));
    expect(openScreen).not.toHaveBeenCalled();
  });

  it('an open screen: the window moves; nothing is opened and nothing asks', async () => {
    const m = await mainWith();
    m.show();
    await moveMenu('wc');
    fireEvent.click(item('Screen 2'));
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wc', 2));
    expect(openScreen).not.toHaveBeenCalled();
    expect(waitForScreen).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('sheet-message')).toBeNull();
  });

  it('a closed screen is opened inside the click (so the browser allows it), waited for, then the window moves', async () => {
    const m = await mainWith();
    m.show();
    await moveMenu('wc');
    fireEvent.click(item('Screen 3 (opens it)'));
    expect(openScreen).toHaveBeenCalledWith(3); // synchronously, during the click
    expect(waitForScreen).toHaveBeenCalledWith(3, 6000); // MS.hello + 2 s
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wc', 3));
    expect(openScreen).toHaveBeenCalledTimes(1);
  });

  it('says so when the screen did not open, or could not be opened from here, and moves nothing', async () => {
    const m = await mainWith();
    m.show();
    waitForScreen.mockImplementation(async () => false);
    await moveMenu('wc');
    fireEvent.click(item('Screen 3 (opens it)'));
    await waitFor(() => expect(message()).toBe('Screen 3 did not open. If the browser blocked it, allow pop-ups for CodeWorks and try again.'));
    expect(moveToScreen).not.toHaveBeenCalled();
    openScreen.mockImplementation(() => null);
    waitForScreen.mockClear();
    await moveMenu('wc');
    fireEvent.click(item('Screen 3 (opens it)'));
    await waitFor(() => expect(message()).toBe("Screen 3 can't be opened from this window."));
    expect(waitForScreen).not.toHaveBeenCalled();
    expect(moveToScreen).not.toHaveBeenCalled();
  });

  it("a move that fails shows why in the worksheet's message bar", async () => {
    const m = await mainWith();
    m.show();
    moveToScreen.mockImplementation(async () => ({ ok: false, reason: "Screen 2 didn't answer." }));
    await moveMenu('wc');
    fireEvent.click(item('Screen 2'));
    await waitFor(() => expect(message()).toBe("Couldn't move the window: Screen 2 didn't answer."));
  });

  it('a window with unsaved edits asks first; No keeps it here', async () => {
    const m = await mainWith();
    unsaved.add('wf');
    m.show();
    confirmSpy.mockReturnValue(false);
    await moveMenu('wf');
    fireEvent.click(item('Screen 3 (opens it)'));
    expect(confirmSpy).toHaveBeenCalledWith('This window has unsaved changes. Moving it to another screen loses them. Move it anyway?');
    await new Promise((r) => setTimeout(r, 0));
    expect(openScreen).not.toHaveBeenCalled();
    expect(moveToScreen).not.toHaveBeenCalled();
    confirmSpy.mockReturnValue(true);
    await moveMenu('wf');
    fireEvent.click(item('Screen 2'));
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wf', 2));
    // Only the window that has them asks.
    confirmSpy.mockClear();
    await moveMenu('wc');
    fireEvent.click(item('Screen 2'));
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wc', 2));
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});

describe.skipIf(!reactDevBuild)("the title bar's move button (2026-11-09)", () => {
  /** A window's move button (by its tooltip's words, which are its name), or null. */
  const moveBtn = (winId: string) => within(frameOf(winId)).queryByTestId('move-button');
  const nameOf = (el: Element | null) => el?.getAttribute('aria-label') ?? null;
  /** On a screen: S1's worksheet showing `layout`, with these other windows open. */
  async function screenWith(n: 2 | 3, entries: Partial<Record<ScreenNo, ScreenEntry>>, layout: Layout = L(W('wa', 'activity'))): Promise<Page> {
    const m = await load(n);
    m.useApp.setState({ sessions: [S1] });
    m.useWorkbook.setState({ sheets: [sheet(layout)], active: 'S1' });
    m.useScreens.setState({ supported: true, joined: true, isOwner: false, entries });
    return m;
  }
  /** Click the move button that opens a menu, and give the menu's items: their text, and whether they are disabled. */
  async function moveMenuOf(winId: string) {
    fireEvent.click(moveBtn(winId)!);
    const menu = await screen.findByTestId('move-menu');
    return [...menu.querySelectorAll('[role="menuitem"]')].map((el) => `${el.textContent}${el.getAttribute('aria-disabled') === 'true' ? ' [disabled]' : ''}`);
  }

  it('moveTargets: from Main the open screens, or Screen 2 (it opens); from a screen Main, and the other screen while it is open', async () => {
    const { moveTargets } = await load(1);
    const e = (...ns: ScreenNo[]) => Object.fromEntries(ns.map((n) => [n, entry(n)]));
    const short = (here: ScreenNo, ...ns: ScreenNo[]) => moveTargets(here, e(...ns)).map((t) => `${t.n}${t.ready ? '' : ' not ready'}${t.opens ? ' opens' : ''}`);
    expect(short(1)).toEqual(['2 opens']);
    expect(short(1, 2)).toEqual(['2']);
    expect(short(1, 3)).toEqual(['3']);
    expect(short(1, 2, 3)).toEqual(['2', '3']);
    expect(short(2, 1)).toEqual(['1']);
    expect(short(2)).toEqual(['1 not ready']);
    expect(short(2, 1, 3)).toEqual(['1', '3']);
    expect(short(2, 3)).toEqual(['1 not ready', '3']);
    expect(short(3, 1)).toEqual(['1']);
    expect(short(3, 1, 2)).toEqual(['1', '2']);
  });

  it('shows where Move to shows: not where screens do not work, nor in a second main window; Move to stays in the menu', async () => {
    const m = await mainWith();
    m.show();
    expect(nameOf(moveBtn('wc'))).toBe('Move this window to Screen 2');
    expect(nameOf(moveBtn('wf'))).toBe('Move this window to Screen 2');
    await windowMenu('wc');
    expect(findItem('Move to')).not.toBeNull();
    cleanup();
    m.useScreens.setState({ isOwner: false });
    m.show();
    expect(moveBtn('wc')).toBeNull();
    cleanup();
    m.useScreens.setState({ isOwner: true, supported: false });
    m.show();
    expect(moveBtn('wc')).toBeNull();
  });

  it('sits beside the text size buttons, is a real button the keyboard reaches, and has its words as its name', async () => {
    const m = await mainWith();
    m.show();
    const btn = moveBtn('wc')!;
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.getAttribute('tabindex')).not.toBe('-1');
    expect(within(frameOf('wc')).getByRole('button', { name: 'Move this window to Screen 2' })).toBe(btn);
    expect(btn.nextElementSibling?.getAttribute('aria-label')).toBe('Smaller text in this window');
  });

  it('on Main with Screen 2 open: one click moves the window there; nothing opens, nothing asks', async () => {
    const m = await mainWith();
    m.show();
    fireEvent.click(moveBtn('wc')!);
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wc', 2));
    expect(openScreen).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('move-menu')).toBeNull();
  });

  it('on Main with no screen open: Screen 2 opens inside the click, is waited for, then the window moves', async () => {
    const m = await mainWith();
    m.useScreens.setState({ entries: {} });
    m.show();
    expect(nameOf(moveBtn('wc'))).toBe('Move this window to Screen 2 (opens it)');
    fireEvent.click(moveBtn('wc')!);
    expect(openScreen).toHaveBeenCalledWith(2); // synchronously, during the click
    expect(waitForScreen).toHaveBeenCalledWith(2, 6000);
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wc', 2));
  });

  it('a blocked pop-up or a failed move says why in the message bar, as Move to does', async () => {
    const m = await mainWith();
    m.useScreens.setState({ entries: {} });
    m.show();
    waitForScreen.mockImplementation(async () => false);
    fireEvent.click(moveBtn('wc')!);
    await waitFor(() => expect(message()).toBe('Screen 2 did not open. If the browser blocked it, allow pop-ups for CodeWorks and try again.'));
    expect(moveToScreen).not.toHaveBeenCalled();
    act(() => m.useScreens.setState({ entries: { 2: entry(2) } }));
    moveToScreen.mockImplementation(async () => ({ ok: false, reason: "Screen 2 didn't answer." }));
    fireEvent.click(moveBtn('wc')!);
    await waitFor(() => expect(message()).toBe("Couldn't move the window: Screen 2 didn't answer."));
  });

  it('unsaved changes ask first, as Move to does; No keeps the window here', async () => {
    const m = await mainWith();
    unsaved.add('wf');
    m.show();
    confirmSpy.mockReturnValue(false);
    fireEvent.click(moveBtn('wf')!);
    expect(confirmSpy).toHaveBeenCalledWith('This window has unsaved changes. Moving it to another screen loses them. Move it anyway?');
    await new Promise((r) => setTimeout(r, 0));
    expect(moveToScreen).not.toHaveBeenCalled();
  });

  it('on Main with only Screen 3 open: one click to Screen 3', async () => {
    const m = await mainWith();
    m.useScreens.setState({ entries: { 3: entry(3) } });
    m.show();
    expect(nameOf(moveBtn('wc'))).toBe('Move this window to Screen 3');
    fireEvent.click(moveBtn('wc')!);
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wc', 3));
  });

  it('on Main with Screen 2 and 3 open: the click opens a small menu of the two', async () => {
    const m = await mainWith();
    m.useScreens.setState({ entries: { 2: entry(2), 3: entry(3) } });
    m.show();
    expect(nameOf(moveBtn('wc'))).toBe('Move this window to another screen');
    expect(moveBtn('wc')!.getAttribute('aria-haspopup')).toBe('menu');
    expect(await moveMenuOf('wc')).toEqual(['Screen 2', 'Screen 3']);
    expect(moveToScreen).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId('move-menu')).getByText('Screen 3'));
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wc', 3));
    expect(openScreen).not.toHaveBeenCalled();
  });

  it('on Screen 2: one click to Main; greyed out while Main is not there; with Screen 3 open, a menu of Main and Screen 3', async () => {
    const m = await screenWith(2, { 1: entry(1) });
    m.show('screen');
    expect(nameOf(moveBtn('wa'))).toBe('Move this window to Main');
    fireEvent.click(moveBtn('wa')!);
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wa', 1));
    expect(openScreen).not.toHaveBeenCalled();
    moveToScreen.mockClear();
    act(() => m.useScreens.setState({ entries: {} }));
    expect(nameOf(moveBtn('wa'))).toBe("Move this window to Main (the main window isn't there right now)");
    expect(moveBtn('wa')!.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(moveBtn('wa')!);
    await new Promise((r) => setTimeout(r, 0));
    expect(moveToScreen).not.toHaveBeenCalled();
    act(() => m.useScreens.setState({ entries: { 1: entry(1), 3: entry(3) } }));
    expect(nameOf(moveBtn('wa'))).toBe('Move this window to another screen');
    expect(await moveMenuOf('wa')).toEqual(['Main', 'Screen 3']);
    fireEvent.click(within(screen.getByTestId('move-menu')).getByText('Main'));
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wa', 1));
  });

  it('on Screen 3: Main alone is one click; with Screen 2 open, a menu of Main and Screen 2 (Main greyed out while gone)', async () => {
    const m = await screenWith(3, { 1: entry(1) });
    m.show('screen');
    expect(nameOf(moveBtn('wa'))).toBe('Move this window to Main');
    act(() => m.useScreens.setState({ entries: { 2: entry(2) } }));
    expect(await moveMenuOf('wa')).toEqual(['Main [disabled]', 'Screen 2']);
    fireEvent.click(within(screen.getByTestId('move-menu')).getByText('Screen 2'));
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wa', 2));
  });

  it('a window group: the button moves its front window, and says so', async () => {
    const group: Win = { ...W('wg', 'files'), tabs: [{ id: 'wn', view: 'notepad', scale: 1 }], front: 'wn' };
    const m = await mainWith(L(W('wc', 'conversation'), group));
    m.show();
    const btn = within(document.querySelector('[data-spot="wg"]') as HTMLElement).getByTestId('move-button');
    expect(nameOf(btn)).toBe('Move Notepad (the front tab) to Screen 2');
    fireEvent.click(btn);
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wn', 2));
  });

  it('a floating window has it too', async () => {
    const m = await mainWith({ ...L(W('wc', 'conversation')), floats: [{ ...W('wt', 'timeline'), x: 0.3, y: 0.4, w: 0.3, h: 0.3 }] });
    m.show();
    const float = screen.getByTestId('float-window');
    const btn = within(float).getByTestId('move-button');
    expect(nameOf(btn)).toBe('Move this window to Screen 2');
    fireEvent.click(btn);
    await waitFor(() => expect(moveToScreen).toHaveBeenCalledWith('S1', 'wt', 2));
  });
});

describe.skipIf(!reactDevBuild)('window menu › Help for this window', () => {
  it('in the main window: the Help page at the topic named after the window\'s kind, with the way back to the worksheet', async () => {
    const m = await mainWith();
    m.useNav.setState({ route: { page: 'sessions' } });
    m.show();
    await windowMenu('wf');
    fireEvent.click(item('Help for this window'));
    expect(m.useNav.getState().route).toEqual({ page: 'help', params: { topic: 'files', from: 'sessions' } });
    expect(m.useHelpOverlay.getState().place).toBeNull();
    await windowMenu('wc');
    fireEvent.click(item('Help for this window'));
    expect(m.useNav.getState().route.params).toEqual({ topic: 'conversation', from: 'sessions' });
  });

  it('on Screen 2 (no menu bar there): Help opens over the screen at that topic, and main\'s page is left alone', async () => {
    const m = await load(2);
    m.useApp.setState({ sessions: [S1] });
    m.useWorkbook.setState({ sheets: [sheet(L(W('wa', 'activity')))], active: 'S1' });
    m.useScreens.setState({ supported: true, joined: true, isOwner: false, entries: { 1: entry(1) } });
    m.useNav.setState({ route: { page: 'home' } });
    m.showWithHelp();
    await windowMenu('wa');
    fireEvent.click(item('Help for this window'));
    expect(m.useHelpOverlay.getState().place).toEqual({ topic: 'activity' });
    expect(m.useNav.getState().route).toEqual({ page: 'home' });
    // Help has the keyboard now, not the window menu under it: Esc closes Help, and the focus goes back to that menu.
    const dialog = await screen.findByRole('dialog', { name: 'Help' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(m.useHelpOverlay.getState().place).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(frameOf('wa')).getByRole('button', { name: 'Choose what this window shows' })));
    expect(findItem('Help for this window')).toBeNull(); // the menu stayed shut
  });

  it('on a window of a kind this build doesn\'t know (a newer build\'s): the windows topic at its part about such windows, never "no help for this"', async () => {
    const newer = 'gadget' as ViewKind;
    const m = await mainWith(L(W('wc', 'conversation'), W('wg', newer)));
    m.useNav.setState({ route: { page: 'sessions' } });
    m.show();
    expect(within(frameOf('wg')).getByRole('button', { name: 'Choose what this window shows' }).textContent).toBe('Needs a newer CodeWorks');
    await windowMenu('wg');
    fireEvent.click(item('Help for this window'));
    expect(m.useNav.getState().route).toEqual({ page: 'help', params: { topic: 'windows', anchor: 'a-window-that-needs-a-newer-codeworks', from: 'sessions' } });

    // On Screen 2, Help opens over the screen at that same place, and shows the topic (no "No help for this yet").
    cleanup();
    const s2 = await load(2);
    s2.useApp.setState({ sessions: [S1] });
    s2.useWorkbook.setState({ sheets: [sheet(L(W('wg', newer)))], active: 'S1' });
    s2.useScreens.setState({ supported: true, joined: true, isOwner: false, entries: { 1: entry(1) } });
    s2.showWithHelp();
    await windowMenu('wg');
    fireEvent.click(item('Help for this window'));
    expect(s2.useHelpOverlay.getState().place).toEqual({ topic: 'windows', anchor: 'a-window-that-needs-a-newer-codeworks' });
    const dialog = await screen.findByRole('dialog', { name: 'Help' });
    expect(within(dialog).getByTestId('help-topic').getAttribute('data-topic')).toBe('windows');
    expect(within(dialog).queryByTestId('help-missing')).toBeNull();
    expect(dialog.querySelector('#help-a-a-window-that-needs-a-newer-codeworks')).not.toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('the worksheet on a screen', () => {
  it('before main has said, with no session in main, and while it opens one: says which, with no worksheet tabs', async () => {
    const m = await load(2);
    m.useApp.setState({ sessions: [S1] });
    m.useScreens.setState({ supported: true, joined: true });
    m.show('screen');
    expect(screen.getByTestId('screen-empty').textContent).toBe('Waiting for the main CodeWorks window…');
    act(() => m.useScreens.setState({ follow: { t: 'follow', owner: 'o1', sheets: [], active: null } }));
    expect(screen.getByTestId('screen-empty').textContent).toContain('No session open in the main window.');
    act(() => m.useScreens.setState({ follow: { t: 'follow', owner: 'o1', sheets: [{ sessionId: 'S1', tmux: 'cw-test-1', cwd: P, interview: false, conversation: true }], active: 'S1' } }));
    expect(screen.getByTestId('screen-empty').textContent).toBe('Opening alpha…');
    expect(screen.queryByText('No sessions open')).toBeNull(); // main's page, with its Go to Home
    expect(document.querySelector('footer')).toBeNull();
  });

  it('a session with nothing on this screen yet says how to add some; no worksheet tabs', async () => {
    const m = await load(3);
    m.useApp.setState({ sessions: [S1] });
    m.useWorkbook.setState({ sheets: [sheet(L())], active: 'S1' });
    m.show('screen');
    const empty = screen.getByTestId('screen-empty');
    expect(empty.textContent).toContain('Nothing on Screen 3 for alpha yet.');
    expect(empty.textContent).toContain("Use Add window above, or a window's menu › Move to › Screen 3.");
    expect(screen.queryAllByTestId('sheet-tab')).toHaveLength(0);
    expect(document.querySelector('footer')).toBeNull();
    // A floating window is something on it.
    act(() => m.addWindow('notepad'));
    expect(screen.queryByTestId('screen-empty')).toBeNull();
    expect(screen.getByTestId('body-notepad')).toBeTruthy();
    expect(screen.getByText('No docked windows')).toBeTruthy();
    // The screen's page is the one its shell asks for (mode="screen"); without it the page is main's.
    cleanup();
    act(() => m.useWorkbook.setState({ sheets: [sheet(L())] }));
    m.show();
    expect(screen.queryByTestId('screen-empty')).toBeNull();
    expect(screen.getAllByTestId('sheet-tab')).toHaveLength(1);
  });

  it('a window floating on an empty screen docks only in the middle of the grid (its first column); elsewhere it floats, and past the edge it snaps', async () => {
    // Changed on purpose (win11-windows D5): before, anywhere on an empty grid docked, so a float there couldn't be moved.
    const m = await load(2);
    m.useApp.setState({ sessions: [S1] });
    const float = { ...W('wf', 'conversation'), x: 0.3, y: 0.2, w: 0.36, h: 0.55 };
    m.useWorkbook.setState({ sheets: [sheet({ cols: [], floats: [float] })], active: 'S1' });
    m.show('screen');
    // jsdom lays nothing out and has no pointer capture: the grid gets a size, and capturing does nothing.
    const box = { left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600, x: 0, y: 0 };
    vi.spyOn(screen.getByTestId('sheet-grid'), 'getBoundingClientRect').mockReturnValue({ ...box, toJSON: () => box } as DOMRect);
    const proto = Element.prototype as unknown as { setPointerCapture?: () => void };
    const hadCapture = 'setPointerCapture' in proto;
    if (!hadCapture) proto.setPointerCapture = () => undefined;
    try {
      const head = () => frameOf('wf').firstElementChild as HTMLElement; // the window's header is its drag handle
      const fl = () => m.useWorkbook.getState().sheets[0].layout.floats?.[0];
      // Dropped beside the grid (past its right edge, on the screen's bar): it snaps to the right half, nothing is docked.
      fireEvent.pointerDown(head(), { button: 0, clientX: 400, clientY: 150, pointerId: 1 });
      fireEvent.pointerMove(window, { clientX: 1200, clientY: 300, pointerId: 1 });
      expect(screen.queryByTestId('dock-zone')).toBeNull();
      expect(screen.getByTestId('snap-label').textContent).toBe('Right half');
      fireEvent.pointerUp(window, { clientX: 1200, clientY: 300, pointerId: 1 });
      expect(m.useWorkbook.getState().sheets[0].layout.cols).toEqual([]);
      expect(fl()).toMatchObject({ id: 'wf', x: 0.5, y: 0, w: 0.5, h: 1, snapped: { w: 0.36, h: 0.55 } });
      // On the grid away from the middle: the guide shows where docking is, and the window floats where it is let go.
      fireEvent.pointerDown(head(), { button: 0, clientX: 700, clientY: 15, pointerId: 1 });
      fireEvent.pointerMove(window, { clientX: 200, clientY: 300, pointerId: 1 });
      expect(screen.queryByTestId('dock-zone')).toBeNull();
      expect(screen.getByTestId('dock-hint')).toBeTruthy();
      fireEvent.pointerUp(window, { clientX: 200, clientY: 300, pointerId: 1 });
      expect(m.useWorkbook.getState().sheets[0].layout.cols).toEqual([]);
      expect(fl()).not.toHaveProperty('snapped'); // dragged away, its own size back
      expect(fl()).toMatchObject({ w: 0.36, h: 0.55 });
      // The middle of the empty grid: "Dock here", and it becomes the screen's first column.
      fireEvent.pointerDown(head(), { button: 0, clientX: 300, clientY: 270, pointerId: 1 });
      fireEvent.pointerMove(window, { clientX: 500, clientY: 300, pointerId: 1 });
      expect(screen.getByTestId('dock-zone').textContent).toBe('Dock here');
      fireEvent.pointerUp(window, { clientX: 500, clientY: 300, pointerId: 1 });
      expect(m.useWorkbook.getState().sheets[0].layout).toEqual({ cols: [{ id: expect.any(String), size: 100, windows: [{ id: 'wf', view: 'conversation', size: 100, scale: 1 }] }] });
      expect(frameOf('wf').getAttribute('data-dock-id')).toBe('wf');
    } finally {
      if (!hadCapture) delete proto.setPointerCapture;
    }
  });

  it('on Screen 2 the Minimize button says its window waits in the Minimized bar at the top (the screen bar)', async () => {
    const m = await load(2);
    m.useApp.setState({ sessions: [S1] });
    m.useWorkbook.setState({ sheets: [sheet({ cols: [], floats: [{ ...W('wf', 'notepad'), x: 0.3, y: 0.2, w: 0.36, h: 0.55 }] })], active: 'S1' });
    m.show('screen');
    const btn = within(frameOf('wf')).getByTestId('win-min');
    expect(document.getElementById(btn.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Minimize: it waits in the Minimized bar at the top');
  });

  it('a session that stopped or ended: its tab closes in main, so no Remove tab here, and the screen does not close it', async () => {
    const m = await load(2);
    m.useApp.setState({ sessions: [{ ...S1, tmux: undefined, status: 'failed', activity: 'exit 1' } as SessionView] });
    m.useWorkbook.setState({ sheets: [sheet(L(W('wa', 'activity')), { openedAt: 1 })], active: 'S1' });
    m.show('screen');
    expect(screen.getByText('Claude stopped unexpectedly')).toBeTruthy();
    expect(screen.getByText('exit 1')).toBeTruthy();
    expect(screen.getByText('Its tab closes in the main window.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove tab' })).toBeNull();
    act(() => m.useApp.setState({ sessions: [{ ...S1, tmux: undefined, status: 'done', since: 5 } as SessionView] }));
    expect(screen.getByText('This session has ended')).toBeTruthy();
    expect(m.useWorkbook.getState().sheets).toHaveLength(1); // main closes it; the next follow drops it here
  });

  it('in main the same session keeps its tabs, its Remove tab and its own close (unchanged)', async () => {
    const m = await mainWith(L());
    m.useApp.setState({ sessions: [{ ...S1, tmux: undefined, status: 'failed', activity: '' } as SessionView] });
    m.show();
    expect(screen.getByRole('button', { name: 'Remove tab' })).toBeTruthy();
    expect(screen.queryByText('Its tab closes in the main window.')).toBeNull();
    expect(screen.getAllByTestId('sheet-tab')).toHaveLength(1);
    act(() => m.useApp.setState({ sessions: [S1] }));
    expect(screen.getByText('No docked windows')).toBeTruthy(); // main has no "Nothing on Screen N"
    expect(screen.queryByTestId('screen-empty')).toBeNull();
    act(() => m.useApp.setState({ sessions: [{ ...S1, tmux: undefined, status: 'done', since: 5 } as SessionView] }));
    await waitFor(() => expect(m.useWorkbook.getState().sheets).toHaveLength(0));
    expect(screen.getByText('No sessions open')).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('Layout, Add window and opening a window', () => {
  it('a screen has no Reset to standard layout or Classic 4 × 2 (it starts empty); main keeps them', async () => {
    const m = await load(2);
    m.useWorkbook.setState({ sheets: [sheet(L())], active: 'S1' });
    m.picker();
    fireEvent.click(screen.getByRole('button', { name: /Layout/ }));
    await screen.findByRole('button', { name: /^Apply/ });
    expect(screen.queryByRole('button', { name: 'Reset to standard layout' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Classic 4 × 2' })).toBeNull();
    cleanup();
    const n = await mainWith(L());
    n.picker();
    fireEvent.click(screen.getByRole('button', { name: /Layout/ }));
    expect(await screen.findByRole('button', { name: 'Reset to standard layout' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Classic 4 × 2' })).toBeTruthy();
  });

  it("Apply leaves out windows this session shows on another screen (not another session's)", async () => {
    const m = await mainWith(L());
    m.useScreens.setState({ entries: { 2: entry(2, L(W('x1', 'conversation'), W('x2', 'terminal'))), 3: entry(3, L(W('x3', 'changes')), 'S9') } });
    m.picker();
    fireEvent.click(screen.getByRole('button', { name: /Layout/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply 1 × 1' }));
    expect(viewsIn(m.useWorkbook.getState().sheets[0].layout)).toEqual(['changes']);
  });

  it('Add window adds to the worksheet showing here; ensureWindow goes through ensureView (this window or a screen)', async () => {
    const m = await mainWith(L(W('wc', 'conversation')));
    m.useWorkbook.setState({ active: null }); // as the page does: the first worksheet
    m.addWindow('timeline');
    const sh = m.useWorkbook.getState().sheets[0];
    expect(viewsIn(sh.layout)).toEqual(['conversation', 'timeline']);
    expect(sh.activeWin).toBe(sh.layout.floats?.[0].id);
    m.ensureWindow('design');
    expect(ensureView).toHaveBeenCalledWith('design');
    expect(viewsIn(m.useWorkbook.getState().sheets[0].layout)).toEqual(['conversation', 'timeline']); // ensureView decides
  });
});

describe.skipIf(!reactDevBuild)('files dropped on the worksheet', () => {
  const drop = (on: HTMLElement) => fireEvent.drop(on, { dataTransfer: { files: [new File(['x'], 'shot.png', { type: 'image/png' })], types: ['Files'] } });
  const upload = { files: [{ path: `${P}/.codeworks/uploads/shot.png` }] };

  it('their paths go to the message box wherever its Conversation window is (here or on a screen)', async () => {
    const m = await mainWith(L(W('wh', 'changes')));
    handler = (path) => (path.endsWith('/drop') ? upload : {});
    m.show();
    drop(screen.getByTestId('body-changes'));
    await waitFor(() => expect(message()).toBe('Uploaded: shot.png. The path is in your message.'));
    expect(insertIntoMessageBox).toHaveBeenCalledWith('S1', `${P}/.codeworks/uploads/shot.png `);
    expect(calls.map((c) => c.path)).toEqual(['/api/sessions/cw-test-1/drop']);
  });

  it('with no Conversation window anywhere, or dropped on the Terminal, they are typed in the terminal', async () => {
    const m = await mainWith(L(W('wh', 'changes'), W('wt', 'terminal')));
    handler = (path) => (path.endsWith('/drop') ? upload : {});
    insertIntoMessageBox.mockImplementation(async () => false);
    m.show();
    drop(screen.getByTestId('body-changes'));
    await waitFor(() => expect(message()).toBe('Uploaded: shot.png. The path is in your message.'));
    expect(calls[1]).toMatchObject({ path: '/api/sessions/cw-test-1/input', body: { text: `${P}/.codeworks/uploads/shot.png `, submit: false, raw: false } });
    insertIntoMessageBox.mockClear();
    calls.length = 0;
    drop(screen.getByTestId('body-terminal'));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ path: '/api/sessions/cw-test-1/input', body: { raw: true } });
    expect(insertIntoMessageBox).not.toHaveBeenCalled();
  });
});

describe.skipIf(!reactDevBuild)("main's fallback (its project's row not read yet)", () => {
  it('a window with unsaved edits stays as it is when the row is read, and nothing asks; the row goes in once they are saved', async () => {
    const m = await load(1);
    m.useApp.setState({ sessions: [S1] });
    let down = true;
    handler = (path, opts) => {
      if (!path.startsWith('/api/layouts') || opts.method) return {};
      if (down) throw new Error('Down');
      return { layout: L(W('r1', 'conversation'), W('r2', 'notepad')), screens: {}, templates: {}, defaultName: null };
    };
    const reads = () => calls.filter((c) => c.path.startsWith('/api/layouts') && !c.method).length;
    await m.useWorkbook.getState().open({ sessionId: 'S1', tmux: 'cw-test-1', cwd: P });
    // The standard layout's Code group shows Changes in front: a window of a group, in its own tab's body.
    const files = winsOf(m.useWorkbook.getState().sheets[0].layout).find((w) => w.view === 'changes')!;
    unsaved.add(files.id); // The owner's unsaved work in a window of the standard layout
    m.show();
    const frame = frameOf(files.id);
    expect(frame.querySelector('[data-unsaved="true"]')).not.toBeNull();
    // CodeWorks is back: the hub connects and the row is read at once, but putting it in would remount the editor.
    down = false;
    await act(async () => { m.useApp.getState().setConnected(true); await new Promise((r) => setTimeout(r, 0)); });
    expect(reads()).toBe(2);
    expect(m.useWorkbook.getState().sheets[0].fallback).toBeDefined();
    expect(frameOf(files.id)).toBe(frame);
    expect(frame.querySelector('[data-unsaved="true"]')).not.toBeNull();
    expect(confirmSpy).not.toHaveBeenCalled();
    // Saved: the next read puts the row in.
    unsaved.clear();
    act(() => m.useWorkbook.getState().setActiveWin('S1', files.id));
    expect(frame.querySelector('[data-unsaved="true"]')).toBeNull();
    await act(async () => { m.useApp.getState().setConnected(false); m.useApp.getState().setConnected(true); await new Promise((r) => setTimeout(r, 0)); });
    expect(reads()).toBe(3);
    expect(m.useWorkbook.getState().sheets[0].fallback).toBeUndefined();
    expect(viewsIn(m.useWorkbook.getState().sheets[0].layout)).toEqual(['conversation', 'notepad']);
    expect(screen.getByTestId('body-notepad')).toBeTruthy();
    expect(frameOf(files.id)).toBeNull();
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });
});
