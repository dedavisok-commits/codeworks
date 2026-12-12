import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { setSwitches } from '../../test/switches';
import type { SessionView } from '../../lib/types';

// New session from a handoff (Handoff in one flow): the file, with Show; the old session's model, mode, effort and
// Remote Control filled in; and once the new session has started, its open Ask AI questions moved across.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/NewSessionDialog.handoff.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: unknown }> = [];
let moved: unknown = { moved: 2, left: 0 };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: unknown } = {}) => { calls.push({ path: p, ...opts }); return serve(p); }) };
});
vi.mock('./actions', async (orig) => ({ ...(await orig<typeof import('./actions')>()), openSheet: vi.fn(async () => undefined) }));
vi.mock('../../layout/dock', () => ({ openPanel: () => undefined, openTerminal: () => undefined }));

const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { useApp } = await import('../../store/app');

const FILE = '/srv/www/test/.codeworks/handoff-2026-10-13-0912.md';
let boxServe: (p: string) => unknown = () => undefined;
function serve(p: string): unknown {
  const b = boxServe(p);
  if (b !== undefined) return b;
  if (p === '/api/folders/recent') return { recent: [{ path: '/srv/www/test', at: 1, project: 'test', pickable: true }] };
  if (p === '/api/sessions') return { tmux: 'cw-test-2', sessionId: 'NEW' };
  if (p === '/api/sessions/OLD/ask-claude') return { list: [{ status: 'open' }, { status: 'helper' }, { status: 'answered' }], connected: true };
  if (p === '/api/sessions/OLD/handoff/continued') { if (moved instanceof Error) throw moved; return moved; }
  if (p.startsWith('/api/handoffs/file')) return { text: '# Handoff: login page', truncated: false };
  return {};
}
const old = {
  id: 'OLD', tmux: 'cw-test-1', name: 'Login fix', project: 'test', cwd: '/srv/www/test', status: 'idle', model: 'claude-sonnet-4-6', permissionMode: 'acceptEdits',
  effortNow: 'xhigh', launch: { effort: 'high', remoteControl: true }, handoff: { file: FILE, askedAt: 1, writtenAt: 2 },
} as unknown as SessionView;
const show = (props: Record<string, unknown>, onClose = vi.fn()) => {
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose, initialFolder: '/srv/www/test', initialPrompt: `Read ${FILE} first`, ...props })));
  return onClose;
};
const dialog = () => screen.getByRole('dialog', { name: /new Claude session/i });
const checked = (label: string) => (within(dialog()).getByRole('radio', { name: label }) as HTMLInputElement).checked;
const start = async (onClose: ReturnType<typeof vi.fn>) => {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
};

