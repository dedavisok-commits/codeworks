import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import ClaudeSignIn from '../../panels/Settings/ClaudeSignIn';
import { setFeatures } from '../state';
import type { FeatureInfo } from '../types';

// School sign-in path: Settings › Sign in to Claude shows the account-kind choice only while the feature is on;
// the Claude account sign-in sends no mode (exactly as before), the Console one sends { mode: 'console' } and nothing else.
// Off, no choice and no mode. Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/school-signin

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const info = (on: boolean): FeatureInfo => ({ id: 'school-signin', title: 'School sign-in path', description: '', group: 'edu', edition: 'both', on, switchable: false });

function stub() {
  const starts: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/claude-login/start') { starts.push(JSON.parse(String(init?.body ?? '{}'))); return json({ url: 'https://platform.claude.com/oauth/authorize?x=1' }); }
    return json({ running: false, signedIn: false });
  }));
  return starts;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setFeatures([]); });

describe('the account-kind choice', () => {
  it('is not there while the feature is off; the button sends no mode', async () => {
    setFeatures([info(false)]);
    const starts = stub();
    render(createElement(ClaudeSignIn));
    await screen.findByText('Not signed in');
    expect(screen.queryByTestId('school-signin-kind')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Claude' }));
    await waitFor(() => expect(starts).toEqual([{}]));
    expect((await screen.findByTestId('claude-signin-link')).textContent).toBe('Open the Claude sign-in page ↗');
  });

  it('shows while on, Claude account picked first: it sends no mode', async () => {
    setFeatures([info(true)]);
    const starts = stub();
    render(createElement(ClaudeSignIn));
    await screen.findByTestId('school-signin-kind');
    const claude = screen.getByRole('radio', { name: /Claude account/ }) as HTMLInputElement;
    expect(claude.checked).toBe(true);
    expect(screen.getByRole('button', { name: 'How to sign in with a school account' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Claude' }));
    await waitFor(() => expect(starts).toEqual([{}]));
  });

  it('Anthropic Console account sends exactly { mode: "console" } and names that page', async () => {
    setFeatures([info(true)]);
    const starts = stub();
    render(createElement(ClaudeSignIn));
    fireEvent.click(await screen.findByRole('radio', { name: 'Anthropic Console account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Claude' }));
    await waitFor(() => expect(starts).toEqual([{ mode: 'console' }]));
    expect((await screen.findByTestId('claude-signin-link')).textContent).toBe('Open the Anthropic Console sign-in page ↗');
    expect(screen.queryByTestId('school-signin-kind')).toBeNull(); // the choice goes while a sign-in waits
  });

  it('a sign-in already waiting (a reload): the link names the kind the server says, and an unknown kind never breaks the card', async () => {
    for (const [mode, label] of [['console', 'Open the Anthropic Console sign-in page ↗'], ['claudeai', 'Open the Claude sign-in page ↗'], ['bogus', 'Open the Claude sign-in page ↗'], [undefined, 'Open the Claude sign-in page ↗']] as const) {
      for (const on of [true, false]) {
        setFeatures([info(on)]);
        vi.stubGlobal('fetch', vi.fn(async () => json({ running: true, url: 'https://platform.claude.com/oauth/authorize?x=1', signedIn: false, ...(mode ? { mode } : {}) })));
        render(createElement(ClaudeSignIn));
        expect((await screen.findByTestId('claude-signin-link')).textContent, `${mode} ${on}`).toBe(label);
        cleanup(); vi.unstubAllGlobals();
      }
    }
  });

  it('turned off after Console was picked: back to the Claude account sign-in, no mode sent', async () => {
    setFeatures([info(true)]);
    const starts = stub();
    render(createElement(ClaudeSignIn));
    fireEvent.click(await screen.findByRole('radio', { name: 'Anthropic Console account' }));
    setFeatures([info(false)]);
    await waitFor(() => expect(screen.queryByTestId('school-signin-kind')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to Claude' }));
    await waitFor(() => expect(starts).toEqual([{}]));
  });
});
