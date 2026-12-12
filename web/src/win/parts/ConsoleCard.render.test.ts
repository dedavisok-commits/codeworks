import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { ProjectInfo, SessionView } from '../../lib/types';
import type { ConsoleJob } from './consoleJobs';

// The console helper's card in the Conversation window (C): the plan with Approve and
// Decline for a waiting job and its progress while it works; once it ends the card is gone.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/ConsoleCard.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
const srv = vi.hoisted(() => ({ jobs: [] as unknown[], fail: '' }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, o: { body?: unknown } = {}) => {
      calls.push({ path: p, ...o });
      if (o.body !== undefined && srv.fail) throw new Error(srv.fail);
      if (p.startsWith('/api/console/jobs?project=')) return { jobs: srv.jobs };
      return {};
    }),
  };
});

const { default: ConsoleCard } = await import('./ConsoleCard');
const { useApp } = await import('../../store/app');
const { useConsoleStore } = await import('./consoleJobs');

const NOW = Date.now();
const PROJECT = '/srv/www/shop';
const session = (id = 'S1') => ({ id, tmux: `cw-${id}`, project: 'shop', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' }) as unknown as SessionView;
const job = (id: string, over: Partial<ConsoleJob> = {}): ConsoleJob => ({
  id, sessionId: 'S1', project: PROJECT, site: 'Google Cloud Console', url: 'https://console.cloud.google.com/', title: 'Turn on the Maps API',
  steps: ['Open the shop project', 'Enable the Maps API', 'Make a key', 'Put the key in .env'], status: 'waiting', createdAt: NOW - 60_000, log: [], ...over,
});
const show = (s = session()) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ConsoleCard, { session: s })));
const posts = () => calls.filter((c) => c.body !== undefined);

beforeEach(() => {
  calls.length = 0; srv.jobs = []; srv.fail = '';
  useApp.setState({ projects: [{ name: 'shop', path: PROJECT, root: '/srv/www' }] as ProjectInfo[], sessions: [session()], events: [] });
  useConsoleStore.setState({ waiting: [] });
});
afterEach(() => { cleanup(); useApp.setState({ events: [] }); useConsoleStore.setState({ waiting: [] }); });

