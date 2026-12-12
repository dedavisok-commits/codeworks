import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '../lib/types';

// openPanel loads the Workbook page only for file and board links; a stand-in keeps that import out of these tests.
vi.mock('../win/pages/Workbook', () => ({ ensureWindow: () => undefined }));

let dock: typeof import('./dock');
let nav: typeof import('../win/nav');
let wb: typeof import('../win/workbook');
let app: typeof import('../store/app');
const opened: Array<{ sessionId: string; tmux?: string; cwd: string }> = [];

beforeAll(async () => {
  dock = await import('./dock');
  nav = await import('../win/nav');
  wb = await import('../win/workbook');
  app = await import('../store/app');
});
beforeEach(() => {
  document.body.classList.add('win');
  opened.length = 0;
  // The worksheet store's open() is replaced by a recorder: it would otherwise ask the server for the session's layout.
  wb.useWorkbook.setState({ sheets: [], active: null, open: async (s: { sessionId: string; tmux?: string; cwd: string }) => { opened.push(s); } } as never);
  app.useApp.setState({ sessions: [], activeTmux: null });
  nav.useNav.getState().go({ page: 'help' }); // somewhere none of the panels lands
});
afterEach(() => { document.body.classList.remove('win'); });

const page = () => nav.useNav.getState().route.page;

describe('opening a panel by name lands on its page', () => {
  it.each([
    ['dashboard', 'home'],
    ['needsyou', 'home'],
    ['history', 'home'],
    ['activity', 'activity'],
    ['system', 'system'],
    ['settings', 'settings'],
  ])('the %s panel opens the %s page', (id, want) => {
    dock.openPanel(id);
    expect(page()).toBe(want);
  });

  it('a panel name it does not know opens Home', () => {
    dock.openPanel('no-such-panel');
    expect(page()).toBe('home');
  });

  it.each(['board', 'files', 'preview', 'composer', 'terminal'])(
    'the %s panel opens the active session\'s terminal on the Sessions page',
    async (id) => {
      const s = { id: 'S1', tmux: 'cw-test-1', cwd: '/srv/www/test', status: 'idle' } as unknown as SessionView;
      app.useApp.setState({ sessions: [s], activeTmux: 'cw-test-1' });
      dock.openPanel(id);
      await vi.waitFor(() => expect(page()).toBe('sessions'));
      expect(opened).toEqual([{ sessionId: 'S1', tmux: 'cw-test-1', cwd: '/srv/www/test' }]);
    },
  );

  it('with no active session, a session panel still opens the Sessions page and opens no terminal', () => {
    dock.openPanel('terminal');
    expect(page()).toBe('sessions');
    expect(opened).toEqual([]);
  });

  it('the console hook window.__cwOpenPanel is the same openPanel', () => {
    const hook = (window as unknown as { __cwOpenPanel: (id: string) => void }).__cwOpenPanel;
    expect(hook).toBe(dock.openPanel);
    hook('system');
    expect(page()).toBe('system');
  });
});
