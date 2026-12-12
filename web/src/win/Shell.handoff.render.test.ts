import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, act } from '@testing-library/react';

// "Start the new session" (Handoff in one flow) sends 'cw-new-session' with `home`: the Shell goes to Home and opens New
// session with the handoff and the session that wrote it. A plain New session (the N key) stays where it is.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/Shell.handoff.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../lib/lazyPage', async () => {
  const { createElement: el } = await import('react');
  return { lazyPage: () => () => el('span', { 'data-testid': 'page' }) };
});
vi.mock('./parts/actions', () => ({ CONTINUE_LAST_TITLE: '', confirmOutsideRunning: vi.fn(), lastUsedSession: async () => null, openSheet: vi.fn(), openOrContinue: vi.fn(), recent: async () => [] }));
vi.mock('./screens', () => ({ startScreens: () => () => undefined, reloadAll: vi.fn(), templateFromScreens: vi.fn(), applyTemplateEverywhere: vi.fn() }));
vi.mock('./screens/ScreensGroup', () => ({ default: () => null, recountScreens: vi.fn() }));
vi.mock('./parts/NewSessionDialog', async () => {
  const { createElement: el } = await import('react');
  type P = { initialFolder?: string; initialPrompt?: string; handoff?: string; fromSession?: { id: string }; fromLabel?: string };
  return { default: (p: P) => el('div', { 'data-testid': 'new-session', 'data-folder': p.initialFolder ?? '', 'data-prompt': p.initialPrompt ?? '', 'data-handoff': p.handoff ?? '', 'data-from': p.fromSession?.id ?? '', 'data-label': p.fromLabel ?? '' }) };
});
vi.mock('./parts/ErrorAlerts', () => ({ default: () => null }));
vi.mock('./parts/AndroidBadge', () => ({ default: () => null }));
vi.mock('./parts/ContextGauge', () => ({ ContextAlerts: () => null }));
vi.mock('./parts/ClipboardHistory', () => ({ default: () => null, ClipboardButton: () => null }));
vi.mock('./parts/LayoutPicker', () => ({ default: () => null }));
vi.mock('./parts/tokens', () => ({ fmtResetAt: () => '', fmtTokens: () => '', fmtUntil: () => '', useProjectTokens: () => null }));
vi.mock('../lib/api', () => ({ api: vi.fn(async () => ({})) }));
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

const { default: Shell } = await import('./Shell');
const { useApp } = await import('../store/app');
const { useNav, go } = await import('./nav');
const { useWorkbook } = await import('./workbook');
import type { SessionView } from '../lib/types';

const old = { id: 'OLD', tmux: 'cw-test-1', name: 'Login fix', project: 'test', cwd: '/srv/www/test', status: 'idle', since: 1, activity: '', subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks' } as SessionView;
const dialog = () => screen.queryByTestId('new-session');

beforeEach(() => { useWorkbook.setState({ sheets: [], active: null } as never); go({ page: 'activity' }); useApp.setState({ sessions: [old] }); });
afterEach(() => { cleanup(); useApp.setState({ sessions: [] }); });

describe.skipIf(!reactDevBuild)('New session from "Start the new session"', () => {
  it('goes to Home and opens New session with the handoff and the old session', () => {
    render(createElement(Shell));
    act(() => { window.dispatchEvent(new CustomEvent('cw-new-session', { detail: { home: true, folder: '/srv/www/test', prompt: 'Read /f.md first', handoff: '/f.md', from: 'OLD' } })); });
    expect(useNav.getState().route.page).toBe('home');
    const d = dialog()!;
    expect(d.dataset).toMatchObject({ folder: '/srv/www/test', prompt: 'Read /f.md first', handoff: '/f.md', from: 'OLD', label: 'Login fix' });
  });

  it('a plain New session stays on its page and carries no handoff', () => {
    render(createElement(Shell));
    act(() => { window.dispatchEvent(new Event('cw-new-session')); });
    expect(useNav.getState().route.page).toBe('activity');
    expect(dialog()!.dataset).toMatchObject({ handoff: '', from: '', folder: '' });
  });
});