beforeEach(() => {
  setSwitches(); // Android tools, OpenClaw and Other boxes on, as on the home edition's first start
  calls.length = 0; moved = { moved: 2, left: 0 }; boxServe = () => undefined; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('alert', vi.fn());
  useApp.setState({ projects: [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }] as never, settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false, remoteControl: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('New session from a handoff', () => {
  it('names the handoff, reads it with Show, and fills in the old session\'s model, mode, effort and Remote Control', async () => {
    show({ handoff: FILE, fromSession: old, fromLabel: 'Login fix' });
    const box = screen.getByTestId('ns-from-handoff');
    expect(box.textContent).toContain('Carries on from the handoff handoff-2026-10-13-0912.md');
    await waitFor(() => expect(screen.getByTestId('ns-from-session').textContent).toContain('Its 2 open Ask AI questions move to the new session when it starts.'));
    expect(screen.getByTestId('ns-from-session').textContent).toContain('Filled in from Login fix: its model, mode, effort and Remote Control.');
    expect(checked('Sonnet · Fast and strong')).toBe(true);
    expect(checked('Accept file edits')).toBe(true);
    expect(checked('Extra high')).toBe(true);
    expect((within(dialog()).getByRole('checkbox', { name: /^Remote Control/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByTestId('ns-handoff-show'));
    expect((await screen.findByTestId('handoff-text')).textContent).toBe('# Handoff: login page');
  });

  it('starts with those settings, then links the new session to the old one (which moves its questions)', async () => {
    const onClose = show({ handoff: FILE, fromSession: old, fromLabel: 'Login fix' });
    await start(onClose);
    const startCall = calls.findIndex((c) => c.path === '/api/sessions');
    expect(calls[startCall].body).toMatchObject({ project: '/srv/www/test', model: 'sonnet', permissionMode: 'acceptEdits', effort: 'xhigh', remoteControl: true, prompt: `Read ${FILE} first` });
    const link = calls.findIndex((c) => c.path === '/api/sessions/OLD/handoff/continued');
    expect(link).toBeGreaterThan(startCall);
    expect(calls[link].body).toEqual({ to: 'NEW' });
    expect(window.alert).not.toHaveBeenCalled();
  });

  it('says so when questions didn\'t fit, or the link failed; the new session still opens', async () => {
    moved = { moved: 1, left: 3 };
    let onClose = show({ handoff: FILE, fromSession: old });
    await start(onClose);
    expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/^The new session started\. 3 of the old session's Ask AI questions didn't fit/));
    cleanup();
    moved = new Error('CodeWorks never asked this session for a handoff.');
    onClose = show({ handoff: FILE, fromSession: old });
    await start(onClose);
    expect(window.alert).toHaveBeenLastCalledWith(expect.stringContaining("couldn't link it to the old one, so its Ask AI questions and Up next jobs stayed there: CodeWorks never asked"));
  });

  it('says so when Up next jobs didn\'t move, alone or with questions that stayed; quiet when everything moved', async () => {
    moved = { moved: 2, left: 0, jobs: { moved: 48, left: 2, full: 2 } };
    let onClose = show({ handoff: FILE, fromSession: old });
    await start(onClose);
    expect(window.alert).toHaveBeenCalledTimes(1);
    expect(window.alert).toHaveBeenLastCalledWith("The new session started. 2 of the old session's Up next jobs didn't fit in the new session's Up next list (50 can wait at once) and stayed with the old session. Look at them in the old session's Up next window.");
    cleanup();
    moved = { moved: 0, left: 1, jobs: { moved: 0, left: 1, unsaved: 1 } };
    onClose = show({ handoff: FILE, fromSession: old });
    await start(onClose);
    expect(window.alert).toHaveBeenCalledTimes(2);
    expect(window.alert).toHaveBeenLastCalledWith(expect.stringMatching(/^The new session started\. 1 of the old session's Ask AI questions didn't fit .* stayed with the old session\. 1 of the old session's Up next jobs couldn't be moved .* Look at it in the old session's Up next window\.$/));
    cleanup();
    moved = { moved: 0, left: 0, jobs: { moved: 3, left: 0 } };
    onClose = show({ handoff: FILE, fromSession: old });
    await start(onClose);
    expect(window.alert).toHaveBeenCalledTimes(2);
    cleanup();
    // The whole move failed: the server's own words, never a quiet nothing.
    moved = { moved: 0, left: 0, jobs: { moved: 0, left: 2, error: "The Up next jobs couldn't be moved; they stayed with the old session." } };
    onClose = show({ handoff: FILE, fromSession: old });
    await start(onClose);
    expect(window.alert).toHaveBeenCalledTimes(3);
    expect(window.alert).toHaveBeenLastCalledWith("The new session started. The Up next jobs couldn't be moved; they stayed with the old session. Look at them in the old session's Up next window.");
  });

  it('offers no Where choice from a handoff even with boxes ready, says why, and starts on this server', async () => {
    const boxes = [{ id: 'lamp2', label: 'Lamp two', address: '10.9.8.7', user: 'dev', sshPort: 22, projectRoots: ['/home/dev/work'], hasSnap: false }];
    useApp.setState({ settings: { defaultModel: 'opus', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false, remoteControl: false, boxes } as never });
    boxServe = (p) => {
      if (p === '/api/boxes') return { boxes };
      if (p === '/api/boxes/status') return { boxes: [{ id: 'lamp2', connected: true, prepared: true, lastError: null, since: 1, hostKey: null }] };
      return undefined;
    };
    const onClose = show({ handoff: FILE, fromSession: old });
    await waitFor(() => expect(calls.some((c) => c.path === '/api/folders/recent')).toBe(true));
    expect(screen.queryByTestId('ns-where')).toBeNull();
    expect(screen.getByTestId('ns-handoff-here').textContent).toMatch(/^It starts on this server: .* a session on another box couldn't take them over\.$/);
    expect(screen.getByTestId('ns-folder')).toBeTruthy();
    await start(onClose);
    expect(calls.find((c) => c.path === '/api/sessions')!.body).toMatchObject({ project: '/srv/www/test' });
    expect((calls.find((c) => c.path === '/api/sessions')!.body as Record<string, unknown>).box).toBeUndefined();
    expect(calls.some((c) => c.path.startsWith('/api/boxes'))).toBe(false);
  });

  it('without boxes in Settings it says nothing about boxes', () => {
    show({ handoff: FILE, fromSession: old });
    expect(screen.queryByTestId('ns-handoff-here')).toBeNull();
  });

  it('a handoff whose session CodeWorks doesn\'t know keeps the Settings defaults and links nothing', async () => {
    const onClose = show({ handoff: FILE });
    expect(screen.queryByTestId('ns-from-session')).toBeNull();
    expect(checked('Opus · Most capable')).toBe(true);
    await start(onClose);
    expect(calls.find((c) => c.path === '/api/sessions')!.body).toMatchObject({ model: 'opus', permissionMode: 'auto', effort: 'high', remoteControl: false });
    expect(calls.some((c) => c.path.includes('/handoff/continued') || c.path.includes('/ask-claude'))).toBe(false);
  });
});
