import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, act, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Home and hiding: a Hide menu on each row, "N hidden · Show them", Unhide on the
// hidden rows, and a Hidden folders list. Resume / Continue last are the account-choice split button (ResumeSplit).
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.hidden.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method: string; body?: unknown }> = [];
const over = vi.hoisted(() => ({ hidden: { sessions: [] as string[], folders: [] as Array<{ path: string; below: boolean }> }, histExtra: {} as { hiddenCount?: number; hiddenIds?: string[] } }));
const OPEN_ROW = { id: 'aaaaaaaa-0000-4000-8000-000000000001', cwd: '/srv/www/shop', project: 'shop', title: 'Login page work', lastActivity: 1, messageCount: 4 };
const HIDDEN_ROW = { id: 'aaaaaaaa-0000-4000-8000-000000000002', cwd: '/srv/www/notes/desk-a', project: 'notes', title: 'Desk A', lastActivity: 2, messageCount: 9 };
const ENDED_ROW = { id: 'aaaaaaaa-0000-4000-8000-000000000003', cwd: '/srv/www/shop', project: 'shop', title: 'Old chat', lastActivity: 3, messageCount: 2 };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { method?: string; body?: unknown }) => {
      calls.push({ path: p, method: opts?.method ?? (opts?.body !== undefined ? 'POST' : 'GET'), body: opts?.body });
      if (p === '/api/hidden') return over.hidden;
      if (p === '/api/accounts') return { accounts: [{ id: '1', name: 'Main', loggedIn: true }, { id: '2', name: 'claude2', loggedIn: false }] };
      if (p.startsWith('/api/history?')) {
        const showHidden = new URLSearchParams(p.slice(p.indexOf('?') + 1)).get('showHidden') === '1';
        return { sessions: showHidden ? [HIDDEN_ROW, OPEN_ROW, ENDED_ROW] : [OPEN_ROW, ENDED_ROW], projects: ['shop', 'notes'], ...(showHidden ? {} : over.histExtra) };
      }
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
const { foldersCovering, rowHidden } = await import('./Home');
const { useApp } = await import('../../store/app');
const { openOrContinue } = await import('../parts/actions');
import type { SessionView } from '../../lib/types';

const sess = (id: string, status: SessionView['status'], extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-${id}`, project: 'shop', cwd: '/srv/www/shop', status, since: 1, activity: 'Working',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks', ...extra,
});
const SESSIONS = [
  sess(OPEN_ROW.id, 'working', { name: 'Login fix' }),
  sess(HIDDEN_ROW.id, 'idle', { name: 'Desk A', project: 'notes', cwd: '/srv/www/notes/desk-a', hidden: true }),
];

const history = () => calls.filter((c) => c.path.startsWith('/api/history?')).map((c) => new URLSearchParams(c.path.slice(c.path.indexOf('?') + 1)));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const card = (title: string) => screen.getByText(title, { selector: 'span' }).closest('div[class]')!.parentElement as HTMLElement;
const rowNames = () => [...document.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td span')?.textContent);
const rowOf = (name: string) => [...document.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('td span')?.textContent === name) as HTMLElement;
const puts = () => calls.filter((c) => c.method !== 'GET' && /hidden/.test(c.path));
const open = async () => {
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Home, { onNew: () => undefined })));
  await wait(0);
};

beforeEach(() => {
  calls.length = 0; localStorage.clear(); over.hidden = { sessions: [], folders: [] }; over.histExtra = {}; vi.mocked(openOrContinue).mockClear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: SESSIONS, projects: [], loadProjects: async () => undefined, showHidden: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); useApp.setState({ sessions: [], showHidden: false }); });

describe('hidden rows and folders (pure)', () => {
  it('a folder rule covers the folder itself, and the folders under it only with below', () => {
    const rules = [{ path: '/srv/www/notes', below: false }, { path: '/srv/www/old', below: true }];
    expect(foldersCovering(rules, '/srv/www/notes')).toHaveLength(1);
    expect(foldersCovering(rules, '/srv/www/notes/desk-a')).toHaveLength(0);
    expect(foldersCovering(rules, '/srv/www/old/deep/er')).toHaveLength(1);
    expect(foldersCovering(rules, '/srv/www/older')).toHaveLength(0);
    expect(foldersCovering(rules, undefined)).toEqual([]);
  });
  it('a row is hidden by its own mark or the server list (the server already judged its folder rules)', () => {
    const none = { sessions: [], folders: [] };
    const r = { id: 'x1', cwd: '/srv/www/notes/desk-a' };
    expect(rowHidden(r, undefined, none)).toBe(false);
    expect(rowHidden(r, sess('x1', 'idle', { hidden: true }), none)).toBe(true);
    expect(rowHidden(r, undefined, { sessions: ['x1'], folders: [] })).toBe(true);
    expect(rowHidden(r, undefined, { sessions: [], folders: [{ path: '/srv/www/notes', below: true }] })).toBe(false);
    // A row with a live view trusts the server's stamp: its folder and the ids are not looked at again.
    const v = sess('x1', 'idle', { taskFile: '/srv/www/shop/.codeworks/task-a.md', cwd: '/srv/www/notes/desk-a' });
    expect(rowHidden(r, v, { sessions: [], folders: [{ path: '/srv/www/notes', below: true }] })).toBe(false);
    expect(rowHidden(r, sess('x1', 'idle', { host: 'pi' }), { sessions: [], folders: [{ path: '/srv/www/notes', below: true }] })).toBe(false); // a box's folder of the same name
    expect(rowHidden(r, sess('x1', 'idle', { hidden: true }), none)).toBe(true);
    // A past row the server marked hidden (Show them on).
    expect(rowHidden({ ...r, hidden: true }, undefined, none)).toBe(true);
  });
});

describe.skipIf(!reactDevBuild)('Home with hidden sessions', () => {
  it('leaves a hidden session out of Running now, At a glance and the list, and says how many are hidden', async () => {
    await open();
    expect(within(card('Running now')).queryByText(/Desk A/)).toBeNull();
    expect(rowNames()).toEqual(['Login fix', 'Old chat']);
    expect(history().every((q) => !q.has('showHidden'))).toBe(true);
    expect(screen.getByText('1 hidden · Show them')).toBeTruthy();
    expect((screen.getByRole('switch', { name: /Show them/ }) as HTMLInputElement).checked).toBe(false);
    expect(document.querySelectorAll('[data-testid="hidden-tag"]')).toHaveLength(0);
  });

  it('"Show them" lists it, marked hidden with an Unhide button, asks the history for hidden rows, and is remembered', async () => {
    await open();
    fireEvent.click(screen.getByRole('switch', { name: /Show them/ }));
    await wait(0);
    expect(history().at(-1)!.get('showHidden')).toBe('1');
    expect(localStorage.getItem('cw-show-hidden')).toBe('1');
    expect(rowNames()).toContain('Desk A');
    const row = rowOf('Desk A');
    expect(within(row).getByTestId('hidden-tag').textContent).toBe('hidden');
    expect(within(row).getByTestId('row-unhide')).toBeTruthy();
    expect(within(row).queryByTestId('row-hide')).toBeNull();
    expect(within(card('Running now')).getByText(/Desk A/)).toBeTruthy();
    expect(within(rowOf('Login fix')).getByTestId('row-hide')).toBeTruthy();
  });

  it('Unhide on a row shows the session again through the server', async () => {
    useApp.setState({ showHidden: true });
    await open();
    fireEvent.click(within(rowOf('Desk A')).getByTestId('row-unhide'));
    await wait(0);
    expect(puts()).toEqual([{ path: `/api/sessions/${HIDDEN_ROW.id}/hidden`, method: 'PUT', body: { hidden: false } }]);
  });

  it('Unhide on a row hidden by its folder also lifts that folder', async () => {
    over.hidden = { sessions: [], folders: [{ path: '/srv/www/notes', below: true }] };
    useApp.setState({ showHidden: true, sessions: [SESSIONS[0], { ...SESSIONS[1], hidden: true }] });
    await open();
    fireEvent.click(within(rowOf('Desk A')).getByTestId('row-unhide'));
    await wait(0);
    expect(puts().map((c) => [c.path, c.body])).toEqual([
      [`/api/sessions/${HIDDEN_ROW.id}/hidden`, { hidden: false }],
      ['/api/hidden/folders', { path: '/srv/www/notes', below: true, hidden: false }],
    ]);
  });

  it('the Hide menu hides the session, its folder, or its folder and everything under it', async () => {
    await open();
    const hide = async (item: string) => {
      calls.length = 0;
      fireEvent.click(within(rowOf('Login fix')).getByTestId('row-hide'));
      await wait(0);
      fireEvent.click(screen.getByTestId(item));
      await wait(0);
      return puts().map((c) => [c.path, c.method, c.body]);
    };
    expect(await hide('hide-session')).toEqual([[`/api/sessions/${OPEN_ROW.id}/hidden`, 'PUT', { hidden: true }]]);
    expect(await hide('hide-folder')).toEqual([['/api/hidden/folders', 'PUT', { path: '/srv/www/shop', below: false, hidden: true }]]);
    expect(await hide('hide-folder-below')).toEqual([['/api/hidden/folders', 'PUT', { path: '/srv/www/shop', below: true, hidden: true }]]);
  });

  it('counts the history rows the server left out too, each session once, and says how many folders are hidden', async () => {
    const OTHER = 'aaaaaaaa-0000-4000-8000-000000000009';
    // The live hidden session (HIDDEN_ROW) is also a hidden history row: one session. OTHER is only a history row.
    over.histExtra = { hiddenCount: 2, hiddenIds: [HIDDEN_ROW.id, OTHER] };
    over.hidden = { sessions: [], folders: [{ path: '/srv/www/old', below: true }, { path: '/srv/www/tmp', below: false }] };
    await open();
    expect(screen.getByText('2 hidden (2 folders) · Show them')).toBeTruthy();
    over.hidden = { sessions: [], folders: [{ path: '/srv/www/old', below: true }] };
    cleanup();
    await open();
    expect(screen.getByText('2 hidden (1 folder) · Show them')).toBeTruthy();
  });

  it('while Show them is on, a muted note says hidden sessions show and alert again', async () => {
    await open();
    expect(screen.queryByTestId('show-hidden-note')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: /Show them/ }));
    await wait(0);
    expect(screen.getByTestId('show-hidden-note').textContent).toBe('Hidden sessions show and alert again while this is on.');
  });

  it("the Hide menu offers the folder CodeWorks started the session in (launch.cwd), with the full path as each item's tooltip", async () => {
    useApp.setState({ sessions: [sess(OPEN_ROW.id, 'working', { name: 'Login fix', cwd: '/srv/www/shop/sub', launch: { cwd: '/srv/www/shop' } })] });
    await open();
    fireEvent.click(within(rowOf('Login fix')).getByTestId('row-hide'));
    await wait(0);
    expect(screen.getByTestId('hide-folder').getAttribute('title')).toBe('/srv/www/shop');
    expect(screen.getByTestId('hide-folder-below').getAttribute('title')).toBe('/srv/www/shop and every folder under it');
    fireEvent.click(screen.getByTestId('hide-folder'));
    await wait(0);
    expect(puts().map((c) => c.body)).toEqual([{ path: '/srv/www/shop', below: false, hidden: true }]);
  });

  it('the Hide menu names the folder, and a session on a box offers no folder choice', async () => {
    useApp.setState({ sessions: [SESSIONS[0], sess('boxed', 'idle', { name: 'Pi work', host: 'pi' })] });
    over.hidden = { sessions: [], folders: [] };
    await open();
    fireEvent.click(within(rowOf('Login fix')).getByTestId('row-hide'));
    await wait(0);
    expect((screen.getByTestId('hide-folder')).textContent).toBe('Hide every session in shop');
    cleanup();
    await open();
    fireEvent.click(within(rowOf('Pi work')).getByTestId('row-hide'));
    await wait(0);
    expect(screen.getByTestId('hide-session')).toBeTruthy();
    expect(screen.queryByTestId('hide-folder')).toBeNull();
  });

  it('Hidden folders lists each folder with Unhide, and Unhide everything clears all', async () => {
    over.hidden = { sessions: [], folders: [{ path: '/srv/www/old', below: true }, { path: '/srv/www/tmp', below: false }] };
    await open();
    fireEvent.click(screen.getByTestId('hidden-folders'));
    await wait(0);
    const list = screen.getByTestId('hidden-folders-list');
    expect(within(list).getAllByTestId('hidden-folder').map((d) => d.textContent)).toEqual(['/srv/www/old and the folders under itUnhide', '/srv/www/tmpUnhide']);
    calls.length = 0;
    fireEvent.click(within(within(list).getAllByTestId('hidden-folder')[0]).getByTestId('folder-unhide'));
    await wait(0);
    expect(puts()).toEqual([{ path: '/api/hidden/folders', method: 'PUT', body: { path: '/srv/www/old', below: true, hidden: false } }]);
    calls.length = 0;
    fireEvent.click(within(list).getByTestId('unhide-all'));
    await wait(0);
    expect(puts().map((c) => [c.path, c.method])).toEqual([['/api/hidden/clear', 'POST']]);
  });

  it('the controls stay away while nothing is hidden', async () => {
    over.hidden = { sessions: [], folders: [] };
    useApp.setState({ sessions: [SESSIONS[0]] });
    await open();
    expect(screen.queryByTestId('home-show-hidden')).toBeNull();
    expect(screen.queryByTestId('hidden-folders')).toBeNull();
    expect(within(rowOf('Login fix')).getByTestId('row-hide')).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('Resume is the account-choice split button', () => {
  it('an ended session\'s Resume keeps its account on the main part; the menu resumes on Main, and claude2 is disabled while signed out', async () => {
    await open();
    await wait(0);
    const row = rowOf('Old chat');
    expect(row).toBeTruthy();
    const split = within(row).getByTestId('resume-split');
    expect(split.textContent).toContain('Resume');
    fireEvent.click(within(split).getByText('Resume'));
    await wait(0);
    expect(vi.mocked(openOrContinue)).toHaveBeenLastCalledWith(expect.objectContaining({ id: ENDED_ROW.id }), expect.not.objectContaining({ account: expect.anything() }));
    const arrow = split.querySelectorAll('button')[1] as HTMLElement;
    fireEvent.click(arrow);
    await wait(0);
    const main = screen.getByTestId('resume-on-1');
    expect(screen.getByTestId('resume-on-2').textContent).toBe('Resume on claude2 · not signed in');
    expect(screen.getByTestId('resume-on-2').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(main);
    await wait(0);
    expect(vi.mocked(openOrContinue)).toHaveBeenLastCalledWith(expect.objectContaining({ id: ENDED_ROW.id }), expect.objectContaining({ account: '1' }));
  });
});
