import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// New session › Coordinator: off by default; on, it sends coordinator: true, shows
// Opus with a note (never greyed out), and choosing another model turns it off again. A carried session keeps it; the
// worksheet tab's "Coord" tag shows only for a Coordinator session.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/parts/NewSessionDialog.coordinator.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => { calls.push({ path: p, ...opts }); return serve(p); }) };
});
vi.mock('./actions', async (orig) => ({ ...(await orig<typeof import('./actions')>()), openSheet: vi.fn(async () => undefined) }));
vi.mock('../../layout/dock', () => ({ openPanel: () => undefined, openTerminal: () => undefined }));

const { default: NewSessionDialog } = await import('./NewSessionDialog');
const { CoordTag, COORD_TAG_TITLE } = await import('./CoordTag');
const { useApp } = await import('../../store/app');

function serve(p: string): unknown {
  if (p === '/api/folders/recent') return { recent: [{ path: '/srv/www/test', at: 1, project: 'test', pickable: true }] };
  if (p === '/api/sessions') return { tmux: 'cw-test-2', sessionId: 'NEW' };
  return {};
}
const show = (props: Record<string, unknown> = {}, onClose = vi.fn()) => {
  render(createElement(FluentProvider, { theme: webLightTheme }, createElement(NewSessionDialog, { onClose, initialFolder: '/srv/www/test', ...props })));
  return onClose;
};
const dialog = () => screen.getByRole('dialog', { name: /new Claude session/i });
const model = (label: string) => within(dialog()).getByRole('radio', { name: label }) as HTMLInputElement;
const coord = () => within(dialog()).getByRole('checkbox', { name: /^Coordinator/ }) as HTMLInputElement;
const start = async (onClose: ReturnType<typeof vi.fn>) => {
  await waitFor(() => expect((screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
};
const post = () => calls.find((c) => c.path === '/api/sessions')!.body!;

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ projects: [{ name: 'test', path: '/srv/www/test', root: '/srv/www' }] as never, settings: { defaultModel: 'sonnet', defaultMode: 'auto', defaultEffort: 'high', allowBypass: false, remoteControl: false } as never, loadProjects: async () => undefined });
});
afterEach(() => { vi.unstubAllGlobals(); cleanup(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)('New session › Coordinator', () => {
  it('is off by default, says what it does, and a normal start sends no coordinator', async () => {
    const onClose = show();
    expect(coord().checked).toBe(false);
    expect(coord().disabled).toBe(false);
    expect(screen.getByTestId('ns-coordinator-hint').textContent).toBe('Talk to an Opus coordinator that only answers you and hands all the work to background agents: an Opus main coder for the coding (it hires its own helpers), cheaper helpers for the rest. Ask questions any time; the coder keeps working unless what you say changes its job. Untick it for a plain session, where Claude does the work itself.');
    expect(screen.queryByTestId('ns-model-note')).toBeNull();
    await start(onClose);
    expect(post()).not.toHaveProperty('coordinator');
    expect(post()).toMatchObject({ model: 'sonnet' });
  });

  it('on: shows Opus with the note, and the start sends coordinator: true on Opus', async () => {
    const onClose = show();
    expect(model('Sonnet · Fast and strong').checked).toBe(true);
    fireEvent.click(coord());
    expect(coord().checked).toBe(true);
    expect(model('Opus · Most capable').checked).toBe(true);
    expect(model('Sonnet · Fast and strong').disabled).toBe(false); // never greyed out
    expect(screen.getByTestId('ns-model-note').textContent).toBe('Coordinator sessions run on Opus');
    await start(onClose);
    expect(post()).toMatchObject({ project: '/srv/www/test', model: 'opus', coordinator: true });
  });

  it('choosing another model turns Coordinator off', async () => {
    const onClose = show();
    fireEvent.click(coord());
    fireEvent.click(model('Haiku · Quickest'));
    expect(coord().checked).toBe(false);
    expect(screen.queryByTestId('ns-model-note')).toBeNull();
    await start(onClose);
    expect(post()).toMatchObject({ model: 'haiku' });
    expect(post()).not.toHaveProperty('coordinator');
  });

  it('a session carried on from a handoff keeps it', async () => {
    const old = { id: 'OLD', tmux: 'cw-test-1', project: 'test', cwd: '/srv/www/test', status: 'idle', model: 'claude-opus-4-7', permissionMode: 'auto', launch: { remoteControl: false, coordinator: true } } as unknown as SessionView;
    const onClose = show({ handoff: '/srv/www/test/.codeworks/handoff-x.md', fromSession: old });
    expect(coord().checked).toBe(true);
    await start(onClose);
    expect(post()).toMatchObject({ model: 'opus', coordinator: true });
  });
});

describe.skipIf(!reactDevBuild)('Coord tag', () => {
  it('shows on a Coordinator session\'s tab only, in the tab\'s own text colour', () => {
    render(createElement('div', null, createElement(CoordTag, { coordinator: true }), createElement(CoordTag, { coordinator: false }), createElement(CoordTag, {})));
    const tags = screen.getAllByTestId('coord-tag');
    expect(tags).toHaveLength(1);
    expect(tags[0].textContent).toBe('· Coord');
    expect(tags[0].getAttribute('title')).toBe(COORD_TAG_TITLE);
    expect(COORD_TAG_TITLE).toBe('Coordinator session: an Opus coordinator you talk to, with an Opus main coder in the background');
    expect(tags[0].style.color).toBe('inherit');
  });
});
