import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// Settings › Claude accounts: names, signed-in state, Sign in, and the default start account.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Settings/ClaudeAccounts.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

/** The server's answer to GET /api/accounts, kept here so a rename or a new default shows in the next answer. */
const srv = {
  names: { '1': 'Main', '2': 'claude2' } as Record<string, string>,
  loggedIn: { '1': true, '2': false } as Record<string, boolean>,
  default: '1' as string,
  preferred: '1' as string,
  calls: [] as Array<{ method: string; path: string; body?: unknown }>,
  refuse: null as null | string,
  /** Only the first account exists (no ~/.claude2). */
  single: false,
};
const payload = () => ({
  accounts: srv.single ? [{ id: '1', name: srv.names['1'], loggedIn: srv.loggedIn['1'], plan: 'pro' }] : [
    { id: '1', name: srv.names['1'], loggedIn: srv.loggedIn['1'], plan: 'pro' },
    { id: '2', name: srv.names['2'], loggedIn: srv.loggedIn['2'] },
  ],
  default: srv.default, preferred: srv.preferred,
});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (path: string, opts: { method?: string; body?: unknown } = {}) => {
      srv.calls.push({ method: opts.method ?? 'GET', path, body: opts.body });
      if (path.startsWith('/api/accounts') && !opts.method) return payload();
      if (srv.refuse && opts.method) throw new Error(srv.refuse);
      const name = /^\/api\/accounts\/([12])\/name$/.exec(path);
      if (name) { srv.names[name[1]] = String((opts.body as { name: string }).name).trim() || (name[1] === '1' ? 'Main' : 'claude2'); return payload(); }
      if (path === '/api/accounts/default') { srv.default = (opts.body as { default: string }).default; return payload(); }
      if (/^\/api\/accounts\/[12]\/signin$/.test(path)) return { tmux: 'cw-srv-1', sessionId: 'S9', cwd: '/data' };
      return {};
    }),
  };
});
const opened: unknown[] = [];
vi.mock('../../win/parts/actions', () => ({ openSheet: vi.fn(async (p: unknown) => { opened.push(p); }) }));

const { default: ClaudeAccounts } = await import('./ClaudeAccounts');
const { AccountTag, loadAccounts, useAccountChoice, useAccounts } = await import('../../win/parts/AccountTag');
const { useWorkbook } = await import('../../win/workbook');
const { hasView } = await import('../../win/docking');

const wrap = (...els: Array<ReturnType<typeof createElement>>) => render(createElement(FluentProvider, { theme: webLightTheme }, ...els));
const card = () => document.querySelector('[data-card="accounts"]') as HTMLElement;
const posts = (m: string) => srv.calls.filter((c) => c.method === m);

beforeEach(async () => {
  Object.assign(srv, { names: { '1': 'Main', '2': 'claude2' }, loggedIn: { '1': true, '2': false }, default: '1', preferred: '1', calls: [], refuse: null, single: false });
  opened.length = 0;
  useWorkbook.setState({ sheets: [], active: null } as never);
  await loadAccounts(true);
  srv.calls.length = 0;
});
afterEach(() => cleanup());

