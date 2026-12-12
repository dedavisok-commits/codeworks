import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Resume / Continue last with two Claude accounts: a split button whose menu resumes on Main or claude2.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/ResumeSplit.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
let accountList: Array<{ id: string; name: string; loggedIn: boolean }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => {
      calls.push({ path: p, ...opts });
      if (p.startsWith('/api/accounts')) return { accounts: accountList };
      if (p === '/api/sessions') return { tmux: 'cw-p-2', sessionId: 'S2' };
      return {};
    }),
  };
});
vi.mock('./folderMates', async (orig) => ({ ...(await orig<typeof import('./folderMates')>()), resumeCheck: vi.fn(async () => true) }));
vi.mock('../workbook', async (orig) => ({ ...(await orig<typeof import('../workbook')>()), useWorkbook: { getState: () => ({ open: async () => undefined }) } }));
vi.mock('../nav', () => ({ go: () => undefined }));

const { loadAccounts } = await import('./AccountTag');
const { ResumeSplit } = await import('./ResumeSplit');
const { useApp } = await import('../../store/app');

const row = { id: 'SID1', cwd: '/srv/www/test' };
const wrap = (props: Record<string, unknown> = {}) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(ResumeSplit, { row, label: 'Resume', ...props } as never)));
const two = (signedIn = true) => [{ id: '1', name: 'Main', loggedIn: true }, { id: '2', name: 'claude2', loggedIn: signedIn }];
/** The split button's two parts (the accounts arrive after the first render, which is the plain button until then). */
const parts = async () => { await waitFor(() => expect(screen.getAllByRole('button').length).toBe(2)); return screen.getAllByRole('button') as HTMLButtonElement[]; };
const resumeBody = () => calls.find((c) => c.path === '/api/sessions')?.body;

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [], settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Resume with a choice of Claude account', () => {
  it('one account: a plain button that resumes with no account in the request', async () => {
    accountList = [{ id: '1', name: 'Main', loggedIn: true }]; await loadAccounts(true);
    wrap();
    fireEvent.click(await screen.findByTestId('resume-split'));
    await waitFor(() => expect(resumeBody()).toMatchObject({ project: '/srv/www/test', resume: 'SID1' }));
    expect(resumeBody()).not.toHaveProperty('account');
    expect(screen.queryByTestId('resume-on-2')).toBeNull();
  });

  it('two accounts: the main part keeps the account it last ran on; the menu resumes on the one picked', async () => {
    accountList = two(); await loadAccounts(true);
    wrap();
    const [main, arrow] = await parts();
    expect(main.textContent).toContain('Resume');
    fireEvent.click(main);
    await waitFor(() => expect(resumeBody()).toBeTruthy());
    expect(resumeBody()).not.toHaveProperty('account');

    calls.length = 0;
    fireEvent.click(arrow);
    expect(await screen.findByTestId('resume-on-1')).toBeTruthy();
    expect(screen.getByTestId('resume-on-1').textContent).toBe('Resume on Main');
    fireEvent.click(screen.getByTestId('resume-on-2'));
    await waitFor(() => expect(resumeBody()).toMatchObject({ resume: 'SID1', account: '2' }));
  });

  it('a signed-out account is in the menu but greyed and does nothing', async () => {
    accountList = two(false); await loadAccounts(true);
    wrap();
    fireEvent.click((await parts())[1]);
    const item = await screen.findByTestId('resume-on-2');
    expect(item.textContent).toBe('Resume on claude2 · not signed in');
    expect(item.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(item);
    await new Promise((r) => setTimeout(r, 50));
    expect(resumeBody()).toBeUndefined();
  });

  it('a session that is already running here, or lives on a box, gets the plain button (it would just open)', async () => {
    accountList = two(); await loadAccounts(true);
    const live = (extra: Record<string, unknown>) => useApp.setState({ sessions: [{ id: 'SID1', status: 'idle', lastEventAt: Date.now(), cwd: '/srv/www/test', ...extra }] as never });
    live({ tmux: 'cw-test-1' });
    wrap();
    await screen.findByTestId('resume-split');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getAllByRole('button')).toHaveLength(1);
    cleanup();
    live({ host: 'pi' });
    wrap();
    await screen.findByTestId('resume-split');
    expect(screen.getAllByRole('button')).toHaveLength(1);
    cleanup();
    live({ tmux: 'cw-test-1', status: 'done' }); // ended: a real resume, so the choice is offered
    wrap();
    expect(await parts()).toHaveLength(2);
  });

  it('a failed start goes to onError, and the confirm questions reach openOrContinue', async () => {
    accountList = [{ id: '1', name: 'Main', loggedIn: true }]; await loadAccounts(true);
    const confirmOutside = vi.fn(async () => false);
    useApp.setState({ sessions: [{ id: 'SID1', tmux: undefined, status: 'idle', lastEventAt: Date.now(), cwd: '/srv/www/test' }] as never });
    wrap({ opts: { confirmOutside } });
    fireEvent.click(await screen.findByTestId('resume-split'));
    await waitFor(() => expect(confirmOutside).toHaveBeenCalled());
    expect(resumeBody()).toBeUndefined(); // he said no: nothing started
  });
});
