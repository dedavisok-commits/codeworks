import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { isWebAddress, signInLine } from './ConsoleHelper';

// Settings › Console helper (C): the Google login (the password is saved once and never
// shown again) and the Sites list. Against a stand-in server that, like the real one, never sends the password back.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Settings/ConsoleHelper.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const { default: ConsoleHelper } = await import('./ConsoleHelper');

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const DEFAULT_SITES = [
  { name: 'Google Cloud Console', url: 'https://console.cloud.google.com/' }, { name: 'Google Play Console', url: 'https://play.google.com/console/' },
  { name: 'Anthropic Console', url: 'https://platform.claude.com/' }, { name: 'OpenClaw Control', url: 'https://serverhost.tail0000.ts.net:18789/' },
];
const srv = {
  google: { email: '', hasPassword: false, signedIn: false },
  password: '',
  sites: [...DEFAULT_SITES],
  fail: '' as string,
  missing: false,
  calls: [] as Array<{ method: string; path: string; body?: Record<string, unknown> }>,
};
function serve(path: string, init?: RequestInit): Response {
  const method = init?.method ?? 'GET';
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined;
  srv.calls.push({ method, path, body });
  if (srv.missing) return json(404, { error: 'Not found' });
  if (path === '/api/console/settings') return json(200, { google: srv.google, sites: srv.sites });
  if (srv.fail && method === 'PUT') return json(400, { error: srv.fail });
  if (path === '/api/console/google' && method === 'PUT') {
    if (body?.clear) { srv.google = { email: '', hasPassword: false, signedIn: false }; srv.password = ''; return json(200, { ok: true }); }
    srv.google = { email: String(body?.email ?? ''), hasPassword: !!(body?.password || srv.password), signedIn: false };
    if (body?.password) srv.password = String(body.password);
    return json(200, { ok: true });
  }
  if (path === '/api/console/sites' && method === 'PUT') { srv.sites = (body?.sites as typeof srv.sites) ?? []; return json(200, { ok: true }); }
  return json(200, {});
}
const writes = () => srv.calls.filter((c) => c.method !== 'GET');
const show = () => render(createElement(ConsoleHelper));
const email = () => screen.getByLabelText('Google email') as HTMLInputElement;
const pass = () => screen.getByLabelText('Google password') as HTMLInputElement;

beforeEach(() => {
  Object.assign(srv, { google: { email: '', hasPassword: false, signedIn: false }, password: '', sites: [...DEFAULT_SITES], fail: '', missing: false, calls: [] });
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => serve(path, init)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the small helpers', () => {
  it('web addresses are http or https only; the status line is signed in or not', () => {
    expect(isWebAddress('https://console.cloud.google.com/')).toBe(true);
    expect(isWebAddress(' http://localhost:3000 ')).toBe(true);
    for (const bad of ['', 'console.example.com', 'ftp://x.test/', 'javascript:alert(1)', 'file:///etc/passwd']) expect(isWebAddress(bad)).toBe(false);
    expect(signInLine({ email: 'a@b.c', hasPassword: true, signedIn: true })).toBe('Signed in ✓');
    expect(signInLine({ email: 'a@b.c', hasPassword: true, signedIn: false })).toBe('Not signed in');
  });
});

