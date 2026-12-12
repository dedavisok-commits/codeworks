import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// The Projector layout: the layout swap and Exit, the pause mark, the slim bar, and that the top bar draws none of
// the decoys (an email, an account name, another session's name, token counts) while presenting. Invented names only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/projector/projector.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method?: string; body?: unknown }> }));

vi.mock('../../lib/lazyPage', async () => {
  const { createElement: el } = await import('react');
  return { lazyPage: () => () => el('span', { 'data-testid': 'page' }) };
});
vi.mock('../../win/parts/actions', () => ({ CONTINUE_LAST_TITLE: '', confirmOutsideRunning: vi.fn(), lastUsedSession: async () => null, openSheet: vi.fn(), openOrContinue: vi.fn(), recent: async () => [] }));
vi.mock('../../win/screens', () => ({ startScreens: () => () => undefined, reloadAll: vi.fn(), templateFromScreens: vi.fn(), applyTemplateEverywhere: vi.fn() }));
vi.mock('../../win/screens/ScreensGroup', () => ({ default: () => null, recountScreens: vi.fn() }));
vi.mock('../../win/parts/NewSessionDialog', () => ({ default: () => createElement('span', { 'data-testid': 'new-session-dialog' }) }));
vi.mock('../../win/parts/ErrorAlerts', () => ({ default: () => createElement('span', null, 'ERRORALERT') }));
vi.mock('../../win/parts/AndroidBadge', () => ({ default: () => null }));
vi.mock('../../win/parts/ContextGauge', () => ({ ContextAlerts: () => createElement('span', null, '12,345 tokens') }));
vi.mock('../../win/parts/ClipboardHistory', () => ({ default: () => null, ClipboardButton: () => createElement('span', null, 'CLIPBOARDBUTTON') }));
vi.mock('../../win/parts/tokens', () => ({ fmtResetAt: () => '6:20 PM', fmtTokens: (n: number) => String(n), fmtUntil: () => 'in 2h 5m', useProjectTokens: () => null }));
vi.mock('../../win/parts/LayoutPicker', () => ({ default: () => null }));
vi.mock('../../win/parts/AccountTag', () => ({ useAccounts: () => [{ id: '1', name: 'Main', loggedIn: true }, { id: '2', name: 'claude2', loggedIn: true }], accountName: () => 'Main', AccountTag: () => null }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (path: string, opts: { method?: string; body?: unknown } = {}) => {
      h.calls.push({ path, method: opts.method, body: opts.body });
      if (path.startsWith('/api/usage/report')) return { report: { text: '', windows: [{ label: 'Current session (Main)', percent: 40, resets: 'soon' }], contributors: [], fetchedAt: 1 } };
      if (path === '/api/layouts') return { templates: {}, defaultName: null };
      return {};
    }),
  };
});
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as never;
}

const { default: Shell } = await import('../../win/Shell');
const { default: PauseMark } = await import('./PauseMark');
const { default: PresentButton } = await import('./PresentButton');
const { feature } = await import('./index');
const { fuelOf } = await import('./PauseMark');
const { projectorLayout, PRESENT_KINDS } = await import('./layout');
const { startPresenting, stopPresenting, isPresenting, PRESENT_KEY } = await import('./store');
const { setFeatures } = await import('../state');
const { useApp } = await import('../../store/app');
const { useWorkbook, defaultLayout } = await import('../../win/workbook');
const { winsOf } = await import('../../win/docking');
const { go } = await import('../../win/nav');
const { applyTemplateEverywhere } = await import('../../win/screens/templates');
const { followOf } = await import('../../win/screens/owner');

const EMAIL = 'teacher@decoy-school.example';
const OTHER = 'grading-session-decoy';
const feat = (on: boolean) => ({ id: 'projector', title: 'Projector layout', description: '', group: 'edu', edition: 'both', on, switchable: false }) as never;
const session = (extra: Record<string, unknown> = {}) => ({ id: 'S1', tmux: 'cw-demo-1', name: 'lesson', project: 'demo', cwd: '/p/demo', status: 'working', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'cli', account: '1', ...extra }) as never;
const soon = () => new Date(Date.now() + 2 * 3_600_000).toISOString();
const reading = (percent: number, resetsAt = soon()) => ({ at: Date.now(), fiveHour: { percent, resetsAt }, week: null });
const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));

