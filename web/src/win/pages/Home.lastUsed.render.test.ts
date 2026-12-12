import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Home's project rows ask for their Continue last in ONE request (GET /api/sessions/last-used?all=1), not one per row,
// and ask again when Home refreshes (the Refresh button's 'cw-refresh' event).
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.lastUsed.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
const ROW = (id: string, project: string) => ({ id, cwd: `/srv/www/${project}`, project, title: `${project} chat`, lastActivity: 1, messageCount: 3 });
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string) => {
      calls.push(p);
      if (p === '/api/sessions/last-used?all=1') return { overall: ROW('a1', 'shop'), byProject: { shop: ROW('a1', 'shop'), blog: null } };
      if (p === '/api/accounts') return { accounts: [{ id: '1', name: 'Main', loggedIn: true }] };
      if (p.startsWith('/api/history?')) return { sessions: [], projects: [] };
      return {};
    }),
  };
});
vi.mock('../parts/actions', async (orig) => ({ ...(await orig<typeof import('../parts/actions')>()), recent: async () => [], openSheet: vi.fn(async () => undefined), openOrContinue: vi.fn(async () => undefined) }));
vi.mock('../Shell', () => ({ liveSessions: (s: Array<{ status: string }>) => s.filter((x) => x.status !== 'done'), sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/Approval', () => ({ default: () => null }));
vi.mock('../parts/InterviewDialog', () => ({ default: () => null }));
vi.mock('../parts/NewProjectDialog', () => ({ default: () => null }));
vi.mock('../parts/HandoffPicker', () => ({ default: () => null, fromHandoffPrompt: (p: string) => p }));

const { default: Home } = await import('./Home');
const { useApp } = await import('../../store/app');

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const lastCalls = () => calls.filter((c) => c.startsWith('/api/sessions/last-used'));

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({
    sessions: [], loadProjects: async () => undefined, showHidden: false,
    projects: [{ name: 'shop', path: '/srv/www/shop' }, { name: 'blog', path: '/srv/www/blog' }, { name: 'zed', path: '/srv/www/zed' }] as never,
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); useApp.setState({ sessions: [], projects: [] }); });

describe.skipIf(!reactDevBuild)('Home › project rows › Continue last', () => {
  it('makes one request for every row, and the rows show their own answer', async () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Home, { onNew: () => undefined })));
    await wait(0);
    expect(lastCalls()).toEqual(['/api/sessions/last-used?all=1']);
    // shop has a row to continue; blog (null) and zed (not in the answer) have none
    expect(screen.getAllByText('Continue last')).toHaveLength(1);
    expect(screen.getAllByText('No history')).toHaveLength(2);
  });

  it("asks again, still in one request, when Home refreshes ('cw-refresh')", async () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Home, { onNew: () => undefined })));
    await wait(0);
    await act(async () => { window.dispatchEvent(new Event('cw-refresh')); });
    await wait(0);
    expect(lastCalls()).toEqual(['/api/sessions/last-used?all=1', '/api/sessions/last-used?all=1']);
  });
});
