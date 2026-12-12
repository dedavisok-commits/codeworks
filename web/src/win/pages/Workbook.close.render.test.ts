import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet } from '../workbook';

// Worksheet tabs: closing a session's tab in CodeWorks never ends the session itself,
// and a hidden session leaves the tab bar. Every tab ends in a small ×; it closes the tab only (never the session's
// DELETE route), doesn't switch to the tab, and sits in the tab's own text colour. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.close.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const sent = vi.hoisted(() => [] as Array<{ path: string; method?: string }>);
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (path: string, opts?: { method?: string }) => { sent.push({ path, method: opts?.method }); return {}; }) };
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

const session = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'working', since: 100, activity: 'Editing a file', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 100, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const LAYOUT: Layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'wc', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (id: string): Sheet => ({ sessionId: id, tmux: `cw-${id}`, cwd: '/srv/www/test', layout: LAYOUT });
const tabs = () => screen.queryAllByTestId('sheet-tab');
const tab = (name: string) => tabs().find((t) => t.textContent?.startsWith(name)) as HTMLElement;
const names = () => tabs().map((t) => t.textContent?.replace('×', ''));
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));

beforeEach(() => {
  sent.length = 0; localStorage.clear(); reloadSeen();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [session('alpha'), session('beta'), session('gamma')], settings: {} as never, showHidden: false });
  useWorkbook.setState({ sheets: [sheet('alpha'), sheet('beta'), sheet('gamma')], active: 'alpha' });
  useNav.setState({ route: { page: 'sessions' } });
});
afterEach(() => { flushSaves(); cleanup(); vi.unstubAllGlobals(); localStorage.clear(); reloadSeen(); useApp.setState({ showHidden: false }); });

describe.skipIf(!reactDevBuild)('the × on a worksheet tab', () => {
  it('every tab has one, labelled Close tab; the tab\'s own tooltip says it closes the tab and the session keeps running', () => {
    show();
    expect(screen.getAllByTestId('tab-close')).toHaveLength(3);
    const x = within(tab('beta')).getByTestId('tab-close');
    expect(x.getAttribute('aria-label')).toBe('Close tab');
    expect(x.hasAttribute('title')).toBe(false); // one tooltip, the tab's, not two
    expect(x.style.color).toBe('inherit'); // the tab's own text colour; the tab's classes and colours are untouched
  });

  it('closes only that tab, keeps the session, and never calls the session DELETE route', () => {
    show();
    fireEvent.click(within(tab('beta')).getByTestId('tab-close'));
    expect(names()).toEqual(['alpha', 'gamma']);
    expect(useWorkbook.getState().sheets.map((x) => x.sessionId)).toEqual(['alpha', 'gamma']);
    expect(useApp.getState().sessions.map((x) => x.id)).toEqual(['alpha', 'beta', 'gamma']);
    expect(sent.filter((c) => c.method === 'DELETE' || /\/api\/sessions\/[^/]+$/.test(c.path))).toEqual([]);
  });

  it("doesn't also switch to the tab it closes", () => {
    show();
    fireEvent.click(within(tab('beta')).getByTestId('tab-close'));
    expect(useWorkbook.getState().active).toBe('alpha');
  });

  it('closing the tab in front moves to another tab; closing the last one leaves "No sessions open"', () => {
    show();
    fireEvent.click(within(tab('alpha')).getByTestId('tab-close'));
    expect(useWorkbook.getState().active).toBe('gamma');
    fireEvent.click(within(tab('gamma')).getByTestId('tab-close'));
    fireEvent.click(within(tab('beta')).getByTestId('tab-close'));
    expect(screen.getByText('No sessions open')).toBeTruthy();
    expect(sent.filter((c) => c.method === 'DELETE')).toEqual([]);
  });

  it('is shown on the tab in front and on hover, and keyboard Enter closes too', () => {
    show();
    const opacity = (n: string) => within(tab(n)).getByTestId('tab-close').style.opacity;
    expect(opacity('alpha')).toBe('1');
    expect(opacity('beta')).toBe('0');
    const events = (n: string) => within(tab(n)).getByTestId('tab-close').style.pointerEvents;
    expect(events('alpha')).toBe('auto');
    expect(events('beta')).toBe('none'); // a tap on a tab that is not in front reaches the tab, never the ×
    fireEvent.pointerEnter(tab('beta'), { pointerType: 'touch' });
    expect(opacity('beta')).toBe('0');
    expect(events('beta')).toBe('none');
    fireEvent.pointerEnter(tab('beta'), { pointerType: 'mouse' });
    expect(opacity('beta')).toBe('1');
    expect(events('beta')).toBe('auto');
    fireEvent.pointerLeave(tab('beta'), { pointerType: 'mouse' });
    expect(opacity('beta')).toBe('0');
    expect(events('beta')).toBe('none');
    fireEvent.keyDown(within(tab('beta')).getByTestId('tab-close'), { key: 'Enter' });
    expect(names()).toEqual(['alpha', 'gamma']);
  });
});

describe.skipIf(!reactDevBuild)('a hidden session and the tab bar', () => {
  it("its tab closes when it is hidden, and only the tab: the session isn't touched", () => {
    show();
    expect(names()).toEqual(['alpha', 'beta', 'gamma']);
    act(() => { useApp.setState({ sessions: [session('alpha'), session('beta', { hidden: true }), session('gamma')] }); });
    expect(names()).toEqual(['alpha', 'gamma']);
    expect(useWorkbook.getState().sheets.map((x) => x.sessionId)).toEqual(['alpha', 'gamma']);
    expect(sent.filter((c) => c.method === 'DELETE')).toEqual([]);
  });

  it('a tab opened later on a session that is already hidden stays; it closes only if "Show them" is turned off and on again', () => {
    show();
    act(() => { useApp.setState({ sessions: [session('alpha'), session('beta', { hidden: true }), session('gamma')] }); });
    expect(names()).toEqual(['alpha', 'gamma']);
    act(() => { useWorkbook.setState({ sheets: [sheet('alpha'), sheet('beta'), sheet('gamma')] }); }); // New session / Send to into a hidden folder
    expect(names()).toEqual(['alpha', 'beta', 'gamma']);
    // Hidden status changing otherwise does not close it; turning Show them on and then off does.
    act(() => { useApp.getState().setShowHidden(true); });
    expect(names()).toEqual(['alpha', 'beta', 'gamma']);
    act(() => { useApp.getState().setShowHidden(false); });
    expect(names()).toEqual(['alpha', 'gamma']);
  });

  it('with "Show them" on, its tab stays', () => {
    useApp.setState({ showHidden: true, sessions: [session('alpha'), session('beta', { hidden: true }), session('gamma')] });
    show();
    expect(names()).toEqual(['alpha', 'beta', 'gamma']);
    act(() => { useApp.getState().setShowHidden(false); });
    expect(names()).toEqual(['alpha', 'gamma']);
  });
});
