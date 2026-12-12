import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/react';

// Home's menu bar Continue last opens the session the owner last typed in (GET /api/sessions/last-used through
// lastUsedSession), not the newest conversation on the box (recent). Needs React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/win/Shell.continueLast.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const h = vi.hoisted(() => ({
  accounts: [] as Array<{ id: '1' | '2'; name: string; loggedIn: boolean }>,
  row: null as null | { id: string; cwd: string; project: string; title: string; lastActivity: number; messageCount: number },
  opened: [] as Array<{ id: string; opts: Record<string, unknown> | undefined }>,
  asked: [] as Array<string | undefined>,
  recentCalls: 0,
  alerts: [] as string[],
  failOpen: '' as string,
}));

vi.mock('../lib/lazyPage', async () => {
  const { createElement: el } = await import('react');
  return { lazyPage: () => () => el('span', { 'data-testid': 'page' }) };
});
vi.mock('./parts/actions', () => ({
  openSheet: vi.fn(),
  openOrContinue: vi.fn(async (p: { id: string }, opts?: Record<string, unknown>) => { if (h.failOpen) throw new Error(h.failOpen); h.opened.push({ id: p.id, opts }); }),
  recent: async () => { h.recentCalls++; return []; },
  lastUsedSession: async (project?: string) => { h.asked.push(project); return h.row; },
  confirmOutsideRunning: () => Promise.resolve(true),
  CONTINUE_LAST_TITLE: 'Open the last session you typed in (test)',
}));
vi.mock('./screens', () => ({ startScreens: () => () => undefined, reloadAll: vi.fn(), templateFromScreens: vi.fn(), applyTemplateEverywhere: vi.fn() }));
vi.mock('./screens/ScreensGroup', () => ({ default: () => null, recountScreens: vi.fn() }));
vi.mock('./parts/NewSessionDialog', () => ({ default: () => null }));
vi.mock('./parts/ErrorAlerts', () => ({ default: () => null }));
vi.mock('./parts/AndroidBadge', () => ({ default: () => null }));
vi.mock('./parts/ContextGauge', () => ({ ContextAlerts: () => null }));
vi.mock('./parts/ClipboardHistory', () => ({ default: () => null, ClipboardButton: () => null }));
vi.mock('./parts/LayoutPicker', () => ({ default: () => null }));
vi.mock('./parts/tokens', () => ({ fmtResetAt: () => '6:20 PM', fmtTokens: (n: number) => String(n), fmtUntil: () => 'in 2h 5m', useProjectTokens: () => null }));
vi.mock('./parts/AccountTag', () => ({ useAccounts: () => h.accounts, accountName: (id?: string) => (id === '2' ? 'claude2' : 'Main'), AccountTag: () => null }));
vi.mock('../lib/api', () => ({ api: vi.fn(async () => ({})) }));

if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

const { default: Shell } = await import('./Shell');
const { go } = await import('./nav');

const ROW = { id: 'typed-in-1', cwd: '/srv/www/shop', project: 'shop', title: 'Fix the cart', lastActivity: 1, messageCount: 4 };

beforeEach(() => { h.accounts = []; h.row = ROW; h.opened.length = 0; h.asked.length = 0; h.recentCalls = 0; h.alerts.length = 0; h.failOpen = ''; vi.stubGlobal('alert', (m: string) => { h.alerts.push(m); }); go({ page: 'home' }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('the menu bar\'s Continue last', () => {
  it('asks the last-used route (overall) and opens that session, with the confirm for one running outside', async () => {
    const { getByRole } = render(createElement(Shell));
    fireEvent.click(getByRole('button', { name: 'Continue last' }));
    await waitFor(() => expect(h.opened).toHaveLength(1));
    expect(h.asked).toEqual([undefined]); // overall, not one project
    expect(h.opened[0].id).toBe('typed-in-1');
    expect(typeof h.opened[0].opts?.confirmOutside).toBe('function');
    expect(h.recentCalls).toBe(0); // never "the newest conversation on the box"
  });

  it('opens nothing and says so when there is no last-used session', async () => {
    h.row = null;
    const { getByRole } = render(createElement(Shell));
    fireEvent.click(getByRole('button', { name: 'Continue last' }));
    await waitFor(() => expect(h.asked).toHaveLength(1));
    await waitFor(() => expect(h.alerts).toHaveLength(1));
    expect(h.alerts[0]).toMatch(/No session you typed in yet/);
    expect(h.opened).toEqual([]);
  });

  it("says why when opening the session fails, like a project row's Couldn't continue", async () => {
    h.failOpen = 'That conversation is already running in CodeWorks.';
    const { getByRole } = render(createElement(Shell));
    fireEvent.click(getByRole('button', { name: 'Continue last' }));
    await waitFor(() => expect(h.alerts).toHaveLength(1));
    expect(h.alerts[0]).toBe("Couldn't continue: That conversation is already running in CodeWorks.");
  });

  it('with two accounts, Continue on <account> opens the same session on that account', async () => {
    h.accounts = [{ id: '1', name: 'Main', loggedIn: true }, { id: '2', name: 'claude2', loggedIn: true }];
    const { getByTestId, findByTestId } = render(createElement(Shell));
    fireEvent.click(getByTestId('continue-last-menu'));
    fireEvent.click(await findByTestId('continue-on-2'));
    await waitFor(() => expect(h.opened).toHaveLength(1));
    expect(h.opened[0].id).toBe('typed-in-1');
    expect(h.opened[0].opts).toMatchObject({ account: '2' });
    expect(h.recentCalls).toBe(0);
  });
});