describe.skipIf(!reactDevBuild)('the console job card in the Conversation window', () => {
  it('a waiting job: the site, the title and the numbered steps with Approve and Decline', async () => {
    srv.jobs = [job('k3')];
    show();
    const card = await screen.findByTestId('console-card');
    expect(card.dataset.status).toBe('waiting');
    expect(card.textContent).toContain('Console job · Google Cloud Console');
    expect(within(card).getByTestId('console-title').textContent).toBe('Turn on the Maps API');
    expect(Array.from(within(card).getByTestId('console-steps').querySelectorAll('li')).map((l) => l.textContent)).toEqual(['Open the shop project', 'Enable the Maps API', 'Make a key', 'Put the key in .env']);
    expect(within(card).getByTestId('console-steps').tagName).toBe('OL');
    expect(calls[0].path).toBe('/api/console/jobs?project=%2Fsrv%2Fwww%2Fshop');
    expect(posts()).toEqual([]);
  });

  it('Approve and Decline each send the one call for this job and project, and nothing else', async () => {
    srv.jobs = [job('k3')];
    show();
    fireEvent.click(await screen.findByTestId('console-approve'));
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/console/jobs/k3/approve', body: { project: PROJECT } }]));
    cleanup(); calls.length = 0;
    show();
    fireEvent.click(await screen.findByTestId('console-decline'));
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/console/jobs/k3/decline', body: { project: PROJECT } }]));
  });

  it('a job his own message approved says so, and Stop sends the one call for this job (not asked twice)', async () => {
    srv.jobs = [job('k16', { status: 'approved', approvedAt: NOW, approvedBy: 'order', approvedWords: 'Start a console job and fix grok' })];
    show();
    const card = await screen.findByTestId('console-card');
    expect(card.dataset.status).toBe('approved');
    expect(within(card).getByTestId('console-approved-by').textContent).toBe('Approved by your message: “Start a console job and fix grok”');
    expect(within(card).queryByTestId('console-approve')).toBeNull();
    fireEvent.click(within(card).getByTestId('console-stop'));
    await waitFor(() => expect(posts()).toEqual([{ path: '/api/console/jobs/k16/stop', body: { project: PROJECT } }]));
  });

  it('a job approved with the button has Stop but no "approved by your message" line', async () => {
    srv.jobs = [job('k4', { status: 'approved', approvedAt: NOW, approvedBy: 'button' })];
    show();
    const card = await screen.findByTestId('console-card');
    expect(within(card).queryByTestId('console-approved-by')).toBeNull();
    expect(within(card).getByTestId('console-stop')).toBeTruthy();
  });

  it("a refusal shows in the server's own words and the buttons work again", async () => {
    srv.jobs = [job('k3')];
    srv.fail = 'That job is not waiting any more';
    show();
    fireEvent.click(await screen.findByTestId('console-approve'));
    expect((await screen.findByTestId('console-error')).textContent).toBe('That job is not waiting any more');
    expect((screen.getByTestId('console-approve') as HTMLButtonElement).disabled).toBe(false);
  });

  it('an approved job: Working · Step N of M and the newest change; it follows the console_job message', async () => {
    srv.jobs = [job('k3', { status: 'approved', stepNow: 3, log: [{ at: 1, kind: 'change', text: 'Turned on the Maps API in shop-prod' }, { at: 2, kind: 'action', text: 'Clicked "Create credentials"' }] })];
    show();
    expect((await screen.findByTestId('console-progress')).textContent).toBe('Working · Step 3 of 4');
    expect(screen.getByTestId('console-newest').textContent).toBe('Latest: Turned on the Maps API in shop-prod');
    expect(screen.queryByTestId('console-approve')).toBeNull();
    srv.jobs = [job('k3', { status: 'approved', stepNow: 4, log: [{ at: 1, kind: 'change', text: 'Turned on the Maps API in shop-prod' }, { at: 3, kind: 'change', text: 'Made key "shop-maps" and put it in .env' }] })];
    act(() => useApp.setState({ consoleVersion: useApp.getState().consoleVersion + 1 }));
    await waitFor(() => expect(screen.getByTestId('console-progress').textContent).toBe('Working · Step 4 of 4'));
    expect(screen.getByTestId('console-newest').textContent).toBe('Latest: Made key "shop-maps" and put it in .env');
  });

  it('a job that has ended leaves the card at once, done, declined or stopped (the owner: "that was a test and its over"); another session\'s job never shows', async () => {
    for (const status of ['done', 'declined', 'stopped'] as const) {
      srv.jobs = [job('k3', { status, endedAt: NOW - 1000, summary: 'Maps API is on' }), job('k7', { sessionId: 'S2' })];
      show();
      await waitFor(() => expect(calls.length).toBeGreaterThan(0));
      expect(screen.queryByTestId('console-card'), status).toBeNull();
      cleanup();
      calls.length = 0;
    }
  });

  it('a card on show goes promptly when its job ends: finish and decline by their console_job message, stop by the session ending', async () => {
    const bump = () => act(() => useApp.setState({ consoleVersion: useApp.getState().consoleVersion + 1 }));
    // Finished: the card shows Working, console_finish sends console_job, and the card is gone with no poll needed.
    srv.jobs = [job('k3', { status: 'approved', stepNow: 2 })];
    show();
    expect((await screen.findByTestId('console-card')).dataset.status).toBe('approved');
    srv.jobs = [job('k3', { status: 'done', endedAt: NOW, summary: 'Maps API is on' })];
    bump();
    await waitFor(() => expect(screen.queryByTestId('console-card')).toBeNull(), { timeout: 1000 });
    cleanup();
    // Declined on another device: the console_job message takes the waiting card away.
    srv.jobs = [job('k4')];
    show();
    expect((await screen.findByTestId('console-card')).dataset.status).toBe('waiting');
    srv.jobs = [job('k4', { status: 'declined', endedAt: NOW })];
    bump();
    await waitFor(() => expect(screen.queryByTestId('console-card')).toBeNull(), { timeout: 1000 });
    cleanup();
    // Stopped: the session ends. The server sends no message for that, so the card goes on the session's own status and
    // asks the list again (which is what makes the server record the stop).
    srv.jobs = [job('k5')];
    const r = show();
    expect((await screen.findByTestId('console-card')).dataset.status).toBe('waiting');
    calls.length = 0;
    r.rerender(createElement(FluentProvider, { theme: webLightTheme }, createElement(ConsoleCard, { session: { ...session(), status: 'done' } as SessionView })));
    expect(screen.queryByTestId('console-card')).toBeNull();
    await waitFor(() => expect(calls.map((c) => c.path)).toContain('/api/console/jobs?project=%2Fsrv%2Fwww%2Fshop'));
  });

  it("a waiting job the project's list doesn't hold (a folder that is no project) still shows, from the shared waiting list", async () => {
    useApp.setState({ projects: [] });
    useConsoleStore.setState({ waiting: [job('k8')] });
    show();
    expect((await screen.findByTestId('console-card')).dataset.job).toBe('k8');
    expect(calls).toEqual([]);
  });
});

describe.skipIf(!reactDevBuild)('the card on screen, for "approved" typed in the chat (help console-word)', () => {
  it('a waiting card says which job it shows (useCardShown); a working one, an ended session or a closed card says none', async () => {
    const { useCardShown } = await import('./consoleJobs');
    srv.jobs = [job('k3')];
    const r = show();
    await screen.findByTestId('console-card');
    expect(useCardShown.getState().shown.S1?.id).toBe('k3');
    const r2 = show(); // a second Conversation window of the session
    await waitFor(() => expect(useCardShown.getState().shown.S1?.n).toBe(2));
    r2.unmount();
    expect(useCardShown.getState().shown.S1?.id).toBe('k3'); // the first still shows it
    r.unmount();
    expect(useCardShown.getState().shown.S1).toBeUndefined();
    srv.jobs = [job('k3', { status: 'approved', approvedAt: NOW })];
    show();
    await screen.findByTestId('console-card');
    expect(useCardShown.getState().shown.S1).toBeUndefined();
    cleanup();
    srv.jobs = [job('k4')];
    show({ ...session(), status: 'done' } as SessionView);
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(useCardShown.getState().shown.S1).toBeUndefined();
  });
});
