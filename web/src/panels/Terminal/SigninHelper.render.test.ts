import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

// The sign-in helper over a sign-in session's Terminal window. `api` is a stand-in playing the
// server: nothing reaches a session. The drawn parts need React's dev build:
//   cd web && NODE_ENV=test npx vitest run src/panels/Terminal/SigninHelper.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const srv = vi.hoisted(() => ({
  state: { waiting: true, typed: false, url: 'https://claude.com/cai/oauth/authorize?code=true&state=abc' as string | null } as Record<string, unknown> | 404,
  sent: [] as unknown[],
  asked: 0,
  refuse: '' as string,
}));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, o?: { body?: unknown }) => {
      if (/\/signin-helper$/.test(p)) { srv.asked++; if (srv.state === 404) throw new real.ApiError(404, 'Not a CodeWorks sign-in session'); return srv.state; }
      if (/\/signin-code$/.test(p)) { if (srv.refuse) throw new real.ApiError(409, srv.refuse); srv.sent.push(o?.body); return { ok: true }; }
      return {};
    }),
  };
});

const { default: SigninHelper, isSigninSession, safeSigninUrl } = await import('./SigninHelper');

beforeEach(() => { srv.state = { waiting: true, typed: false, url: 'https://claude.com/cai/oauth/authorize?code=true&state=abc' }; srv.sent = []; srv.asked = 0; srv.refuse = ''; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('which sessions get the helper', () => {
  it('only a CodeWorks sign-in session on this box that is still open', () => {
    expect(isSigninSession({ name: 'sign in · claude2', status: 'idle' })).toBe(true);
    expect(isSigninSession({ name: 'sign in · Main', status: 'needs_input' })).toBe(true);
    expect(isSigninSession({ name: 'my work', status: 'idle' })).toBe(false);
    expect(isSigninSession({ name: undefined, status: 'idle' })).toBe(false);
    expect(isSigninSession({ name: 'sign in · claude2', status: 'done' })).toBe(false);
    expect(isSigninSession({ name: 'sign in · claude2', status: 'idle', host: 'box1' })).toBe(false);
  });

  it("links only Claude's own sign-in addresses", () => {
    expect(safeSigninUrl('https://claude.ai/oauth?x=1')).toBe('https://claude.ai/oauth?x=1');
    expect(safeSigninUrl('https://platform.claude.com/oauth?x=1')).toBe('https://platform.claude.com/oauth?x=1');
    for (const bad of ['javascript:alert(1)', 'http://claude.ai/x', 'https://evil.com/x', 'https://claude.ai.evil.com/', 'https://a:b@claude.ai/', null, 5]) expect(safeSigninUrl(bad)).toBeNull();
  });
});

describe.skipIf(!reactDevBuild)('the helper bar', () => {
  const mount = () => render(createElement(SigninHelper, { tmux: 'cw-srv-3' }));

  it('shows Open sign-in page and the Login code box while the prompt waits', async () => {
    mount();
    const open = await screen.findByTestId('signin-open');
    expect(open.getAttribute('href')).toBe('https://claude.com/cai/oauth/authorize?code=true&state=abc');
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toContain('noopener');
    expect(screen.getByTestId('signin-code')).toBeTruthy();
    expect((screen.getByTestId('signin-send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows nothing while Claude Code is not waiting for a code, and nothing for a session that is not a sign-in session', async () => {
    srv.state = { waiting: false, typed: false, url: null };
    mount();
    await waitFor(() => expect(srv.asked).toBeGreaterThan(0));
    expect(screen.queryByTestId('signin-helper')).toBeNull();
    cleanup();
    srv.state = 404;
    srv.asked = 0;
    mount();
    await waitFor(() => expect(srv.asked).toBe(1));
    expect(screen.queryByTestId('signin-helper')).toBeNull();
  });

  it('a non-Claude address from the server never becomes a link', async () => {
    srv.state = { waiting: true, typed: false, url: 'https://evil.com/login' };
    mount();
    await screen.findByTestId('signin-no-url');
    expect(screen.queryByTestId('signin-open')).toBeNull();
  });

  it('Paste fills the box from the clipboard; Send sends the code once and empties the box', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { readText: async () => '  the-code-123 \n' } });
    mount();
    await screen.findByTestId('signin-paste');
    fireEvent.click(screen.getByTestId('signin-paste'));
    await waitFor(() => expect((screen.getByTestId('signin-code') as HTMLInputElement).value).toBe('the-code-123'));
    fireEvent.click(screen.getByTestId('signin-send'));
    await waitFor(() => expect(srv.sent).toEqual([{ code: 'the-code-123' }]));
    expect(await screen.findByTestId('signin-helper-note')).toBeTruthy();
    expect(screen.queryByTestId('signin-code')).toBeNull(); // the prompt took it: the box is gone, and with it the code
  });

  it('Enter in the box sends; a refusal is shown and the code stays for another try', async () => {
    srv.refuse = 'Something is already typed at the login prompt.';
    mount();
    const box = await screen.findByTestId('signin-code');
    fireEvent.change(box, { target: { value: 'abc' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect((await screen.findByTestId('signin-helper-note')).textContent).toMatch(/already typed/);
    expect((screen.getByTestId('signin-code') as HTMLInputElement).value).toBe('abc');
    expect(srv.sent).toEqual([]);
  });

  it('never keeps the code anywhere in the browser', async () => {
    mount();
    const box = await screen.findByTestId('signin-code');
    fireEvent.change(box, { target: { value: 'SECRET-xyz-42' } });
    fireEvent.click(screen.getByTestId('signin-send'));
    await waitFor(() => expect(srv.sent.length).toBe(1));
    const kept = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), document.cookie, document.body.innerHTML];
    for (const k of kept) expect(k).not.toContain('SECRET-xyz-42');
    expect(box.getAttribute('autocomplete')).toBe('off');
  });
});
