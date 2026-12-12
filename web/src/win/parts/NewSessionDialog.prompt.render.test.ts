import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';

// New session › "What should Claude work on? (optional)": what is typed there is posted to /api/sessions as `prompt`
// (trimmed; left out when blank). The server side (it becomes Claude's first message) is server/test/sessionsStartPrompt.test.ts.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/NewSessionDialog.prompt.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return serve(p); }) };
});
vi.mock('./actions', () => ({ openSheet: vi.fn(async () => undefined) }));
vi.mock('../../layout/dock', () => ({ openPanel: () => undefined, openTerminal: () => undefined }));

const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { useApp } = await import('../../store/app');

const PROJECTS = [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }];
function serve(p: string): unknown {
  if (p === '/api/folders/recent') return { recent: [{ path: '/srv/www/test', at: 1, project: 'test', pickable: true }] };
  if (p === '/api/sessions') return { tmux: 'cw-test-1', sessionId: 'S1' };
  return {};
}

const show = (props: { initialPrompt?: string } = {}, onClose = vi.fn()) => {
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose, initialFolder: '/srv/www/test', ...props })));
  return onClose;
};
const dialog = () => screen.getByRole('dialog', { name: /new Claude session/i });
const promptBox = () => within(dialog()).getByRole('textbox', { name: 'What should Claude work on? (optional)' }) as HTMLTextAreaElement;
const startAndGetBody = async (onClose: ReturnType<typeof vi.fn>) => {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  return calls.find((c) => c.path === '/api/sessions')!.body as Record<string, unknown>;
};

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: PROJECTS, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('New session › What should Claude work on?', () => {
  it('the task typed in "What should Claude work on?" is posted as the prompt, with spaces and blank lines trimmed', async () => {
    const onClose = show();
    fireEvent.change(promptBox(), { target: { value: '  \n  Fix the login page\n  ' } });
    const body = await startAndGetBody(onClose);
    expect(body.prompt).toBe('Fix the login page');
    expect(body.project).toBe('/srv/www/test');
  });

  it('a blank or spaces-only task sends no prompt at all', async () => {
    const onClose = show();
    fireEvent.change(promptBox(), { target: { value: '   \n  ' } });
    const body = await startAndGetBody(onClose);
    expect(body.prompt).toBeUndefined();
  });

  it('leaving the box untouched sends no prompt', async () => {
    const onClose = show();
    expect(promptBox().value).toBe('');
    const body = await startAndGetBody(onClose);
    expect(body.prompt).toBeUndefined();
  });

  it('a task filled in for him (From handoff) is posted unless he clears it', async () => {
    const onClose = show({ initialPrompt: 'Carry on from the handoff in docs/HANDOFF.md' });
    expect(promptBox().value).toBe('Carry on from the handoff in docs/HANDOFF.md');
    const body = await startAndGetBody(onClose);
    expect(body.prompt).toBe('Carry on from the handoff in docs/HANDOFF.md');
  });
});
