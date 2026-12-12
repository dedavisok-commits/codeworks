import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// The session list (Wrapped's History page) and its "Search everything that was said…" box: 300 ms after the last key
// it asks /api/history for q=<the trimmed words> and shows the matches with their snippet.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/SessionList.search.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
const OLD = { id: 'aaaaaaaa-0000-4000-8000-000000000001', cwd: '/srv/www/test', project: 'test', title: 'An older chat', lastActivity: 1, messageCount: 4 };
const HIT = { id: 'aaaaaaaa-0000-4000-8000-000000000002', cwd: '/srv/www/test', project: 'test', title: 'Login page work', lastActivity: 2, messageCount: 9, snippet: '…the login bug was in auth.ts…' };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string) => {
      calls.push(p);
      if (p.startsWith('/api/history?')) return { sessions: new URLSearchParams(p.slice(p.indexOf('?') + 1)).get('q') ? [HIT] : [OLD], projects: ['test'] };
      return {};
    }),
  };
});
vi.mock('./actions', async (orig) => ({ ...(await orig<typeof import('./actions')>()), openOrContinue: vi.fn(async () => undefined) }));

const { default: SessionList } = await import('./SessionList');
const { useApp } = await import('../../store/app');

const history = () => calls.filter((c) => c.startsWith('/api/history?')).map((c) => new URLSearchParams(c.slice(c.indexOf('?') + 1)));
const searches = () => history().filter((q) => q.has('q')).map((q) => q.get('q'));
const box = () => screen.getByPlaceholderText('Search everything that was said…');
const type = (v: string) => fireEvent.change(box(), { target: { value: v } });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(async () => {
  calls.length = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [] });
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(SessionList, {})));
  await wait(0); // the first, unfiltered load
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe.skipIf(!reactDevBuild)('Session list › search everything that was said', () => {
  it('lists the conversations unfiltered before anything is typed', () => {
    expect(history().length).toBe(1);
    expect(searches()).toEqual([]);
    expect(screen.getByText('An older chat')).toBeTruthy();
  });

  it('waits 300 ms after typing, then asks the history for the words and shows the matches with their snippet', async () => {
    type('login bug');
    await wait(299);
    expect(searches()).toEqual([]);
    await wait(1);
    expect(searches()).toEqual(['login bug']);
    expect(screen.getByText('Login page work')).toBeTruthy();
    expect(screen.getByText('…the login bug was in auth.ts…')).toBeTruthy();
    expect(screen.queryByText('An older chat')).toBeNull();
  });

  it('sends the search words without the spaces around them', async () => {
    type('   login bug  ');
    await wait(300);
    expect(searches()).toEqual(['login bug']);
  });

  it('typing again restarts the wait, so only the finished words are searched', async () => {
    type('lo');
    await wait(200);
    type('login');
    await wait(200);
    expect(searches()).toEqual([]);
    await wait(100);
    expect(searches()).toEqual(['login']);
  });

  it('a box of only spaces is no search: the list comes back unfiltered', async () => {
    type('login');
    await wait(300);
    type('   ');
    await wait(300);
    expect(history().at(-1)!.has('q')).toBe(false);
    expect(screen.getByText('An older chat')).toBeTruthy();
  });
});