function openSheet() {
  useWorkbook.setState({ sheets: [{ sessionId: 'S1', tmux: 'cw-demo-1', cwd: '/p/demo', layout: defaultLayout(), activeWin: undefined }, { sessionId: 'S2', cwd: '/p/other', layout: defaultLayout() }], active: 'S1' });
}

beforeEach(() => {
  h.calls.length = 0;
  sessionStorage.clear();
  setFeatures([feat(true)]);
  useApp.setState({
    sessions: [session(), session({ id: 'S2', tmux: 'cw-other-1', name: OTHER, cwd: '/p/other' })],
    limits: reading(95) as never, limitsByAccount: { '1': reading(95), '2': reading(10) } as never,
    settings: { theme: 'light', uiScale: 1, email: EMAIL } as never, connected: true,
  });
  openSheet();
  go({ page: 'home' });
});
afterEach(() => { stopPresenting(); cleanup(); useWorkbook.setState({ sheets: [], active: null }); });

describe('the pieces', () => {
  it('fuel is grey without a reading or after its window reset, green, amber from 70, red from 90', () => {
    expect(fuelOf(null)).toBe('unknown');
    expect(fuelOf({ at: 1, fiveHour: null, week: null })).toBe('unknown');
    expect(fuelOf(reading(5) as never)).toBe('ok');
    expect(fuelOf(reading(69.9) as never)).toBe('ok');
    expect(fuelOf(reading(70) as never)).toBe('low');
    expect(fuelOf(reading(90) as never)).toBe('out');
    expect(fuelOf(reading(95, new Date(Date.now() - 1000).toISOString()) as never)).toBe('unknown');
  });

  it('the Projector layout holds Conversation, Changes and Preview and nothing else (the Terminal is out)', () => {
    const kinds = winsOf(projectorLayout()).map((w) => w.view).sort();
    expect(kinds).toEqual(['changes', 'conversation', 'preview']);
    expect(kinds.every((k) => PRESENT_KINDS.has(k))).toBe(true);
    expect(PRESENT_KINDS.has('terminal')).toBe(false);
  });

  it('the feature adds one top-bar button and nothing else', () => {
    expect(feature.id).toBe('projector');
    expect((feature.slots ?? []).map((s) => s.slot)).toEqual(['topbar.item']);
  });
});

describe('starting and leaving', () => {
  it('swaps the layout for the Projector one, never saves it as the project\'s, and Exit puts the old one back', () => {
    const shape = (l: ReturnType<typeof defaultLayout>) => winsOf(l).map((w) => `${w.view}:${w.size}`);
    const before = shape(useWorkbook.getState().sheets[0].layout);
    expect(startPresenting('S1')).toBe(true);
    expect(isPresenting()).toBe(true);
    let sheet = useWorkbook.getState().sheets[0];
    expect(sheet.ownLayout).toBe(true);
    expect(winsOf(sheet.layout).map((w) => w.view).sort()).toEqual(['changes', 'conversation', 'preview']);
    // A change while presenting (a resize) is not saved as the project's layout.
    useWorkbook.getState().update('S1', (l) => ({ ...l }));
    expect(h.calls.filter((c) => c.path === '/api/layouts' && c.method === 'PUT')).toEqual([]);
    expect(JSON.parse(sessionStorage.getItem(PRESENT_KEY) ?? 'null').session).toBe('S1');
    stopPresenting();
    expect(isPresenting()).toBe(false);
    sheet = useWorkbook.getState().sheets[0];
    expect(shape(sheet.layout)).toEqual(before);
    expect(sheet.ownLayout).toBeUndefined();
    expect(sessionStorage.getItem(PRESENT_KEY)).toBeNull();
  });

  it('refuses when the feature is off or the session has no tab, and an interview keeps its own-layout mark after Exit', () => {
    setFeatures([feat(false)]);
    expect(startPresenting('S1')).toBe(false);
    setFeatures([feat(true)]);
    expect(startPresenting('nope')).toBe(false);
    useWorkbook.setState({ sheets: useWorkbook.getState().sheets.map((x) => (x.sessionId === 'S1' ? { ...x, ownLayout: true } : x)) });
    expect(startPresenting('S1')).toBe(true);
    stopPresenting();
    expect(useWorkbook.getState().sheets[0].ownLayout).toBe(true);
  });

  it('applying a template marked as the Projector layout presents; it does not change the project\'s layout', async () => {
    const t = { ...projectorLayout(), present: true };
    await applyTemplateEverywhere(useWorkbook.getState().sheets[0], t);
    expect(isPresenting()).toBe(true);
    expect(h.calls.filter((c) => c.path === '/api/layouts' && c.method === 'PUT')).toEqual([]);
  });
});