describe.skipIf(!reactDevBuild)('Settings › Console helper', () => {
  it('starts with the four sites and no login: Not signed in, and Save waits for an email and a password', async () => {
    show();
    await waitFor(() => expect(screen.getAllByText(/Console|OpenClaw/).length).toBeGreaterThan(0));
    expect(Array.from(document.querySelectorAll('[data-part="console-site"]')).map((r) => r.firstElementChild?.textContent)).toEqual(DEFAULT_SITES.map((s) => s.name));
    expect(document.querySelector('[data-part="console-signin"]')!.textContent).toBe('Not signed in');
    expect((document.querySelector('[data-part="console-save"]') as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('[data-part="console-remove-login"]')).toBeNull();
    expect(document.body.textContent).toContain('Google may ask you to tap Yes on your phone the first time');
    expect(pass().type).toBe('password');
    expect(writes()).toEqual([]);
  });

  it('Save sends the email and the password once; afterwards the box is empty, shows dots, and the password is nowhere on the page', async () => {
    show();
    await waitFor(() => expect(document.querySelectorAll('[data-part="console-site"]').length).toBe(4));
    fireEvent.change(email(), { target: { value: 'owner@example.com' } });
    fireEvent.change(pass(), { target: { value: 'hunter2-hunter2' } });
    fireEvent.click(document.querySelector('[data-part="console-save"]')!);
    await waitFor(() => expect(writes()).toEqual([{ method: 'PUT', path: '/api/console/google', body: { email: 'owner@example.com', password: 'hun' + 'ter2-hunter2' } }]));
    await waitFor(() => expect(document.querySelector('[data-part="console-remove-login"]')).not.toBeNull());
    expect(pass().value).toBe('');
    expect(pass().placeholder).toBe('••••••••••••');
    expect(email().value).toBe('owner@example.com');
    expect(document.body.innerHTML).not.toContain('hunter2');
    expect(JSON.stringify(Array.from(document.querySelectorAll('input')).map((i) => [i.value, i.placeholder]))).not.toContain('hunter2');
  });

  it('with a password saved, changing only the email sends no password (the saved one is kept)', async () => {
    srv.google = { email: 'owner@example.com', hasPassword: true, signedIn: true }; srv.password = 'old-' + 'password';
    show();
    await waitFor(() => expect(email().value).toBe('owner@example.com'));
    expect(document.querySelector('[data-part="console-signin"]')!.textContent).toBe('Signed in ✓');
    expect((document.querySelector('[data-part="console-save"]') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(email(), { target: { value: 'other@example.com' } });
    fireEvent.click(document.querySelector('[data-part="console-save"]')!);
    await waitFor(() => expect(writes()).toEqual([{ method: 'PUT', path: '/api/console/google', body: { email: 'other@example.com' } }]));
  });

  it('Remove login clears it and the card goes back to Not signed in', async () => {
    srv.google = { email: 'owner@example.com', hasPassword: true, signedIn: true }; srv.password = 'old-' + 'password';
    show();
    await waitFor(() => expect(email().value).toBe('owner@example.com'));
    fireEvent.click(document.querySelector('[data-part="console-remove-login"]')!);
    await waitFor(() => expect(writes()).toEqual([{ method: 'PUT', path: '/api/console/google', body: { clear: true } }]));
    await waitFor(() => expect(document.querySelector('[data-part="console-signin"]')!.textContent).toBe('Not signed in'));
    expect(email().value).toBe('');
    expect(document.querySelector('[data-part="console-remove-login"]')).toBeNull();
  });

  it('+ Add puts a site on the list (name and address), ✕ takes one off, and the whole list is what is sent', async () => {
    show();
    await waitFor(() => expect(document.querySelectorAll('[data-part="console-site"]').length).toBe(4));
    fireEvent.change(screen.getByLabelText('Site name'), { target: { value: 'Stripe' } });
    fireEvent.change(screen.getByLabelText('Site address'), { target: { value: 'https://dashboard.stripe.com/' } });
    fireEvent.click(document.querySelector('[data-part="console-add-site"]')!);
    await waitFor(() => expect(writes()).toEqual([{ method: 'PUT', path: '/api/console/sites', body: { sites: [...DEFAULT_SITES, { name: 'Stripe', url: 'https://dashboard.stripe.com/' }] } }]));
    await waitFor(() => expect(document.querySelectorAll('[data-part="console-site"]').length).toBe(5));
    expect((screen.getByLabelText('Site name') as HTMLInputElement).value).toBe('');
    srv.calls.length = 0;
    fireEvent.click(screen.getByLabelText('Remove Anthropic Console'));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect((writes()[0].body!.sites as Array<{ name: string }>).map((s) => s.name)).toEqual(['Google Cloud Console', 'Google Play Console', 'OpenClaw Control', 'Stripe']);
    await waitFor(() => expect(document.querySelectorAll('[data-part="console-site"]').length).toBe(4));
  });

  it('an address that is not a web address is refused on the spot, and the server\'s refusal shows in its own words', async () => {
    show();
    await waitFor(() => expect(document.querySelectorAll('[data-part="console-site"]').length).toBe(4));
    fireEvent.change(screen.getByLabelText('Site name'), { target: { value: 'Bad' } });
    fireEvent.change(screen.getByLabelText('Site address'), { target: { value: 'ftp://nope.test/' } });
    fireEvent.click(document.querySelector('[data-part="console-add-site"]')!);
    expect((await screen.findByRole('alert')).textContent).toContain('starts with http:// or https://');
    expect(writes()).toEqual([]);
    fireEvent.change(screen.getByLabelText('Site address'), { target: { value: 'https://ok.example.com/' } });
    srv.fail = 'That address is off limits';
    fireEvent.click(document.querySelector('[data-part="console-add-site"]')!);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('That address is off limits'));
    expect((screen.getByLabelText('Site name') as HTMLInputElement).value).toBe('Bad');
  });

  it('a server without the console helper shows a note instead of the form', async () => {
    srv.missing = true;
    show();
    expect(await screen.findByText('This CodeWorks has no console helper yet.')).toBeTruthy();
    expect(document.querySelector('[data-part="console-save"]')).toBeNull();
  });
});
