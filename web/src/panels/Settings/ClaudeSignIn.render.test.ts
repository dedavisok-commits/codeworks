import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import ClaudeSignIn from './ClaudeSignIn';

// Settings › Sign in to Claude still offers the sign-in to someone who pressed "Do this later" on the Welcome page.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/panels/Settings/ClaudeSignIn.render.test.ts

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Settings › Sign in to Claude', () => {
  it('offers Sign in to Claude while nobody is signed in (a skipped Welcome step)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ running: false, signedIn: false })));
    render(createElement(ClaudeSignIn));
    expect((await screen.findByTestId('claude-signin-state')).textContent).toBe('Not signed in');
    expect(screen.getByRole('button', { name: 'Sign in to Claude' })).toBeTruthy();
  });

  it('offers Switch account once signed in', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ running: false, signedIn: true, email: 'ann@example.com', plan: 'pro' })));
    render(createElement(ClaudeSignIn));
    expect((await screen.findByTestId('claude-signin-state')).textContent).toBe('Signed in as ann@example.com (Pro plan)');
    expect(screen.getByRole('button', { name: 'Switch account' })).toBeTruthy();
  });
});
