import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import Welcome from './Welcome';
import { owner, setOwner } from '../lib/owner';

// The Welcome page of a clean server (server/src/routes/setup.ts): four steps against a stand-in server.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/shell/Welcome.render.test.ts

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setOwner('the owner'); });

function server({ meGone = false, claudeSignedIn = false }: { meGone?: boolean; claudeSignedIn?: boolean } = {}) {
  let gone = meGone;
  const calls: Array<{ path: string; body: unknown; csrf?: string }> = [];
  let signedIn = claudeSignedIn;
  let running = false;
  let consentAgreed = false;
  const fetchFn = vi.fn(async (path: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body, csrf: (init?.headers as Record<string, string> | undefined)?.['x-csrf-token'] });
    if (path === '/api/setup/welcome') return body.password === 'temporary-pass-1' ? json(200, { ok: true, csrf: 'c-1' }) : json(401, { error: 'Wrong user name or temporary password. 4 tries left.' });
    if (path === '/api/setup/password') return json(200, { ok: true });
    if (path === '/api/claude-login/status') return json(200, { running, signedIn, ...(running ? { url: 'https://claude.com/cai/oauth/authorize?x=1' } : {}), ...(signedIn ? { email: 'ann@example.com', plan: 'pro' } : {}) });
    if (path === '/api/claude-login/start') { running = true; return json(200, { url: 'https://claude.com/cai/oauth/authorize?x=1' }); }
    if (path === '/api/claude-login/code') { running = false; signedIn = true; return json(200, { ok: true }); }
    if (path === '/api/setup/claude-done') return json(200, { ok: true });
    if (path === '/api/consent') return json(200, { version: 'v1', title: 'Before you start', text: 'Your teacher can see your work.\nAI: ask first.', contact: 'Ms Rivera', sha256: 'a'.repeat(64), facts: ['A fact from CodeWorks.'], agreed: consentAgreed });
    if (path === '/api/consent/agree') { consentAgreed = true; return json(200, { ok: true }); }
    if (path === '/api/setup/name') return json(200, { ok: true, owner: 'Ann' });
    if (path === '/api/me') return gone ? json(401, { error: 'Not logged in' }) : json(200, { user: 'owner', csrf: 'c-2' });
    if (path === '/api/login') { if (body.password !== 'a-long-password-1') return json(401, { error: 'Wrong password' }); gone = false; return json(200, { ok: true, csrf: 'c-3', user: 'owner' }); }
    return json(404, { error: 'Not found' });
  });
  vi.stubGlobal('fetch', fetchFn);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  return { calls };
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('Welcome page', () => {
  it('walks through the four steps and lands on Home', async () => {
    const s = server();
    const done = vi.fn();
    render(createElement(Welcome, { setup: { stage: 'welcome' }, onDone: done }));
    // Step 1: a wrong password says so, the right one moves on.
    type(/^User name/, 'ann'); type(/^Temporary password/, 'nope');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/4 tries left/)).toBeTruthy();
    type(/^Temporary password/, 'temporary-pass-1');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    // Step 2: 12+ characters, typed twice.
    expect(await screen.findByText('Step 2: pick your own password')).toBeTruthy();
    type(/^Your new password/, 'short'); type(/^Type it again/, 'short');
    expect(screen.getByText('At least 12 characters.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save my password' }) as HTMLButtonElement).disabled).toBe(true);
    type(/^Your new password/, 'a-long-password-1'); type(/^Type it again/, 'a-long-password-1');
    fireEvent.click(screen.getByRole('button', { name: 'Save my password' }));
    await screen.findByText('Step 3: sign in to Claude');
    expect(s.calls.find((c) => c.path === '/api/setup/password')).toMatchObject({ body: { next: 'a-long-password-1' }, csrf: 'c-1' });
    // Step 3: Sign in to Claude, the link, the code, then who.
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Claude' }));
    const link = await screen.findByRole('link', { name: /Open the Claude sign-in page/ });
    expect(link.getAttribute('href')).toBe('https://claude.com/cai/oauth/authorize?x=1');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    type(/^Code from the sign-in page/, 'abc#def');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Signed in as ann@example.com (Pro plan)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    // Step 4: the first name, then Home.
    await screen.findByText('Step 4: your first name');
    type(/^First name/, 'Ann');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(owner()).toBe('Ann');
    expect(s.calls.find((c) => c.path === '/api/setup/claude-done')?.body).toEqual({ skipped: false });
    // Signed in: step 3 shows a tick, not "skipped".
    const step3 = screen.getByRole('list', { name: 'Setup steps' }).querySelectorAll('li')[2];
    expect(step3.textContent).toBe('3. Sign in to Claude ✓');
  });

  it('Do this later skips the Claude step', async () => {
    const s = server();
    render(createElement(Welcome, { setup: { stage: 'claude' }, onDone: () => {} }));
    fireEvent.click(await screen.findByRole('button', { name: /Do this later/ }));
    await screen.findByText('Step 4: your first name');
    expect(s.calls.find((c) => c.path === '/api/setup/claude-done')?.body).toEqual({ skipped: true });
    expect(s.calls.find((c) => c.path === '/api/me')).toBeTruthy(); // the page was reloaded at this step: its login's token first
    // Skipped: step 3 in the list is a dash with where to sign in later, never a tick.
    const step3 = screen.getByRole('list', { name: 'Setup steps' }).querySelectorAll('li')[2];
    expect(step3.textContent).toBe('3. Sign in to Claude – skipped (sign in later in Settings)');
    expect(step3.textContent).not.toContain('✓');
    expect(step3.getAttribute('title')).toMatch(/Settings › Sign in to Claude/);
  });

  it('reloaded past step 3: a tick when Claude is signed in, skipped when it is not', async () => {
    server({ claudeSignedIn: true });
    render(createElement(Welcome, { setup: { stage: 'name' }, onDone: () => {} }));
    await waitFor(() => expect(screen.getByRole('list', { name: 'Setup steps' }).querySelectorAll('li')[2].textContent).toBe('3. Sign in to Claude ✓'));
    cleanup();
    server({ claudeSignedIn: false });
    render(createElement(Welcome, { setup: { stage: 'name' }, onDone: () => {} }));
    await waitFor(() => expect(screen.getByRole('list', { name: 'Setup steps' }).querySelectorAll('li')[2].textContent).toMatch(/skipped/));
  });

  it('a lost login after the password step: the own password signs in again and setup carries on', async () => {
    const s = server({ meGone: true });
    render(createElement(Welcome, { setup: { stage: 'claude' }, onDone: () => {} }));
    expect(await screen.findByText('Sign in to carry on')).toBeTruthy();
    type(/^Your password/, 'nope');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Wrong password')).toBeTruthy();
    type(/^Your password/, 'a-long-password-1');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Step 3: sign in to Claude');
    fireEvent.click(await screen.findByRole('button', { name: /Do this later/ }));
    await screen.findByText('Step 4: your first name');
    expect(s.calls.find((c) => c.path === '/api/setup/claude-done')?.csrf).toBe('c-3');
  });

  it('a lost login at the password step says plainly that a new temporary password is needed', async () => {
    server({ meGone: true });
    render(createElement(Welcome, { setup: { stage: 'password' }, onDone: () => {} }));
    expect((await screen.findByTestId('welcome-lost')).textContent).toMatch(/before you picked your password.*new temporary password is needed.*Ask for a new temporary password/);
    expect(screen.queryByLabelText(/^Your new password/)).toBeNull();
    expect(screen.queryByLabelText(/^Your password/)).toBeNull();
  });

  it('expired, locked and not started say plainly to ask for a new temporary password', () => {
    server();
    render(createElement(Welcome, { setup: { stage: 'welcome', expired: true }, onDone: () => {} }));
    expect(screen.getByText(/expired.*Ask for a new temporary password/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Temporary password/)).toBeNull();
    cleanup();
    render(createElement(Welcome, { setup: { stage: 'welcome', locked: true }, onDone: () => {} }));
    expect(screen.getByText(/locked.*Ask for a new temporary password/)).toBeTruthy();
    cleanup();
    render(createElement(Welcome, { setup: { stage: 'missing' }, onDone: () => {} }));
    expect(screen.getByText(/hasn't been started.*Ask for a new temporary password/)).toBeTruthy();
  });

  it('a standalone install: before its password is set, says to run the command on the server; never a temporary login', () => {
    server();
    render(createElement(Welcome, { setup: { stage: 'missing', firstAccount: 'server' }, onDone: () => {} }));
    const note = screen.getByTestId('welcome-on-server').textContent ?? '';
    expect(note).toContain('sudo codeworks-setup password');
    expect(note).not.toMatch(/temporary/i);
    expect(screen.queryByLabelText(/^Temporary password/)).toBeNull();
    expect(screen.queryByText(/Temporary login/)).toBeNull();
  });

  it('a standalone install: signs in with the password set on the server and starts at Sign in to Claude', async () => {
    server({ meGone: true });
    render(createElement(Welcome, { setup: { stage: 'claude', firstAccount: 'server' }, onDone: () => {} }));
    expect(await screen.findByText('Sign in to carry on')).toBeTruthy();
    expect(screen.getByText(/Your password \(set on the server\) ✓/)).toBeTruthy();
    expect(screen.queryByText(/Temporary login/)).toBeNull();
    type(/^Your password/, 'a-long-password-1');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Step 2: sign in to Claude');
    fireEvent.click(await screen.findByRole('button', { name: /Do this later/ }));
    await screen.findByText('Step 3: your first name');
  });

  it('with a notice from the school: one more step after the password, the notice as given, agree only once it is read', async () => {
    const s = server();
    render(createElement(Welcome, { setup: { stage: 'consent', consent: true }, onDone: () => {} }));
    expect(await screen.findByText('Step 3: Before you start')).toBeTruthy();
    expect(screen.getByText(/3\. The notice/)).toBeTruthy();
    expect(screen.getByText(/4\. Sign in to Claude/)).toBeTruthy();
    expect(screen.getByTestId('welcome-consent-text').textContent).toBe('Your teacher can see your work.\nAI: ask first.');
    expect(screen.getByText('A fact from CodeWorks.')).toBeTruthy();
    const agree = screen.getByRole('button', { name: 'I agree' }) as HTMLButtonElement;
    expect(agree.disabled).toBe(true);
    // not agreeing keeps the page here, and says who to ask
    fireEvent.click(screen.getByRole('button', { name: 'I do not agree' }));
    expect(screen.getByTestId('welcome-consent-declined').textContent).toMatch(/setup stops here.*ask Ms Rivera/);
    expect(s.calls.find((c) => c.path === '/api/consent/agree')).toBeUndefined();
    fireEvent.click(screen.getByLabelText('I have read this notice'));
    fireEvent.click(screen.getByRole('button', { name: 'I agree' }));
    expect((await screen.findByTestId('welcome-consent-agreed')).textContent).toMatch(/You agreed to this notice/);
    expect(s.calls.find((c) => c.path === '/api/consent/agree')?.body).toEqual({ version: 'v1', sha256: 'a'.repeat(64) });
    expect(screen.getByTestId('welcome-consent-record').getAttribute('href')).toBe('/api/consent/record');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Step 4: sign in to Claude')).toBeTruthy();
    // no password field anywhere in the step: it signs nobody in and sets no password
    expect(screen.queryByLabelText(/password/i)).toBeNull();
  });

  it('without a notice the steps are as before', () => {
    server();
    render(createElement(Welcome, { setup: { stage: 'welcome' }, onDone: () => {} }));
    expect(screen.queryByText(/The notice/)).toBeNull();
    expect(screen.getByText(/3\. Sign in to Claude/)).toBeTruthy();
  });
});
