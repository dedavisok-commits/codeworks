import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet } from '../workbook';

// When the catch-up card comes (parts/catchUp.ts): the Sessions page remembers when the owner last looked at each tab, and
// coming back to one after 15 minutes or more gives it a card. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.catchUp.render.test.ts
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
const { reloadSeen } = await import('../parts/unseen');
const { useCatchState, reloadCatchUp, noteInput, CATCHUP_KEY, TICK_MS } = await import('../parts/catchUp');

const MIN = 60_000;
const START = new Date(2026, 9, 14, 14, 0).getTime();
const session = (id: string) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'working', since: 100, activity: 'Editing a file', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 100, source: 'codeworks',
}) as unknown as SessionView;
const LAYOUT: Layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'wc', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (id: string): Sheet => ({ sessionId: id, tmux: `cw-${id}`, cwd: '/srv/www/test', layout: LAYOUT });
const tab = (name: string) => screen.getAllByTestId('sheet-tab').find((t) => t.textContent?.startsWith(name)) as HTMLElement;
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));
/** Time passes; with `input`, the owner moves the mouse at the end of it. */
const wait = (ms: number, input = true) => act(() => { vi.advanceTimersByTime(ms); if (input) noteInput(); });
const cards = () => useCatchState.getState().cards;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(START);
  noteInput();
  localStorage.clear(); reloadSeen(); reloadCatchUp();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [session('alpha'), session('beta')], settings: {} as never });
  useWorkbook.setState({ sheets: [sheet('alpha'), sheet('beta')], active: 'alpha' });
  useNav.setState({ route: { page: 'sessions' } });
});
afterEach(() => { flushSaves(); cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); reloadSeen(); reloadCatchUp(); });

describe.skipIf(!reactDevBuild)('the catch-up card comes when the owner comes back to a tab', () => {
  it('after 15 minutes or more on another tab, from when he left it to when he came back', () => {
    show();
    expect(useCatchState.getState().looked).toEqual({ alpha: START, beta: START });
    wait(MIN);
    fireEvent.click(tab('beta')); // leaves alpha at 2:01
    wait(20 * MIN);
    fireEvent.click(tab('alpha'));
    expect(cards()).toEqual({ alpha: { from: START + MIN, back: START + 21 * MIN } });
    expect(JSON.parse(localStorage.getItem(CATCHUP_KEY)!).cards.alpha).toEqual({ from: START + MIN, back: START + 21 * MIN }); // kept for this browser
  });

  it('not after a short look elsewhere', () => {
    show();
    fireEvent.click(tab('beta'));
    wait(10 * MIN);
    fireEvent.click(tab('alpha'));
    expect(cards()).toEqual({});
  });

  it('not for the Home page in between unless he was away from the tab 15 minutes', () => {
    show();
    act(() => useNav.setState({ route: { page: 'home' } }));
    wait(16 * MIN);
    act(() => useNav.setState({ route: { page: 'sessions' } }));
    expect(Object.keys(cards())).toEqual(['alpha']);
  });

  it('after 15 quiet minutes with the tab in front, at his first mouse move or key, from his last one', () => {
    show();
    wait(2 * MIN); // his last input at 2:02
    wait(40 * MIN, false); // the night: the 30 s beat runs, nothing from him
    expect(cards()).toEqual({});
    expect(useCatchState.getState().looked.alpha).toBe(START + 2 * MIN);
    act(() => { vi.advanceTimersByTime(TICK_MS - 1); });
    act(() => { noteInput(); }); // he moves the mouse: the card is there at once, not at the next 30 s beat
    expect(cards()).toEqual({ alpha: { from: START + 2 * MIN, back: START + 42 * MIN + TICK_MS - 1 } });
  });

  it('a tab kept in front while he works never gets one', () => {
    show();
    for (let i = 0; i < 6; i++) wait(10 * MIN);
    expect(cards()).toEqual({});
    expect(useCatchState.getState().looked.alpha).toBe(START + 60 * MIN);
  });
});