describe.skipIf(!reactDevBuild)('Settings › Claude accounts', () => {
  it('shows each account with its name, whether it is signed in, and its plan', async () => {
    wrap(createElement(ClaudeAccounts));
    const one = await waitFor(() => within(card()).getByLabelText('Name of account 1') as HTMLInputElement);
    expect(one.value).toBe('Main');
    expect((within(card()).getByLabelText('Name of account 2') as HTMLInputElement).value).toBe('claude2');
    expect(screen.getByTestId('acct-state-1').textContent).toBe('Signed in (Pro plan)');
    expect(screen.getByTestId('acct-state-2').textContent).toBe('Not signed in');
  });

  it('renames an account; the new name reaches other windows at once, and Save waits for a real change', async () => {
    wrap(createElement(ClaudeAccounts), createElement(AccountTag, { account: '2', plain: true }));
    expect(screen.getByTestId('account-tag').textContent).toBe('· claude2');
    const save = await waitFor(() => within(card()).getByLabelText('Save name of account 2') as HTMLButtonElement);
    expect(save.disabled).toBe(true);
    fireEvent.change(within(card()).getByLabelText('Name of account 2'), { target: { value: '  Work  ' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(posts('PUT')[0]).toMatchObject({ path: '/api/accounts/2/name', body: { name: '  Work  ' } }));
    await waitFor(() => expect(screen.getByTestId('account-tag').textContent).toBe('· Work'));
    expect((within(card()).getByLabelText('Name of account 2') as HTMLInputElement).value).toBe('Work');
    expect((within(card()).getByLabelText('Save name of account 2') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByLabelText('Sign in to Work')).toBeTruthy();
  });

  it('a blank name asks for the default name back', async () => {
    srv.names['2'] = 'Work'; await loadAccounts(true);
    wrap(createElement(ClaudeAccounts));
    const input = await waitFor(() => within(card()).getByLabelText('Name of account 2') as HTMLInputElement);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(within(card()).getByLabelText('Save name of account 2'));
    await waitFor(() => expect(within(card()).getByLabelText<HTMLInputElement>('Name of account 2').value).toBe('claude2'));
    expect(posts('PUT')[0].body).toEqual({ name: '' });
  });

  it("shows the server's refusal in plain words and keeps what was typed", async () => {
    wrap(createElement(ClaudeAccounts));
    const input = await waitFor(() => within(card()).getByLabelText('Name of account 1') as HTMLInputElement);
    srv.refuse = 'The other account is already called claude2: pick a different name.';
    fireEvent.change(input, { target: { value: 'claude2' } });
    fireEvent.click(within(card()).getByLabelText('Save name of account 1'));
    expect((await screen.findByRole('alert')).textContent).toContain('already called claude2');
    expect(input.value).toBe('claude2');
  });

  it("Sign in starts the account's sign-in session, opens its tab and adds a Terminal window when it has none", async () => {
    useWorkbook.setState({ sheets: [{ sessionId: 'S9', tmux: 'cw-srv-1', cwd: '/data', layout: { cols: [] }, openedAt: 1 }], active: 'S9' } as never);
    wrap(createElement(ClaudeAccounts));
    fireEvent.click(await screen.findByLabelText('Sign in to claude2'));
    await waitFor(() => expect(posts('POST')[0]).toMatchObject({ path: '/api/accounts/2/signin' }));
    await waitFor(() => expect(opened).toEqual([{ sessionId: 'S9', tmux: 'cw-srv-1', cwd: '/data' }]));
    await waitFor(() => expect(hasView(useWorkbook.getState().sheets[0].layout, 'terminal')).toBe(true));
  });

  it('after Sign in the card looks again every 10 seconds (the server checks that often too), not every 5', async () => {
    const every: number[] = [];
    const real = globalThis.setInterval;
    const spy = vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => { if (typeof ms === 'number') every.push(ms); return real(fn, ms, ...rest); }) as typeof setInterval);
    try {
      wrap(createElement(ClaudeAccounts));
      fireEvent.click(await screen.findByLabelText('Sign in to claude2'));
      await waitFor(() => expect(posts('POST')[0]).toMatchObject({ path: '/api/accounts/2/signin' }));
      await waitFor(() => expect(every).toContain(10_000));
      expect(every).not.toContain(5000);
    } finally { spy.mockRestore(); }
  });

  it('Check again asks the server afresh', async () => {
    wrap(createElement(ClaudeAccounts));
    await screen.findByLabelText('Name of account 1');
    srv.calls.length = 0; srv.loggedIn['2'] = true;
    fireEvent.click(screen.getByText('Check again'));
    await waitFor(() => expect(srv.calls.some((c) => c.path === '/api/accounts?refresh=1')).toBe(true));
    await waitFor(() => expect(screen.getByTestId('acct-state-2').textContent).toBe('Signed in'));
  });

  it('picks the account new sessions start on: the two accounts by their names, or whichever has more room', async () => {
    srv.names['2'] = 'Work'; await loadAccounts(true);
    wrap(createElement(ClaudeAccounts));
    const group = await screen.findByRole('radiogroup', { name: 'New sessions start on' });
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(within(group).getByText('Main')).toBeTruthy();
    expect(within(group).getByText('Work')).toBeTruthy();
    expect(within(group).getByText('Whichever has more room left')).toBeTruthy();
    expect(radios.map((r) => r.checked)).toEqual([true, false, false]);
    srv.preferred = '2';
    fireEvent.click(radios[2]);
    await waitFor(() => expect(posts('PUT')[0]).toMatchObject({ path: '/api/accounts/default', body: { default: 'room' } }));
    await waitFor(() => expect((within(group).getAllByRole('radio') as HTMLInputElement[]).map((r) => r.checked)).toEqual([false, false, true]));
    expect(screen.getByTestId('acct-preferred').textContent).toContain('Right now that means Work.');
  });

  it('with one account there is no start-account choice, but it can still be named and signed in', async () => {
    srv.single = true; await loadAccounts(true);
    wrap(createElement(ClaudeAccounts));
    await screen.findByLabelText('Name of account 1');
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByLabelText('Name of account 2')).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('the start pages begin on the default account', () => {
  const Probe = () => {
    const [account] = useAccountChoice(useAccounts());
    return createElement('span', { 'data-testid': 'choice' }, account);
  };
  it('begins on the account the server says is preferred, but never a signed-out one', async () => {
    srv.loggedIn['2'] = true; srv.preferred = '2'; await loadAccounts(true);
    wrap(createElement(Probe));
    expect(screen.getByTestId('choice').textContent).toBe('2');
    cleanup();
    srv.loggedIn['2'] = false; await loadAccounts(true);
    wrap(createElement(Probe));
    expect(screen.getByTestId('choice').textContent).toBe('1');
  });
});
