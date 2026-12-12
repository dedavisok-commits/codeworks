import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet } from '../workbook';

// Worksheet tabs that finished while the owner was on another one (the feature "Mark tabs that finished while you were
// away", parts/unseen.ts): a small check mark after the name until the tab is in front again, in the tab's own text
// colour, never changing its background or flashing. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.unseen.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async () => ({})) };
});
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return { ViewBody: (p: { kind: string }) => h('div', { 'data-testid': `body-${p.kind}` }, p.kind) };
});
vi.mock('../Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/ContextGauge', () => ({ TabGauge: () => null }));
vi.mock('../parts/messageBox', () => ({ insertIntoMessageBox: async () => true }));

const { default: Workbook } = await import('./Workbook');
const { useWorkbook, flushSaves } = await import('../workbook');
const { useApp } = await import('../../store/app');
const { useNav } = await import('../nav');
const { reloadSeen, SEEN_KEY } = await import('../parts/unseen');

const session = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'working', since: 100, activity: 'Editing a file', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 100, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const LAYOUT: Layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'wc', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (id: string): Sheet => ({ sessionId: id, tmux: `cw-${id}`, cwd: '/srv/www/test', layout: LAYOUT });
const tab = (name: string) => screen.getAllByTestId('sheet-tab').find((t) => t.textContent?.startsWith(name)) as HTMLElement;
const mark = (name: string) => within(tab(name)).queryByTestId('sheet-unseen');
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));
const sessions = (...s: SessionView[]) => act(() => { useApp.setState({ sessions: s }); });
// A minute later than the stand-ins' own times, for the turn's end: what the server's clock says.
const ENDED = 60_100;
const finished = (id: string) => session(id, { status: 'idle', since: ENDED, lastEventAt: ENDED, turnEndedAt: ENDED, activity: 'Waiting for your next prompt' });

beforeEach(() => {
  localStorage.clear(); reloadSeen();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [session('alpha'), session('beta')], settings: {} as never });
  useWorkbook.setState({ sheets: [sheet('alpha'), sheet('beta')], active: 'alpha' });
  useNav.setState({ route: { page: 'sessions' } });
});
afterEach(() => { flushSaves(); cleanup(); vi.unstubAllGlobals(); localStorage.clear(); reloadSeen(); });

describe.skipIf(!reactDevBuild)('a tab that finished while the owner was on another one', () => {
  it('gets a check mark after its name when its turn ends; the tab in front never does', () => {
    show();
    expect(mark('alpha')).toBeNull();
    expect(mark('beta')).toBeNull();
    sessions(finished('alpha'), finished('beta'));
    expect(mark('beta')?.textContent).toBe('✓');
    expect(mark('alpha')).toBeNull(); // in front: the owner saw it finish
  });

  it('keeps the mark until that tab is opened, and not after', () => {
    show();
    sessions(session('alpha'), finished('beta'));
    expect(mark('beta')).not.toBeNull();
    fireEvent.click(tab('beta'));
    expect(mark('beta')).toBeNull();
    fireEvent.click(tab('alpha'));
    expect(mark('beta')).toBeNull(); // already looked at
  });

  it("an Ask AI answer marks it, even while it's still working", () => {
    show();
    sessions(session('alpha'), session('beta', { lastEventAt: ENDED, answeredAt: ENDED }));
    expect(mark('beta')).not.toBeNull();
    expect(mark('beta')?.getAttribute('aria-label')).toMatch(/^Answered your Ask AI question at .*, not looked at yet$/);
  });

  it("a turn that ends while the owner is on another page (Home) marks even the active tab, until he's back on it", () => {
    show();
    act(() => useNav.setState({ route: { page: 'home' } }));
    sessions(finished('alpha'), session('beta'));
    // The tab bar isn't shown on Home; the memory says alpha's finish wasn't looked at.
    expect(JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}').alpha).toBe(100);
    act(() => useNav.setState({ route: { page: 'sessions' } }));
    expect(mark('alpha')).toBeNull();
    expect(JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}').alpha).toBe(ENDED);
  });

  it('no mark for what happened before this device first saw the session', () => {
    useApp.setState({ sessions: [session('alpha'), finished('beta')] });
    show();
    expect(mark('beta')).toBeNull();
  });

  it('opening the tab in another CodeWorks window of this browser clears its mark here at once', () => {
    show();
    sessions(session('alpha'), finished('beta'));
    expect(mark('beta')).not.toBeNull();
    // The other window stores beta as seen up to its turn's end; the browser tells this window with a storage event.
    const stored = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') as Record<string, number>;
    localStorage.setItem(SEEN_KEY, JSON.stringify({ ...stored, beta: ENDED }));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SEEN_KEY })); });
    expect(mark('beta')).toBeNull();
    // An older copy from the other window never brings a mark back, and another key is ignored.
    localStorage.setItem(SEEN_KEY, JSON.stringify({ ...stored, beta: 1 }));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: SEEN_KEY })); });
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' })); });
    expect(mark('beta')).toBeNull();
  });

  it('is remembered on this device across a reload', () => {
    const first = show();
    sessions(session('alpha'), finished('beta'));
    expect(mark('beta')).not.toBeNull();
    first.unmount();
    reloadSeen();
    show();
    expect(mark('beta')).not.toBeNull();
  });

  it("goes away when the session starts working again (from another device), and comes back at that turn's end", () => {
    show();
    sessions(session('alpha'), finished('beta'));
    expect(mark('beta')).not.toBeNull();
    sessions(session('alpha'), session('beta', { since: ENDED + 10, lastEventAt: ENDED + 10, turnEndedAt: ENDED }));
    expect(mark('beta')).toBeNull();
    sessions(session('alpha'), session('beta', { status: 'idle', since: ENDED + 20, lastEventAt: ENDED + 20, turnEndedAt: ENDED + 20 }));
    expect(mark('beta')).not.toBeNull();
  });

  it("leaves the owner's tab colours alone: same classes, the tab's own text colour, flashing as before", async () => {
    show();
    const asking = { status: 'needs_input', needs: { kind: 'permission_request', message: 'Allow: Running: ls', at: 1 } } as Partial<SessionView>;
    sessions(session('alpha'), session('beta', asking));
    const without = tab('beta').className;
    expect(mark('beta')).toBeNull();
    expect(without).toMatch(/cw-tab-needs/);
    sessions(session('alpha'), session('beta', { ...asking, lastEventAt: ENDED, answeredAt: ENDED }));
    expect(mark('beta')).not.toBeNull();
    expect(tab('beta').className).toBe(without); // same classes: still flashes for needing the owner, no colour of its own
    expect(tab('beta').getAttribute('style')).toBeNull();
    expect(mark('beta')!.style.color).toBe('inherit');
    expect(mark('beta')!.className).toBe('');
    // The tooltip says what it is.
    fireEvent.mouseEnter(tab('beta'));
    fireEvent.focus(tab('beta'));
    await waitFor(() => expect(document.body.textContent).toMatch(/Answered your Ask AI question at .*, not looked at yet · double-click to rename/));
  });
});
