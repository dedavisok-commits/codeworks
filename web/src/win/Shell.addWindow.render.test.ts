import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

// The main Shell's Add window menu: single windows A to Z first, then "Window groups".
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/Shell.addWindow.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../lib/lazyPage', async () => {
  const { createElement: el } = await import('react');
  return { lazyPage: () => () => el('span', { 'data-testid': 'page' }) };
});
vi.mock('./parts/actions', () => ({ CONTINUE_LAST_TITLE: '', confirmOutsideRunning: vi.fn(), lastUsedSession: async () => null, openSheet: vi.fn(), openOrContinue: vi.fn(), recent: async () => [] }));
vi.mock('./screens', () => ({ startScreens: () => () => undefined, reloadAll: vi.fn(), templateFromScreens: vi.fn(), applyTemplateEverywhere: vi.fn() }));
vi.mock('./screens/ScreensGroup', () => ({ default: () => null, recountScreens: vi.fn() }));
vi.mock('./parts/NewSessionDialog', () => ({ default: () => null }));
vi.mock('./parts/ErrorAlerts', () => ({ default: () => null }));
vi.mock('./parts/AndroidBadge', () => ({ default: () => null }));
vi.mock('./parts/ContextGauge', () => ({ ContextAlerts: () => null }));
vi.mock('./parts/ClipboardHistory', () => ({ default: () => null, ClipboardButton: () => null }));
vi.mock('./parts/LayoutPicker', () => ({ default: () => null }));
vi.mock('./parts/tokens', () => ({ fmtResetAt: () => '', fmtTokens: () => '', fmtUntil: () => '', useProjectTokens: () => null }));
vi.mock('../lib/api', () => ({ api: vi.fn(async () => ({ templates: {}, defaultName: null })) }));
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

const { default: Shell } = await import('./Shell');
const { useApp } = await import('../store/app');
const { go } = await import('./nav');
const { membersOf } = await import('./docking');
const { useWorkbook, VIEWS, VIEW_KINDS_AZ } = await import('./workbook');
const { offeredGroups, groupKinds } = await import('./groups');
import type { SessionView } from '../lib/types';

const s1 = { id: 'A', tmux: 'cw-test-1', name: 'alpha', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks' } as SessionView;

beforeEach(() => {
  go({ page: 'sessions' });
  useApp.setState({ sessions: [s1] });
  useWorkbook.setState({ sheets: [{ sessionId: 'A', cwd: '/srv/www/test', layout: { cols: [] } }], active: 'A', templates: {} } as never);
});
afterEach(() => { cleanup(); useApp.setState({ sessions: [] }); });

describe.skipIf(!reactDevBuild)('Add window in the main Shell', () => {
  it('lists the single windows A to Z, then a Window groups header and each offered group with its windows in tab order', async () => {
    render(createElement(Shell));
    fireEvent.click(document.querySelector('[data-tour="add-window"]')!);
    const items = await screen.findAllByRole('menuitem');
    const singles = items.filter((i) => !i.hasAttribute('data-group'));
    // A window a feature adds is listed only while that feature is on, and no feature list is loaded here.
    expect(singles.map((i) => i.textContent)).toEqual(VIEW_KINDS_AZ.filter((k) => !('feature' in VIEWS[k])).map((k) => VIEWS[k].label));
    const groups = items.filter((i) => i.hasAttribute('data-group'));
    expect(items.slice(singles.length)).toEqual(groups);
    expect(groups.map((i) => i.getAttribute('data-group'))).toEqual(offeredGroups().map((g) => g.key));
    for (const g of offeredGroups()) {
      const el = document.querySelector(`[data-group="${g.key}"]`)!;
      expect(el.querySelector('b')?.textContent).toBe(g.label);
      expect(el.textContent).toBe(`${g.label} · ${groupKinds(g).map((k) => VIEWS[k].label).join(', ')}`);
    }
    // The header is text, not a menu item.
    expect(screen.getByText('Window groups').getAttribute('role')).not.toBe('menuitem');
  });

  it('picking a group adds it floating in front, one spot with all its tabs, and makes its front tab active', async () => {
    render(createElement(Shell));
    fireEvent.click(document.querySelector('[data-tour="add-window"]')!);
    await screen.findAllByRole('menuitem');
    fireEvent.click(document.querySelector('[data-group="inbox"]')!);
    const sh = useWorkbook.getState().sheets[0];
    expect(sh.layout.floats).toHaveLength(1);
    expect(membersOf(sh.layout.floats![0]).map((t) => t.view)).toEqual(['waitingonyou', 'askclaude', 'errors']);
    expect(sh.activeWin).toBeTruthy();
  });
});
