import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Interview me and New project have New session's Coordinator box (part 2), and
// Settings › Start sessions as Coordinator sessions ticks it in all three.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/CoordinatorStarts.render.test.ts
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
const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { COORDINATOR_HINT, COORDINATOR_INTERVIEW_HINT } = await import('./CoordinatorBox');
const { useApp } = await import('../../store/app');

const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));
const bodyOf = (path: string) => calls.find((c) => c.path === path)?.body;

beforeEach(() => {
  calls.length = 0; localStorage.clear(); accountList = [{ id: '1', name: 'Main', loggedIn: true }];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'shop', path: '/srv/www/shop', root: '/srv/www' }] as never, settings: { defaultModel: 'sonnet', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

const coord = (id: string) => screen.getByTestId(id) as HTMLInputElement;
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
const interview = () => wrap(createElement(InterviewDialog, { onClose: () => undefined, initialProject: '/srv/www/shop' }));
const startInterview = async () => {
  fireEvent.change(screen.getByLabelText('Your idea'), { target: { value: 'A parts screen' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start the interview' }));
  await waitFor(() => expect(bodyOf('/api/interviews')).toBeTruthy());
  return bodyOf('/api/interviews')!;
};

describe.skipIf(!reactDevBuild)('Coordinator on Interview me and New project', () => {
  it('Interview me: off by default and sends none; ticked, it picks Opus with the note and the interview line', async () => {
    await loadAccounts(true);
    interview();
    await screen.findByTestId('iv-coordinator');
    expect(coord('iv-coordinator').checked).toBe(false);
    expect(screen.getByTestId('iv-coordinator-hint').textContent).toBe(COORDINATOR_INTERVIEW_HINT);
    expect(radio('Sonnet · Fast and strong').checked).toBe(true);
    expect(await startInterview()).not.toHaveProperty('coordinator');
    cleanup(); calls.length = 0;
    interview();
    fireEvent.click(coord('iv-coordinator'));
    expect(radio('Opus · Most capable').checked).toBe(true);
    expect(radio('Haiku · Quickest').disabled).toBe(false); // never greyed out
    expect(screen.getByTestId('iv-model-note').textContent).toBe('Coordinator sessions run on Opus');
    expect(await startInterview()).toMatchObject({ model: 'opus', coordinator: true });
  });

  it('Interview me: another model turns it off', async () => {
    await loadAccounts(true);
    interview();
    fireEvent.click(await screen.findByTestId('iv-coordinator').then(() => coord('iv-coordinator')));
    fireEvent.click(radio('Haiku · Quickest'));
    expect(coord('iv-coordinator').checked).toBe(false);
    expect(screen.queryByTestId('iv-model-note')).toBeNull();
    const b = await startInterview();
    expect(b).toMatchObject({ model: 'haiku' });
    expect(b).not.toHaveProperty('coordinator');
  });

  it('New project: ticked, the session goes in as a coordinator on Opus, and Start the session retries it the same way', async () => {
    await loadAccounts(true);
    wrap(createElement(NewProjectDialog, { onClose: () => undefined }));
    fireEvent.change(await screen.findByLabelText('Folder name'), { target: { value: 'parts' } });
    expect(coord('np-coordinator').checked).toBe(false);
    expect(screen.getByTestId('np-coordinator-hint').textContent).toBe(COORDINATOR_HINT);
    fireEvent.click(coord('np-coordinator'));
    expect(radio('Opus').checked).toBe(true);
    expect(screen.getByTestId('np-model-note').textContent).toBe('Coordinator sessions run on Opus');
    fireEvent.click(screen.getByRole('button', { name: /Create and start/ }));
    await waitFor(() => expect(bodyOf('/api/projects/new')).toBeTruthy());
    expect((bodyOf('/api/projects/new') as { session: unknown }).session).toMatchObject({ model: 'opus', coordinator: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Start the session' }));
    await waitFor(() => expect(bodyOf('/api/sessions')).toMatchObject({ project: '/srv/www/parts', model: 'opus', coordinator: true }));
  });

  it('New project: another model turns it off, and nothing is sent', async () => {
    await loadAccounts(true);
    wrap(createElement(NewProjectDialog, { onClose: () => undefined }));
    fireEvent.change(await screen.findByLabelText('Folder name'), { target: { value: 'parts' } });
    fireEvent.click(coord('np-coordinator'));
    fireEvent.click(radio('Haiku'));
    expect(coord('np-coordinator').checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Create and start/ }));
    await waitFor(() => expect(bodyOf('/api/projects/new')).toBeTruthy());
    expect((bodyOf('/api/projects/new') as { session: unknown }).session).not.toHaveProperty('coordinator');
  });

  it('the Settings default ticks it, with Opus, in New session, New project and Interview me', async () => {
    useApp.setState({ settings: { defaultModel: 'sonnet', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false, coordinator: true } as never });
    await loadAccounts(true);
    interview();
    await screen.findByTestId('iv-coordinator');
    expect(coord('iv-coordinator').checked).toBe(true);
    expect(radio('Opus · Most capable').checked).toBe(true);
    cleanup();
    wrap(createElement(NewProjectDialog, { onClose: () => undefined }));
    await screen.findByLabelText('Folder name');
    expect(coord('np-coordinator').checked).toBe(true);
    expect(radio('Opus').checked).toBe(true);
    cleanup();
    wrap(createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/srv/www/shop' }));
    await screen.findByTestId('ns-coordinator');
    expect(coord('ns-coordinator').checked).toBe(true);
    expect(radio('Opus · Most capable').checked).toBe(true);
  });

  it('a session carried on from a handoff keeps its own setting over the default', async () => {
    useApp.setState({ settings: { defaultModel: 'sonnet', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false, coordinator: true } as never });
    await loadAccounts(true);
    const old = { id: 'OLD', tmux: 'cw-shop-1', project: 'shop', cwd: '/srv/www/shop', status: 'idle', model: 'claude-sonnet-5-5', permissionMode: 'auto', launch: { remoteControl: false } };
    // Recorded as plain (since 2026-11-22): it stays plain, on its own model.
    const plain = { ...old, launch: { remoteControl: false, coordinator: false } };
    const from = (s: typeof old) => wrap(createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: s.cwd, handoff: `${s.cwd}/.codeworks/handoff-x.md`, fromSession: s as never }));
    from(plain);
    await screen.findByTestId('ns-coordinator');
    expect(coord('ns-coordinator').checked).toBe(false);
    expect(radio('Sonnet · Fast and strong').checked).toBe(true);
    cleanup();
    // No record either way (a session from before): the default, a Coordinator session on Opus.
    from(old);
    await screen.findByTestId('ns-coordinator');
    expect(coord('ns-coordinator').checked).toBe(true);
    expect(radio('Opus · Most capable').checked).toBe(true);
  });
});
