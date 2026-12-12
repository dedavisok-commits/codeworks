import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Home › Running now with a session that finished while the owner was elsewhere (the feature "Mark tabs that finished
// while you were away", parts/unseen.ts): "Finished at …, not looked at yet" until its tab is in front again.
// Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.unseen.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => (p.startsWith('/api/history?') ? { sessions: [], projects: [] } : {})) };
});
vi.mock('../parts/actions', async (orig) => ({ ...(await orig<typeof import('../parts/actions')>()), recent: async () => [], openSheet: vi.fn(async () => undefined), openOrContinue: vi.fn(async () => undefined) }));
vi.mock('../Shell', () => ({ liveSessions: (s: Array<{ status: string }>) => s.filter((x) => x.status !== 'done'), sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/InterviewDialog', () => ({ default: () => null }));
vi.mock('../parts/NewProjectDialog', () => ({ default: () => null }));
vi.mock('../parts/HandoffPicker', () => ({ default: () => null, fromHandoffPrompt: (p: string) => p }));

const { default: Home } = await import('./Home');
const { useApp } = await import('../../store/app');
const { useSeen, reloadSeen } = await import('../parts/unseen');

const at = new Date(2026, 9, 14, 14, 5).getTime();
const live = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'idle', since: at, activity: 'Waiting for your next prompt', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: at, turnEndedAt: at, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const card = (name: string) => Array.from(screen.getByText('Running now').parentElement!.querySelectorAll('button'))
  .find((b) => b.textContent?.startsWith(name)) as HTMLElement;
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Home, { onNew: () => undefined })));

beforeEach(() => {
  localStorage.clear(); reloadSeen();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [live('done-away'), live('seen-it'), live('busy', { status: 'working', turnEndedAt: undefined })], projects: [], loadProjects: async () => undefined, settings: {} as never });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); reloadSeen(); });

describe.skipIf(!reactDevBuild)('Home › Running now', () => {
  it('says when a session finished and that it was not looked at yet', () => {
    act(() => useSeen.setState({ seen: { 'done-away': at - 60_000, 'seen-it': at, busy: at } }));
    show();
    expect(within(card('done-away')).getByTestId('running-unseen').textContent).toMatch(/^✓ Finished at (2:05 PM|Oct 14, 2:05 PM), not looked at yet$/);
    expect(within(card('seen-it')).queryByTestId('running-unseen')).toBeNull();
    expect(within(card('busy')).queryByTestId('running-unseen')).toBeNull();
  });

  it('says nothing for a session started outside CodeWorks (no tmux): it has no tab to open, so it could never clear', () => {
    act(() => useApp.setState({ sessions: [live('outside', { tmux: undefined, source: 'external' })] }));
    act(() => useSeen.setState({ seen: { outside: at - 60_000 } }));
    show();
    expect(card('outside')).toBeTruthy();
    expect(within(card('outside')).queryByTestId('running-unseen')).toBeNull();
  });

  it('says nothing for sessions this device has never had in front', () => {
    show();
    expect(screen.queryAllByTestId('running-unseen')).toEqual([]);
  });
});
