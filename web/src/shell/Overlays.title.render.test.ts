import { describe, it, expect, afterEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, cleanup, act } from '@testing-library/react';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/shell/Overlays.title.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// The dock (classic layout) is not part of what is checked here.
vi.mock('../layout/dock', () => ({ openPanel: vi.fn(), openTerminal: vi.fn() }));

const { default: Overlays } = await import('./Overlays');
const { useApp } = await import('../store/app');
import type { SessionView } from '../lib/types';

const sess = (id: string, status: SessionView['status'], extra: Partial<SessionView> = {}): SessionView => ({
  id, tmux: `cw-test-${id}`, project: 'test', cwd: '/srv/www/test', status, since: 1, activity: 'Working',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks', ...extra,
});
const asking = (id: string) => sess(id, 'needs_input', { needs: { kind: 'permission_request', message: 'Allow: Running: ls', at: 100 + id.length } });

afterEach(() => { cleanup(); useApp.setState({ sessions: [], events: [] }); document.title = ''; });

// Carried over from the 1.x e2e dashboard spec.
describe.skipIf(!reactDevBuild)('window title counts the sessions that need you', () => {
  it('reads "CodeWorks" while no session needs you', () => {
    useApp.setState({ sessions: [sess('a', 'working'), sess('b', 'idle')], events: [] });
    document.title = 'something else';
    render(createElement(Overlays));
    expect(document.title).toBe('CodeWorks');
  });

  it('reads "(1) CodeWorks" for one session waiting, "(2) CodeWorks" for two, and back to "CodeWorks" once answered', () => {
    useApp.setState({ sessions: [asking('a'), sess('b', 'working')], events: [] });
    render(createElement(Overlays));
    expect(document.title).toBe('(1) CodeWorks');
    act(() => useApp.setState({ sessions: [asking('a'), asking('bb')] }));
    expect(document.title).toBe('(2) CodeWorks');
    act(() => useApp.setState({ sessions: [sess('a', 'working'), sess('bb', 'idle')] }));
    expect(document.title).toBe('CodeWorks');
  });
});

// a session he hid is out of the alerts until "Show them" is on, and the switch takes effect at once.
describe.skipIf(!reactDevBuild)('hidden sessions in the window title', () => {
  afterEach(() => useApp.setState({ showHidden: false }));
  it('a hidden session waiting is not counted; turning Show them on counts it at once, off drops it again', () => {
    useApp.setState({ sessions: [{ ...asking('a'), hidden: true }], events: [], showHidden: false });
    render(createElement(Overlays));
    expect(document.title).toBe('CodeWorks');
    act(() => useApp.setState({ showHidden: true }));
    expect(document.title).toBe('(1) CodeWorks');
    act(() => useApp.setState({ showHidden: false }));
    expect(document.title).toBe('CodeWorks');
  });
});

// The feature "Keep CodeWorks' own test runs out of your way": a session the server marks test (CodeWorks' automatic
// tests started it) never counts in the window title, the banner or a notification; the test browser still sees it.
describe.skipIf(!reactDevBuild)("CodeWorks' own test sessions in the title and notifications", () => {
  const shown: string[] = [];
  class FakeNotification { static permission = 'granted'; onclick: (() => void) | null = null; constructor(title: string) { shown.push(title); } close() {} }
  const ready = { connected: true, settings: { notifications: true, sounds: false } as never, health: {} as never };
  const e2e = (id: string) => ({ ...asking(id), name: 'question check', test: true });
  afterEach(() => { shown.length = 0; localStorage.clear(); vi.unstubAllGlobals(); useApp.setState({ connected: false, settings: null, health: null }); });

  it('a test session waiting leaves the title as "CodeWorks"; the owner\'s own still counts', () => {
    useApp.setState({ sessions: [e2e('t1')], events: [] });
    render(createElement(Overlays));
    expect(document.title).toBe('CodeWorks');
    act(() => useApp.setState({ sessions: [e2e('t1'), asking('mine')] }));
    expect(document.title).toBe('(1) CodeWorks');
  });

  it('a test session starting to wait sends no notification; the owner\'s own does', () => {
    vi.stubGlobal('Notification', FakeNotification);
    useApp.setState({ ...ready, sessions: [sess('t1', 'working', { test: true }), sess('mine', 'working', { name: 'Login fix' })], events: [] });
    render(createElement(Overlays));
    act(() => useApp.setState({ sessions: [e2e('t1'), sess('mine', 'working', { name: 'Login fix' })] }));
    expect(shown).toEqual([]);
    act(() => useApp.setState({ sessions: [e2e('t1'), { ...asking('mine'), name: 'Login fix' }] }));
    expect(shown).toEqual(['cw-test-mine needs you']);
  });

  it('the test browser (cw-e2e) still counts and notifies its own sessions', () => {
    localStorage.setItem('cw-e2e', '1');
    vi.stubGlobal('Notification', FakeNotification);
    useApp.setState({ ...ready, sessions: [sess('t1', 'working', { test: true })], events: [] });
    render(createElement(Overlays));
    act(() => useApp.setState({ sessions: [e2e('t1')] }));
    expect(document.title).toBe('(1) CodeWorks');
    expect(shown).toEqual(['cw-test-t1 needs you']);
  });
});
