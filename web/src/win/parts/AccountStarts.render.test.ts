import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Interview me and New project ask which Claude account to start on (only while there are two), like New session.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/AccountStarts.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
let accountList: Array<{ id: string; name: string; loggedIn: boolean }> = [];
const TEMPLATE = { main: '/home/x/.claude/CLAUDE.md', sections: [{ id: 'rule', title: 'HARD RULE', text: '## HARD RULE\n\nNever.\n', required: true }], roots: ['/srv/www'] };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => {
      calls.push({ path: p, ...opts });
      if (p.startsWith('/api/accounts')) return { accounts: accountList };
      if (p === '/api/projects/template') return TEMPLATE;
      if (p === '/api/projects/new') return { dir: '/srv/www/parts', commit: null, gitError: 'no git', sessionError: 'tmux failed' };
      if (p === '/api/interviews' || p === '/api/sessions') return { tmux: 'cw-p-1', sessionId: 'S1' };
      return {};
    }),
  };
});
vi.mock('./MicButton', () => ({ default: () => null }));
vi.mock('./actions', async (orig) => ({ ...(await orig<typeof import('./actions')>()), openSheet: vi.fn(async () => undefined) }));

const { loadAccounts } = await import('./AccountTag');
const { default: InterviewDialog } = await import('./InterviewDialog');
const { default: NewProjectDialog } = await import('./NewProjectDialog');
const { useApp } = await import('../../store/app');

const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));
const two = (signedIn = true) => [{ id: '1', name: 'Main', loggedIn: true }, { id: '2', name: 'claude2', loggedIn: signedIn }];
const bodyOf = (path: string) => calls.find((c) => c.path === path)?.body;

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'shop', path: '/srv/www/shop', root: '/srv/www' }] as never, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('Claude account on Interview me and New project', () => {
  it('Interview me: with two accounts it asks, and sends the pick; a signed-out one is greyed', async () => {
    accountList = two(false); await loadAccounts(true);
    wrap(createElement(InterviewDialog, { onClose: () => undefined, initialProject: '/srv/www/shop' }));
    expect(((await screen.findByRole('radio', { name: 'claude2 · not signed in' })) as HTMLInputElement).disabled).toBe(true);
    cleanup();
    accountList = two(); await loadAccounts(true);
    wrap(createElement(InterviewDialog, { onClose: () => undefined, initialProject: '/srv/www/shop' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'claude2' }));
    fireEvent.change(screen.getByLabelText('Your idea'), { target: { value: 'A parts screen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start the interview' }));
    await waitFor(() => expect(bodyOf('/api/interviews')).toMatchObject({ project: '/srv/www/shop', account: '2' }));
  });

  it('with Main signed out the start pages begin on claude2; Main stays the default when it is signed in', async () => {
    accountList = [{ id: '1', name: 'Main', loggedIn: false }, { id: '2', name: 'claude2', loggedIn: true }]; await loadAccounts(true);
    wrap(createElement(InterviewDialog, { onClose: () => undefined, initialProject: '/srv/www/shop' }));
    await waitFor(() => expect((screen.getByRole('radio', { name: 'claude2' }) as HTMLInputElement).checked).toBe(true));
    fireEvent.change(screen.getByLabelText('Your idea'), { target: { value: 'A parts screen' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start the interview' }));
    await waitFor(() => expect(bodyOf('/api/interviews')).toMatchObject({ account: '2' }));
    cleanup();
    wrap(createElement(NewProjectDialog, { onClose: () => undefined }));
    await waitFor(() => expect((screen.getByRole('radio', { name: 'claude2' }) as HTMLInputElement).checked).toBe(true));
    cleanup();
    accountList = two(); await loadAccounts(true);
    wrap(createElement(InterviewDialog, { onClose: () => undefined, initialProject: '/srv/www/shop' }));
    await waitFor(() => expect((screen.getByRole('radio', { name: 'Main' }) as HTMLInputElement).checked).toBe(true));
  });

  it('Interview me: with one account there is no question and no account is sent', async () => {
    accountList = [{ id: '1', name: 'Main', loggedIn: true }]; await loadAccounts(true);
    wrap(createElement(InterviewDialog, { onClose: () => undefined, initialProject: '/srv/www/shop' }));
    fireEvent.change(await screen.findByLabelText('Your idea'), { target: { value: 'A parts screen' } });
    expect(screen.queryByTestId('iv-account')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start the interview' }));
    await waitFor(() => expect(bodyOf('/api/interviews')).toBeTruthy());
    expect(bodyOf('/api/interviews')).not.toHaveProperty('account');
  });

  it('New project: sends the pick in the session, and again when Start the session retries', async () => {
    accountList = two(); await loadAccounts(true);
    wrap(createElement(NewProjectDialog, { onClose: () => undefined }));
    fireEvent.change(await screen.findByLabelText('Folder name'), { target: { value: 'parts' } });
    fireEvent.click(await screen.findByRole('radio', { name: 'claude2' }));
    fireEvent.click(screen.getByRole('button', { name: /Create and start/ }));
    await waitFor(() => expect(bodyOf('/api/projects/new')).toBeTruthy());
    expect((bodyOf('/api/projects/new') as { session: unknown }).session).toMatchObject({ account: '2' });
    fireEvent.click(await screen.findByRole('button', { name: 'Start the session' }));
    await waitFor(() => expect(bodyOf('/api/sessions')).toMatchObject({ project: '/srv/www/parts', account: '2' }));
  });

  it('New project: with one account no account is sent', async () => {
    accountList = [{ id: '1', name: 'Main', loggedIn: true }]; await loadAccounts(true);
    wrap(createElement(NewProjectDialog, { onClose: () => undefined }));
    fireEvent.change(await screen.findByLabelText('Folder name'), { target: { value: 'parts' } });
    fireEvent.click(screen.getByRole('button', { name: /Create and start/ }));
    await waitFor(() => expect(bodyOf('/api/projects/new')).toBeTruthy());
    expect((bodyOf('/api/projects/new') as { session: object }).session).not.toHaveProperty('account');
  });
});
