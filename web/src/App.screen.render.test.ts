import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/App.screen.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// What the stand-ins below saw: how often each shell was mounted, and the starts of the app's live parts.
const h = vi.hoisted(() => ({ screenMounts: 0, hubStarts: 0, hubStops: 0, keepStarts: 0 }));

// This page is `/?screen=2`.
vi.mock('./win/screens/protocol', async (orig) => ({ ...(await orig<typeof import('./win/screens/protocol')>()), SCREEN: 2 }));
// The screen's page is a stand-in with a message box: a remount would lose what was typed.
vi.mock('./win/screens/ScreenShell', async () => {
  const { createElement: el, useEffect } = await import('react');
  return {
    default: function ScreenStandIn() {
      useEffect(() => { h.screenMounts++; }, []);
      return el('main', { 'data-testid': 'screen-shell' }, el('textarea', { 'aria-label': 'Message to Claude', defaultValue: '' }));
    },
  };
});
vi.mock('./win/Shell', async () => {
  const { createElement: el } = await import('react');
  return { default: () => el('span', { 'data-testid': 'win-shell' }) };
});
vi.mock('./shell/MobileShell', async () => {
  const { createElement: el } = await import('react');
  return { default: () => el('span', { 'data-testid': 'mobile-shell' }) };
});
vi.mock('./shell/Overlays', async () => {
  const { createElement: el } = await import('react');
  return { default: () => el('span', { 'data-testid': 'overlays' }) };
});
vi.mock('./shell/Shortcuts', async () => {
  const { createElement: el } = await import('react');
  return { default: () => el('span', { 'data-testid': 'shortcuts' }) };
});
vi.mock('./lib/ws', () => ({ connectHub: () => { h.hubStarts++; return () => { h.hubStops++; }; } }));
vi.mock('./lib/keepAlive', async (orig) => ({
  ...(await orig<typeof import('./lib/keepAlive')>()),
  keepLoginFresh: () => { h.keepStarts++; return () => undefined; },
}));
vi.mock('./lib/channel', async (orig) => ({ ...(await orig<typeof import('./lib/channel')>()), tellOthers: vi.fn() }));

const { default: App } = await import('./App');
const { api } = await import('./lib/api');
const { publish, tellOthers } = await import('./lib/channel');

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A stand-in CodeWorks server.
const srv = { loggedIn: true, asked: [] as string[] };
function serve(path: string): Response {
  srv.asked.push(path);
  if (path === '/api/login') { srv.loggedIn = true; return json(200, { ok: true, csrf: 'c2', user: 'owner' }); }
  if (!srv.loggedIn) return json(401, { error: 'Not logged in' });
  if (path === '/api/me') return json(200, { user: 'owner', csrf: 'c1' });
  if (path === '/api/projects') return json(200, { projects: [] });
  return path === '/api/settings' ? json(404, { error: 'Not found' }) : json(200, { ok: true });
}
const signIn = (where: HTMLElement) => {
  fireEvent.change(within(where).getByLabelText('Password'), { target: { value: 'not-the-real-password' } });
  fireEvent.click(within(where).getByRole('button', { name: 'Sign in', hidden: true }));
};
/** Neither main's shell, the phone's, main's notifications nor its keyboard shortcuts. */
const onlyTheScreen = () => {
  for (const id of ['win-shell', 'mobile-shell', 'overlays', 'shortcuts']) expect(screen.queryByTestId(id)).toBeNull();
};

beforeEach(() => {
  Object.assign(h, { screenMounts: 0, hubStarts: 0, hubStops: 0, keepStarts: 0 });
  Object.assign(srv, { loggedIn: true, asked: [] });
  vi.mocked(tellOthers).mockClear();
  vi.stubGlobal('fetch', vi.fn(async (path: string) => serve(path)));
  // A narrow window: main would get the phone layout here, a screen never does.
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.skipIf(!reactDevBuild)('an extra screen page', () => {
  it("renders the screen's page, never the phone layout, without main's notifications or shortcuts; live updates as in main", async () => {
    render(createElement(App));
    expect(await screen.findByTestId('screen-shell')).toBeTruthy();
    onlyTheScreen();
    // The screen's page is loaded on demand, so it mounts a moment after the app's live parts started.
    await waitFor(() => expect([h.screenMounts, h.hubStarts, h.keepStarts]).toEqual([1, 1, 1]));
    await waitFor(() => expect(srv.asked).toEqual(expect.arrayContaining(['/api/me', '/api/settings', '/api/projects'])));
  });

  it('a lapsed login: the sign-in over the screen, which stays as it was; a sign-in in another window resumes it', async () => {
    render(createElement(App));
    const box = (await screen.findByLabelText('Message to Claude')) as HTMLTextAreaElement;
    box.value = 'half-typed';
    srv.loggedIn = false;
    await act(async () => { await api('/api/sessions').catch(() => undefined); });
    expect(await screen.findByTestId('login-lapsed')).toBeTruthy();
    expect(screen.getByLabelText('Message to Claude')).toBe(box);
    await waitFor(() => expect(h.hubStops).toBe(1)); // the live parts stop in an effect, a moment after the render
    onlyTheScreen();

    srv.loggedIn = true; // main's password: the cookie is shared
    act(() => publish({ t: 'signed-in' }));
    await waitFor(() => expect(screen.queryByTestId('login-lapsed')).toBeNull());
    expect(screen.getByLabelText('Message to Claude')).toBe(box);
    expect(box.value).toBe('half-typed');
    await waitFor(() => expect([h.screenMounts, h.hubStarts]).toEqual([1, 2]));
    onlyTheScreen();
  });

  it('opened without a login: the sign-in page alone, then the screen', async () => {
    srv.loggedIn = false;
    render(createElement(App));
    await screen.findByLabelText('Password');
    expect(screen.queryByTestId('screen-shell')).toBeNull();
    signIn(document.body);
    expect(await screen.findByTestId('screen-shell')).toBeTruthy();
    onlyTheScreen();
    expect(tellOthers).toHaveBeenCalledWith({ t: 'signed-in' });
  });
});
