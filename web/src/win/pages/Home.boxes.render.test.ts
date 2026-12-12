import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Home, the Sessions list and session cards with sessions on other boxes: a small
// box label beside the project, and "Box unreachable" instead of the status while the box can't be reached. Invented
// stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.boxes.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const row = (id: string, project: string, title: string) => ({ id, cwd: '/srv/www/test', project, title, lastActivity: 1, messageCount: 2 });
const ROWS = [row('L1', 'test', 'Local work'), row('B1', 'lamp2:shop', 'Box work'), row('B2', 'lamp2:blog', 'Box down')];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => (p.startsWith('/api/history?') ? { sessions: ROWS, projects: ['test'] } : {})) };
});
vi.mock('../parts/actions', async (orig) => ({ ...(await orig<typeof import('../parts/actions')>()), recent: async () => [], openSheet: vi.fn(async () => undefined), openOrContinue: vi.fn(async () => undefined) }));
vi.mock('../Shell', () => ({ liveSessions: (s: Array<{ status: string }>) => s.filter((x) => x.status !== 'done'), sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/InterviewDialog', () => ({ default: () => null }));
vi.mock('../parts/NewProjectDialog', () => ({ default: () => null }));
vi.mock('../parts/HandoffPicker', () => ({ default: () => null, fromHandoffPrompt: (p: string) => p }));

const { default: Home } = await import('./Home');
const { default: SessionList } = await import('../parts/SessionList');
const { default: SessionCard } = await import('../parts/SessionCard');
const { useApp } = await import('../../store/app');

const now = Date.now();
const live = (id: string, project: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project, cwd: '/srv/www/test', status: 'working', since: now, activity: 'Editing a file', subagents: [], tasks: [],
  startedAt: now, lastEventAt: now, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const SESSIONS = [live('L1', 'test'), live('B1', 'lamp2:shop', { host: 'lamp2' }), live('B2', 'lamp2:blog', { host: 'lamp2', hostDown: true, status: 'needs_input' })];
const fluent = (child: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, child));
const tableRow = (title: string) => screen.getAllByText(title).map((el) => el.closest('tr')).find(Boolean) as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: SESSIONS, projects: [], loadProjects: async () => undefined, settings: { boxes: [{ id: 'lamp2', label: 'Lamp two' }] } as never });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('Home with sessions on another box', () => {
  it('labels box sessions with their box beside the project, and never a this server one', async () => {
    fluent(createElement(Home, { onNew: () => undefined }));
    await waitFor(() => expect(tableRow('Box work')).toBeTruthy());
    expect(within(tableRow('Box work')).getByTestId('box-tag').textContent).toBe('Lamp two');
    expect(within(tableRow('Box work')).getByText('lamp2:shop')).toBeTruthy();
    expect(within(tableRow('Local work')).queryByTestId('box-tag')).toBeNull();
  });

  it('shows "Box unreachable" instead of the status while its box is down', async () => {
    fluent(createElement(Home, { onNew: () => undefined }));
    await waitFor(() => expect(tableRow('Box down')).toBeTruthy());
    expect(within(tableRow('Box down')).getByTestId('box-unreachable').textContent).toBe('Box unreachable');
    expect(within(tableRow('Box down')).queryByText('Needs you')).toBeNull();
    expect(within(tableRow('Box work')).getByText('Working')).toBeTruthy();
    expect(within(tableRow('Box work')).queryByTestId('box-unreachable')).toBeNull();
    // Running now says it too, instead of what the session was last doing.
    expect(screen.getAllByText('Box unreachable').length).toBeGreaterThanOrEqual(2);
  });

  it('the Sessions list does the same', async () => {
    fluent(createElement(SessionList, {}));
    await waitFor(() => expect(tableRow('Box down')).toBeTruthy());
    expect(within(tableRow('Box work')).getByTestId('box-tag').textContent).toBe('Lamp two');
    expect(within(tableRow('Local work')).queryByTestId('box-tag')).toBeNull();
    expect(within(tableRow('Box down')).getByTestId('box-unreachable').textContent).toBe('Box unreachable');
  });

  it('a session card shows its box and "Box unreachable"', () => {
    fluent(createElement(SessionCard, { s: SESSIONS[2] }));
    expect(screen.getByTestId('box-tag').textContent).toBe('Lamp two');
    expect(screen.getAllByText(/Box unreachable/).length).toBeGreaterThan(0);
    expect(screen.queryByText('Needs you')).toBeNull();
    cleanup();
    fluent(createElement(SessionCard, { s: SESSIONS[0] }));
    expect(screen.queryByTestId('box-tag')).toBeNull();
    expect(screen.queryByText(/Box unreachable/)).toBeNull();
  });
});
