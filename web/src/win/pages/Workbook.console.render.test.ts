import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet } from '../workbook';

// The console helper's flash (C): while a console job of a session waits for the owner's
// approval, that session's worksheet tab flashes as needing him, the same flash as a question. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.console.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const srv = vi.hoisted(() => ({ jobs: [] as unknown[] }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => (p === '/api/console/jobs' ? { jobs: srv.jobs } : {})) };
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
const { useConsoleStore } = await import('../parts/consoleJobs');

const session = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: 'Waiting', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const LAYOUT: Layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'wc', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (id: string): Sheet => ({ sessionId: id, tmux: `cw-${id}`, cwd: '/srv/www/test', layout: LAYOUT });
const tab = (name: string) => screen.getAllByTestId('sheet-tab').find((t) => t.textContent?.startsWith(name)) as HTMLElement;
const waitingJob = (sessionId: string) => ({ id: `k-${sessionId}`, sessionId, project: '/srv/www/test', site: 'Google Cloud Console', url: '', title: 'Turn on Maps', steps: [], status: 'waiting', createdAt: 1, log: [] });
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));

beforeEach(() => {
  srv.jobs = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [session('A'), session('B')], events: [] });
  useWorkbook.setState({ sheets: [sheet('A'), sheet('B')], active: 'A' });
  useConsoleStore.setState({ waiting: [] });
});
afterEach(() => { flushSaves(); cleanup(); vi.unstubAllGlobals(); useConsoleStore.setState({ waiting: [] }); useApp.setState({ events: [] }); });

describe.skipIf(!reactDevBuild)('worksheet tabs and the console helper', () => {
  it("a session with a console job waiting flashes its tab as needing the owner, though it is idle; the other tab doesn't", async () => {
    srv.jobs = [waitingJob('B')];
    show();
    await waitFor(() => expect(tab('B').className).toMatch(/cw-tab-needs/));
    expect(tab('B').getAttribute('data-needs')).toBe('true');
    expect(tab('A').className).not.toMatch(/cw-tab-needs/);
    expect(tab('A').getAttribute('data-needs')).toBeNull();
  });

  it('the flash goes when the job is approved or declined (the console_job message reads the list again)', async () => {
    srv.jobs = [waitingJob('B')];
    show();
    await waitFor(() => expect(tab('B').className).toMatch(/cw-tab-needs/));
    srv.jobs = [];
    act(() => useApp.setState({ consoleVersion: useApp.getState().consoleVersion + 1 }));
    await waitFor(() => expect(tab('B').className).not.toMatch(/cw-tab-needs/));
  });

  it("a session on a box that can't be reached never flashes, as for a question", async () => {
    useApp.setState({ sessions: [session('A'), session('B', { host: 'lamp2', hostDown: true })] });
    srv.jobs = [waitingJob('B')];
    show();
    await waitFor(() => expect(useConsoleStore.getState().waiting).toHaveLength(1));
    expect(tab('B').className).not.toMatch(/cw-tab-needs/);
  });
});
