import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, within, act, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Home › Running now: what each session did since this device last looked at its tab, 15 minutes or more ago
// (parts/catchUp.ts), one line each. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.catchUp.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const asked: string[] = [];
const counts = { steps: 3, files: 5, commits: 1, helpers: 0, answers: 0, errors: 0, errorsOpen: 0 };
const nothing = { steps: 0, files: 0, commits: 0, helpers: 0, answers: 0, errors: 0, errorsOpen: 0 };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string) => {
      if (p.startsWith('/api/history?')) return { sessions: [], projects: [] };
      if (p.startsWith('/api/catchup?')) {
        asked.push(p);
        const ids = new URL(p, 'http://x').searchParams.get('ids')!.split(',');
        return { now: Date.now(), items: Object.fromEntries(ids.map((id) => [id, { since: 0, ...(id === 'quiet' ? nothing : counts) }])) };
      }
      return {};
    }),
  };
});
vi.mock('../parts/actions', async (orig) => ({ ...(await orig<typeof import('../parts/actions')>()), recent: async () => [], openSheet: vi.fn(async () => undefined), openOrContinue: vi.fn(async () => undefined) }));
vi.mock('../Shell', () => ({ liveSessions: (s: Array<{ status: string }>) => s.filter((x) => x.status !== 'done'), sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/InterviewDialog', () => ({ default: () => null }));
vi.mock('../parts/NewProjectDialog', () => ({ default: () => null }));
vi.mock('../parts/HandoffPicker', () => ({ default: () => null, fromHandoffPrompt: (p: string) => p }));

const { default: Home } = await import('./Home');
const { useApp } = await import('../../store/app');
const { useCatchState, reloadCatchUp } = await import('../parts/catchUp');

const MIN = 60_000;
const live = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'working', since: 0, activity: 'Editing', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const card = (name: string) => Array.from(screen.getByText('Running now').parentElement!.querySelectorAll('button'))
  .find((b) => b.textContent?.startsWith(name)) as HTMLElement;
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Home, { onNew: () => undefined })));

beforeEach(() => {
  localStorage.clear(); reloadCatchUp(); asked.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [live('away'), live('recent'), live('quiet'), live('outside', { tmux: undefined, source: 'external' })], projects: [], loadProjects: async () => undefined, settings: {} as never });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); reloadCatchUp(); });

describe.skipIf(!reactDevBuild)('Home › Running now catch-up lines', () => {
  it('a line for a session last looked at 15 minutes or more ago that did something, and only for it', async () => {
    const now = Date.now();
    act(() => useCatchState.setState({ looked: { away: now - 40 * MIN, recent: now - 5 * MIN, quiet: now - 40 * MIN, outside: now - 40 * MIN }, cards: {} }, true));
    show();
    const line = await waitFor(() => within(card('away')).getByTestId('running-catchup'));
    expect(line.textContent).toMatch(/^Since you looked at .+: 3 steps ticked · 5 files changed · 1 commit$/);
    expect(within(card('recent')).queryByTestId('running-catchup')).toBeNull(); // looked at 5 min ago
    expect(within(card('quiet')).queryByTestId('running-catchup')).toBeNull(); // nothing happened
    expect(within(card('outside')).queryByTestId('running-catchup')).toBeNull(); // no tab to look at
    // Only the sessions away 15 minutes or more are asked about, with how long ago each was looked at.
    const q = new URL(asked[asked.length - 1], 'http://x').searchParams;
    expect(q.get('ids')).toBe('away,quiet');
    for (const a of q.get('ago')!.split(',')) expect(Number(a)).toBeGreaterThanOrEqual(40 * MIN);
  });

  it('asks nothing while CodeWorks is hidden, and asks at once when it shows again', async () => {
    let state: DocumentVisibilityState = 'hidden';
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    act(() => useCatchState.setState({ looked: { away: Date.now() - 40 * MIN }, cards: {} }, true));
    show();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(asked).toEqual([]);
    state = 'visible';
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(asked).toHaveLength(1));
    spy.mockRestore();
  });

  it('asks nothing when no session was away that long', async () => {
    act(() => useCatchState.setState({ looked: { away: Date.now() - MIN }, cards: {} }, true));
    show();
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(asked).toEqual([]);
    expect(screen.queryByTestId('running-catchup')).toBeNull();
  });
});