describe('the extra screens', () => {
  it('main\'s follow message carries present only while presenting', () => {
    expect('present' in followOf()).toBe(false);
    startPresenting('S1');
    expect(followOf().present).toBe(true);
    stopPresenting();
    expect('present' in followOf()).toBe(false);
  });
});

describe.skipIf(!reactDevBuild)('what is drawn', () => {
  it('the pause mark is a dot with no number and no account name; its colour follows the 5-hour reading; Stop sends Escape', async () => {
    wrap(createElement(PauseMark, { session: session() }));
    const dot = screen.getByTestId('present-pause');
    expect(dot.getAttribute('data-fuel')).toBe('out');
    expect(dot.textContent).toBe('');
    expect(`${dot.getAttribute('aria-label')} ${dot.getAttribute('title')}`).not.toMatch(/\d|Main|claude2/);
    expect(dot.getAttribute('aria-label')).toContain('minutes old');
    fireEvent.click(dot);
    const stop = await screen.findByTestId('present-stop');
    fireEvent.click(stop);
    await waitFor(() => expect(h.calls.some((c) => c.path === '/api/sessions/cw-demo-1/keys' && JSON.stringify(c.body) === '{"keys":["Escape"]}')).toBe(true));
  });

  it('the pause mark reads the session\'s own account, and is amber between 70 and 90', () => {
    wrap(createElement(PauseMark, { session: session({ account: '2' }) }));
    expect(screen.getByTestId('present-pause').getAttribute('data-fuel')).toBe('ok');
    cleanup();
    useApp.setState({ limitsByAccount: { '1': reading(75) } as never });
    wrap(createElement(PauseMark, { session: session() }));
    expect(screen.getByTestId('present-pause').getAttribute('data-fuel')).toBe('low');
  });

  it('the Present button starts presenting the session in front', async () => {
    wrap(createElement(PresentButton));
    fireEvent.click(screen.getByTestId('present-button'));
    fireEvent.click(await screen.findByTestId('present-start'));
    expect(isPresenting()).toBe(true);
  });

  it('the top bar names no one but the presented session: no email, account name, other session, token count, clipboard or alerts', async () => {
    const { container } = render(createElement(Shell));
    // Before: the full bar draws the decoys (so the test would catch a bar that kept them).
    expect(container.textContent).toContain('CLIPBOARDBUTTON');
    expect(container.textContent).toContain('ERRORALERT');
    act(() => { startPresenting('S1'); });
    await waitFor(() => expect(screen.getByTestId('present-name')).toBeTruthy());
    const all = container.textContent ?? '';
    expect(screen.getByTestId('present-name').textContent).toBe('lesson');
    for (const leak of [EMAIL, OTHER, 'claude2', 'Main', 'tokens', 'CLIPBOARD', 'ERRORALERT', 'Home', 'Settings', 'Help', 'Activity', '%']) expect(all, leak).not.toContain(leak);
    // Only the worksheet page is drawn, whatever page was open.
    expect(screen.getAllByTestId('page')).toHaveLength(1);
    expect(document.title).toBe('CodeWorks');
    fireEvent.click(screen.getByTestId('present-exit'));
    await waitFor(() => expect(container.textContent).toContain('CLIPBOARDBUTTON'));
  });

  it('a reload while presenting comes back presenting, before the switches are read', async () => {
    startPresenting('S1');
    cleanup();
    setFeatures(null as never); // not read yet
    const { container } = render(createElement(Shell));
    expect(screen.getByTestId('present-name')).toBeTruthy();
    expect(container.textContent).not.toContain('CLIPBOARDBUTTON');
  });

  it('a real reload reads the kept session back from session storage; a broken stored value is dropped', async () => {
    startPresenting('S1');
    const stored = sessionStorage.getItem(PRESENT_KEY);
    expect(stored).toBeTruthy();
    // A reload: the store module loads again with only what this tab's session storage holds.
    vi.resetModules();
    const fresh = await import('./store');
    expect(fresh.presentingSession()).toBe('S1');
    expect(fresh.isPresenting()).toBe(true);
    expect(fresh.ownBeforePresenting('S1')).toBe(false);
    // While restored, a second Present is refused (the kept layout is not overwritten).
    expect(fresh.startPresenting('S2')).toBe(false);
    for (const bad of ['{not json', JSON.stringify({ session: 'S1' }), JSON.stringify({ session: 7, saved: { layout: { cols: [] }, own: false } }), JSON.stringify({ session: 'S1', saved: { layout: {}, own: false } })]) {
      sessionStorage.setItem(PRESENT_KEY, bad);
      vi.resetModules();
      const again = await import('./store');
      expect(again.isPresenting(), bad).toBe(false);
    }
    sessionStorage.clear();
  });

  it('New session is ignored while presenting, and does not pop up after Exit', async () => {
    render(createElement(Shell));
    act(() => { startPresenting('S1'); });
    await waitFor(() => expect(screen.getByTestId('present-name')).toBeTruthy());
    act(() => { window.dispatchEvent(new CustomEvent('cw-new-session', { detail: { project: 'demo' } })); });
    expect(screen.queryByTestId('new-session-dialog')).toBeNull();
    act(() => { stopPresenting(); });
    await waitFor(() => expect(screen.queryByTestId('present-name')).toBeNull());
    expect(screen.queryByTestId('new-session-dialog')).toBeNull();
    // Not presenting: the same request opens it.
    act(() => { window.dispatchEvent(new CustomEvent('cw-new-session', { detail: { project: 'demo' } })); });
    await waitFor(() => expect(screen.getByTestId('new-session-dialog')).toBeTruthy());
  });

  it('switching the feature off while presenting ends it and brings the full bar back', async () => {
    const { container } = render(createElement(Shell));
    act(() => { startPresenting('S1'); });
    await waitFor(() => expect(screen.getByTestId('present-name')).toBeTruthy());
    act(() => { setFeatures([feat(false)]); });
    await waitFor(() => expect(isPresenting()).toBe(false));
    await waitFor(() => expect(container.textContent).toContain('CLIPBOARDBUTTON'));
  });

  it('a window that is not on the allow-list (a link or request added a Terminal) is taken out, and another session cannot take the front', async () => {
    render(createElement(Shell));
    act(() => { startPresenting('S1'); });
    act(() => { useWorkbook.getState().setActive('S2'); });
    await waitFor(() => expect(useWorkbook.getState().active).toBe('S1'));
    act(() => {
      useWorkbook.getState().update('S1', (l) => ({ ...l, floats: [{ id: 'wterm', view: 'terminal', size: 33, scale: 1, x: 0, y: 0, w: 0.3, h: 0.3 }] }));
    });
    await waitFor(() => expect(winsOf(useWorkbook.getState().sheets[0].layout).map((w) => w.view)).not.toContain('terminal'));
  });
});
