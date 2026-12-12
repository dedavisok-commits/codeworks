import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/App.login.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// What the stand-ins below saw: how often the app was mounted, and the starts and stops of its live parts.
const h = vi.hoisted(() => ({ shellMounts: 0, hubStarts: 0, hubStops: 0, keepStarts: 0, keepStops: 0 }));

// The app itself is a stand-in with a message box: an uncontrolled textarea keeps what was typed only while it stays
// mounted, so a remount would show up as a lost draft.
vi.mock('./win/Shell', async () => {
  const { createElement: el, useEffect } = await import('react');
  return {
    default: function AppStandIn() {
      useEffect(() => { h.shellMounts++; }, []);
      return el('main', null, el('textarea', { 'aria-label': 'Message to Claude', defaultValue: '' }));
    },
  };
});
vi.mock('./shell/MobileShell', () => ({ default: () => null }));
vi.mock('./shell/Overlays', () => ({ default: () => null }));
vi.mock('./shell/Shortcuts', async () => {
  const { createElement: el } = await import('react');
  return { default: () => el('span', { 'data-testid': 'shortcuts' }) };
});
vi.mock('./lib/ws', () => ({ connectHub: () => { h.hubStarts++; return () => { h.hubStops++; }; } }));
vi.mock('./lib/keepAlive', async (orig) => ({
  ...(await orig<typeof import('./lib/keepAlive')>()),
  keepLoginFresh: () => { h.keepStarts++; return () => { h.keepStops++; }; },
}));
vi.mock('./lib/channel', async (orig) => ({ ...(await orig<typeof import('./lib/channel')>()), tellOthers: vi.fn() }));

const { default: App } = await import('./App');
const { api } = await import('./lib/api');
const { publish, tellOthers } = await import('./lib/channel');
const { UNREACHABLE } = await import('./shell/Login');

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A stand-in CodeWorks server. `login` answers POST /api/login; a write's CSRF header is recorded.
const srv = {
  loggedIn: true,
  csrf: 'c1',
  login: (() => json(500, { error: 'not set' })) as () => Response,
  writes: [] as Array<{ path: string; token: string }>,
  slow: null as null | ((r: Response) => void),
};
const okLogin = (csrf: string) => () => { srv.loggedIn = true; srv.csrf = csrf; return json(200, { ok: true, csrf, user: 'owner' }); };
function serve(path: string, init?: RequestInit): Response | Promise<Response> {
  if (path === '/api/login') return srv.login();
  if (path === '/api/slow') return new Promise((resolve) => { srv.slow = resolve; }); // answered by the test
  if (!srv.loggedIn) return json(401, { error: 'Not logged in' });
  if (path === '/api/me') return json(200, { user: 'owner', csrf: srv.csrf });
  if (path === '/api/projects') return json(200, { projects: [] });
  if (init?.method && init.method !== 'GET') srv.writes.push({ path, token: (init.headers as Record<string, string>)['x-csrf-token'] });
  return path === '/api/settings' ? json(404, { error: 'Not found' }) : json(200, { ok: true });
}

const messageBox = () => screen.queryByLabelText('Message to Claude') as HTMLTextAreaElement | null;
const lapsedSignIn = () => screen.queryByTestId('login-lapsed');
const signIn = (within_: HTMLElement) => {
  fireEvent.change(within(within_).getByLabelText('Password'), { target: { value: 'not-the-real-password' } });
  fireEvent.click(within(within_).getByRole('button', { name: 'Sign in', hidden: true }));
};
/** The next API call finds the login gone (a day away, a computer that slept through it). */
const loginRunsOut = async () => {
  srv.loggedIn = false;
  await act(async () => { await api('/api/sessions').catch(() => undefined); });
  return screen.findByTestId('login-lapsed');
};

beforeEach(() => {
  Object.assign(h, { shellMounts: 0, hubStarts: 0, hubStops: 0, keepStarts: 0, keepStops: 0 });
  Object.assign(srv, { loggedIn: true, csrf: 'c1', login: () => json(500, { error: 'not set' }), writes: [], slow: null });
  vi.mocked(tellOthers).mockClear();
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => serve(path, init)));
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (document as unknown as { visibilityState?: string }).visibilityState;
});

