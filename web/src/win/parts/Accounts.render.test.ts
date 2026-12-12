import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Two Claude accounts (Main and claude2): the tag on claude2 sessions, the Conversation window's Account button and its
// move, and New session's Claude account choice.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/Accounts.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let signedIn = true;
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => {
      calls.push({ path: p, ...opts });
      if (p.startsWith('/api/accounts')) return { accounts: [{ id: '1', name: 'Main', loggedIn: true }, { id: '2', name: 'claude2', loggedIn: signedIn }] };
      if (p === '/api/folders/recent') return { recent: [{ path: '/srv/www/test', at: 1, project: 'test', pickable: true }] };
      if (p.endsWith('/move-account')) return { tmux: 'cw-p-2', sessionId: 'S1', cwd: '/p' };
      if (p === '/api/sessions') return { tmux: 'cw-test-1', sessionId: 'S2' };
      return {};
    }),
  };
});
vi.mock('./MicButton', () => ({ default: () => null }));
const opened: unknown[] = [];
vi.mock('./actions', async (orig) => ({ ...(await orig<typeof import('./actions')>()), openSheet: vi.fn(async (p: unknown) => { opened.push(p); }) }));

const { AccountTag, loadAccounts } = await import('./AccountTag');
const { default: Composer } = await import('./Composer');
const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { useApp } = await import('../../store/app');

const session = (extra: Partial<SessionView> = {}) => ({ id: 'S1', tmux: 'cw-p-1', project: 'p', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra }) as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, el));

beforeEach(async () => {
  calls.length = 0; opened.length = 0; signedIn = true; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }] as never, sessions: [], activeTmux: null, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
  await loadAccounts(true);
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('Claude accounts in the windows', () => {
  it('tags claude2 sessions only, in the text colour it sits in', () => {
    wrap(createElement('div', null, createElement(AccountTag, { account: '2', plain: true }), createElement(AccountTag, { account: undefined, plain: true })));
    const tags = screen.getAllByTestId('account-tag');
    expect(tags).toHaveLength(1);
    expect(tags[0].textContent).toBe('· claude2');
    expect(tags[0].style.color).toBe('inherit');
  });

  it("the Account button says where it runs, and moving asks first, then opens the moved session", async () => {
    wrap(createElement(Composer, { session: session() }));
    const btn = await screen.findByTestId('account-button');
    expect(btn.textContent).toContain('Main');
    fireEvent.click(btn);
    fireEvent.click(await screen.findByTestId('move-account-item'));
    fireEvent.click(await screen.findByTestId('move-account'));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/sessions/cw-p-1/move-account')).toBe(true));
    await waitFor(() => expect(opened).toEqual([{ sessionId: 'S1', tmux: 'cw-p-2', cwd: '/p' }]));
  });

  it("the button is never greyed out; the menu item says why it can't move while Claude works, or to a signed-out account", async () => {
    /** Opens the menu and gives the move item, with whether it can be clicked and what it says. */
    const item = async () => {
      const btn = (await screen.findByTestId('account-button')) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
      fireEvent.click(btn);
      const el = await screen.findByTestId('move-account-item');
      return { disabled: el.getAttribute('aria-disabled') === 'true', text: el.textContent ?? '' };
    };
    wrap(createElement(Composer, { session: session({ status: 'working' }) }));
    expect(await item()).toMatchObject({ disabled: true, text: expect.stringContaining('you can move it once Claude is idle') });
    cleanup();
    wrap(createElement(Composer, { session: session({ subagents: [{ id: 'h1' }] as never }) }));
    expect(await item()).toMatchObject({ disabled: true, text: expect.stringContaining('A helper is running') });
    cleanup();
    signedIn = false; await loadAccounts(true);
    wrap(createElement(Composer, { session: session({ account: '2' }) })); // on claude2 → Main is signed in: allowed
    expect(await item()).toMatchObject({ disabled: false, text: expect.stringContaining('Move to Main') });
    cleanup();
    wrap(createElement(Composer, { session: session() })); // on Main → claude2 signed out: not allowed, and it says so
    expect(await item()).toMatchObject({ disabled: true, text: expect.stringContaining("claude2 isn't signed in") });
    fireEvent.click(await screen.findByTestId('move-account-item'));
    expect(screen.queryByTestId('move-account')).toBeNull();
  });

  it('New session starts on the picked account', async () => {
    wrap(createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/srv/www/test' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'claude2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/sessions')?.body).toMatchObject({ project: '/srv/www/test', account: '2' }));
  });

  it('a signed-out account is shown but greyed', async () => {
    signedIn = false; await loadAccounts(true);
    wrap(createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/srv/www/test' }));
    expect(((await screen.findByRole('radio', { name: 'claude2 · not signed in' })) as HTMLInputElement).disabled).toBe(true);
  });
});
