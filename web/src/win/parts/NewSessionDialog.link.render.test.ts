import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// New session opened from a start link: a banner with the whole message, the mode from the link, and nothing started by itself.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/NewSessionDialog.link.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => {
    calls.push({ path: p, ...opts });
    if (p === '/api/sessions') return { tmux: 'cw-test-1', sessionId: 'S1' };
    if (p === '/api/folders/recent') return { recent: [] };
    return {};
  }) };
});
vi.mock('./actions', () => ({ openSheet: vi.fn(async () => undefined) }));
vi.mock('../../features/all', () => ({ WEB_FEATURES: [], WEB_FEATURE_PROBLEMS: [] }));
vi.mock('../../features/state', () => ({ useFeatures: () => [], useFeatureOn: () => false, featureOnNow: () => false, refreshFeatures: async () => undefined }));

const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { useApp } = await import('../../store/app');

const MESSAGE = 'Read the README.\nThen run the tests.';
const link = (o: Record<string, unknown> = {}) => ({ folder: '/work/demo', prompt: MESSAGE, mode: 'plan', notes: [] as string[], long: false, ...o });
const show = (l = link()) => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: l.folder, initialPrompt: l.prompt, initialMode: l.mode, fromLink: l })));
const started = () => calls.find((c) => c.path === '/api/sessions')?.body;

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'demo', path: '/work/demo', root: '/work' }] as never, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('New session › opened from a start link', () => {
  it('shows the banner with the whole message and its length, fills the boxes, and starts nothing by itself', async () => {
    show();
    expect(await screen.findByTestId('start-link-banner')).toBeTruthy();
    expect(screen.getByTestId('start-link-message').textContent).toBe(MESSAGE);
    expect(screen.getByTestId('start-link-count').textContent).toContain(`${MESSAGE.length} characters`);
    expect((screen.getByPlaceholderText('Describe the task…') as HTMLTextAreaElement).value).toBe(MESSAGE);
    expect((screen.getByRole('radio', { name: 'Plan only' }) as HTMLInputElement).checked).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    expect(started()).toBeUndefined();
    expect(calls.map((c) => c.path).filter((p) => p === '/api/sessions')).toEqual([]);
  });
  it('starts only when the person presses Start, with the mode and message shown', async () => {
    show();
    await screen.findByTestId('start-link-banner');
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(started()).toBeTruthy());
    expect(started()).toMatchObject({ project: '/work/demo', permissionMode: 'plan', prompt: MESSAGE });
  });
  it('asks to read a long message, and lists the notes', async () => {
    show(link({ prompt: 'x'.repeat(1500), long: true, notes: ['No project called "nope" was found here, so no folder was picked from the link.'] }));
    expect((await screen.findByTestId('start-link-count')).textContent).toMatch(/1,500 characters.*scroll and read all of it/);
    expect(screen.getByTestId('start-link-note').textContent).toContain('No project called');
  });
  it('warns to read it all for a padded message: many lines, or a message that does not fit the box', async () => {
    show(link({ prompt: `short${'\n\n'.repeat(12)}end` }));
    expect((await screen.findByTestId('start-link-count')).textContent).toMatch(/scroll and read all of it/);
  });
  it('shows the message as plain text, never as markup', async () => {
    show(link({ prompt: '<img src=x onerror=alert(1)><b>bold</b>' }));
    const box = await screen.findByTestId('start-link-message');
    expect(box.querySelector('img,b')).toBeNull();
    expect(box.textContent).toContain('<img');
  });
  it('Clear it removes the banner, the link\'s message, and the link\'s mode', async () => {
    show();
    fireEvent.click(await screen.findByTestId('start-link-clear'));
    await waitFor(() => expect(screen.queryByTestId('start-link-banner')).toBeNull());
    expect((screen.getByPlaceholderText('Describe the task…') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByRole('radio', { name: 'Auto' }) as HTMLInputElement).checked).toBe(true);
  });
  it('without a link there is no banner', async () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose: () => undefined, initialFolder: '/work/demo' })));
    await screen.findByText('Start a new Claude session');
    expect(screen.queryByTestId('start-link-banner')).toBeNull();
  });
});