describe.skipIf(!reactDevBuild)('signed out while CodeWorks is open (the password after a day away)', () => {
  it('a 401 "Not logged in" puts the sign-in over the app; after the password it carries on as it was', async () => {
    render(createElement(App));
    const box = (await screen.findByLabelText('Message to Claude')) as HTMLTextAreaElement;
    box.value = 'a half-typed message';
    // The live parts start in effects, which can run a moment after the render that showed the app.
    await waitFor(() => expect([h.shellMounts, h.hubStarts, h.keepStarts]).toEqual([1, 1, 1]));
    expect(screen.getByTestId('shortcuts')).toBeTruthy();

    const dialog = await loginRunsOut();
    expect(dialog.textContent).toContain('You were signed out. Sign in to carry on where you left off.');
    // Underneath, the app is still there, untouched; its live updates, keep-alive and keyboard shortcuts are stopped.
    expect(messageBox()).toBe(box);
    expect(box.value).toBe('a half-typed message');
    await waitFor(() => expect([h.hubStops, h.keepStops]).toEqual([1, 1]));
    expect(screen.queryByTestId('shortcuts')).toBeNull();

    srv.login = okLogin('c2');
    signIn(dialog);
    await waitFor(() => expect(lapsedSignIn()).toBeNull());
    // The same app, never remounted: the draft is where it was, and everything live started again.
    expect(messageBox()).toBe(box);
    expect(box.value).toBe('a half-typed message');
    expect(h.shellMounts).toBe(1);
    await waitFor(() => expect([h.hubStarts, h.keepStarts]).toEqual([2, 2]));
    expect(screen.getByTestId('shortcuts')).toBeTruthy();
    // Other windows of this browser are told, and writes carry the new login's token.
    expect(tellOthers).toHaveBeenCalledWith({ t: 'signed-in' });
    await act(async () => { await api('/api/sessions/cw-x/input', { body: { text: 'hi' } }); });
    expect(srv.writes.at(-1)).toEqual({ path: '/api/sessions/cw-x/input', token: 'c2' });
  });

  it('a call still on its way from before the password, answered 401 after it, does not bring the sign-in back', async () => {
    render(createElement(App));
    await screen.findByLabelText('Message to Claude');
    const dialog = await loginRunsOut();
    let late!: Promise<unknown>;
    act(() => { late = api('/api/slow').catch(() => undefined); }); // a poll, sent while signed out
    srv.login = okLogin('c2');
    signIn(dialog);
    await waitFor(() => expect(lapsedSignIn()).toBeNull());
    await act(async () => { srv.slow!(json(401, { error: 'Not logged in' })); await late; });
    expect(lapsedSignIn()).toBeNull();
    expect(messageBox()).toBeTruthy();
  });

  it('opened without a login: the sign-in page alone, then the app', async () => {
    srv.loggedIn = false;
    render(createElement(App));
    await screen.findByLabelText('Password');
    expect(messageBox()).toBeNull();
    expect(lapsedSignIn()).toBeNull();
    expect(h.hubStarts).toBe(0);
    srv.login = okLogin('c2');
    signIn(document.body);
    expect(await screen.findByLabelText('Message to Claude')).toBeTruthy();
    await waitFor(() => expect([h.shellMounts, h.hubStarts, h.keepStarts]).toEqual([1, 1, 1]));
  });

  it('the sign-in shows the server\'s own words, and a plain message when CodeWorks can\'t be reached', async () => {
    srv.loggedIn = false;
    render(createElement(App));
    await screen.findByLabelText('Password');
    for (const [status, error] of [
      [403, "This device can't sign in to CodeWorks."],
      [401, 'Wrong password'],
      [429, 'Too many failed attempts. Try again in 15 minutes.'],
    ] as const) {
      srv.login = () => json(status, { error });
      signIn(document.body);
      expect(await screen.findByText(error)).toBeTruthy();
    }
    srv.login = () => { throw new TypeError('Failed to fetch'); };
    signIn(document.body);
    expect(await screen.findByText(UNREACHABLE)).toBeTruthy();
    // None of these is taken for a lost login, and the app never opened.
    expect(messageBox()).toBeNull();
    expect(h.hubStarts).toBe(0);
  });

  it('the same refusals show over the app when the login ran out', async () => {
    render(createElement(App));
    await screen.findByLabelText('Message to Claude');
    const dialog = await loginRunsOut();
    srv.login = () => json(403, { error: "This device can't sign in to CodeWorks." });
    signIn(dialog);
    expect(await within(dialog).findByText("This device can't sign in to CodeWorks.")).toBeTruthy();
    expect(lapsedSignIn()).toBe(dialog);
  });

  it('another window of this browser signed in: this one carries on without asking again', async () => {
    render(createElement(App));
    const box = (await screen.findByLabelText('Message to Claude')) as HTMLTextAreaElement;
    box.value = 'kept';
    await loginRunsOut();
    srv.loggedIn = true; // the other window's password; the cookie is shared
    act(() => publish({ t: 'signed-in' }));
    await waitFor(() => expect(lapsedSignIn()).toBeNull());
    expect(messageBox()).toBe(box);
    expect(box.value).toBe('kept');
    await waitFor(() => expect(h.hubStarts).toBe(2));
  });

  it('coming back into view finds a login made meanwhile in another window; without one the sign-in stays', async () => {
    render(createElement(App));
    await screen.findByLabelText('Message to Claude');
    await loginRunsOut();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await new Promise((r) => setTimeout(r, 0)); });
    expect(lapsedSignIn()).toBeTruthy();
    srv.loggedIn = true;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(lapsedSignIn()).toBeNull());
  });
});
