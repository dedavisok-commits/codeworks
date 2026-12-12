import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, cleanup, act } from '@testing-library/react';

// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/Shell.tokens.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

// What the title bar's "needs you" button asked to open, and what the token chip asked /api/tokens for.
const h = vi.hoisted(() => ({ opened: [] as unknown[], tokens: [] as Array<[string | undefined, string | undefined]> }));

// Stand-ins for everything around the title bar: the pages, the extra screens and the other badges are not checked here.
vi.mock('../lib/lazyPage', async () => {
  const { createElement: el } = await import('react');
  return { lazyPage: () => () => el('span', { 'data-testid': 'page' }) };
});
vi.mock('./parts/actions', () => ({ CONTINUE_LAST_TITLE: '', confirmOutsideRunning: vi.fn(), lastUsedSession: async () => null, openSheet: async (x: unknown) => { h.opened.push(x); }, openOrContinue: vi.fn(), recent: async () => [] }));
vi.mock('./screens', () => ({ startScreens: () => () => undefined, reloadAll: vi.fn(), templateFromScreens: vi.fn(), applyTemplateEverywhere: vi.fn() }));
vi.mock('./screens/ScreensGroup', () => ({ default: () => null, recountScreens: vi.fn() }));
vi.mock('./parts/NewSessionDialog', () => ({ default: () => null }));
vi.mock('./parts/ErrorAlerts', () => ({ default: () => null }));
vi.mock('./parts/AndroidBadge', () => ({ default: () => null }));
vi.mock('./parts/ContextGauge', () => ({ ContextAlerts: () => null }));
vi.mock('./parts/ClipboardHistory', () => ({ default: () => null, ClipboardButton: () => null }));
vi.mock('./parts/LayoutPicker', () => ({ default: () => null }));
vi.mock('./parts/tokens', () => ({ fmtResetAt: () => '', fmtTokens: () => '', fmtUntil: () => '', useProjectTokens: (project?: string, sessionId?: string) => { h.tokens.push([project, sessionId]); return null; } }));
vi.mock('../lib/api', () => ({ api: vi.fn(async () => ({})) }));

// jsdom has no matchMedia (the shell asks whether it runs as an installed app).
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

const { default: Shell } = await import('./Shell');
const { useApp } = await import('../store/app');
const { go } = await import('./nav');
const { chipTokensQuery } = await import('./Shell');
const { useWorkbook } = await import('./workbook');
import type { SessionView } from '../lib/types';

const CLAUDE_ID = '0b6c3c1e-1f0a-4c1e-9f7a-1a2b3c4d5e6f';
const sess = (id: string, extra: Partial<SessionView> = {}): SessionView => ({
  id, project: 'test', cwd: '/srv/www/test', status: 'idle', since: 1, activity: '',
  subagents: [], tasks: [], startedAt: 1, lastEventAt: Date.now(), source: 'codeworks', ...extra,
});
const openSheetOf = (sessionId: string, cwd: string) => useWorkbook.setState({ sheets: [{ sessionId, cwd, layout: { windows: [] } }], active: sessionId } as never);
const lastAsked = () => h.tokens[h.tokens.length - 1];

beforeEach(() => {
  h.opened.length = 0;
  h.tokens.length = 0;
  go({ page: 'activity' });
});
afterEach(() => { cleanup(); useApp.setState({ sessions: [] }); useWorkbook.setState({ sheets: [], active: null } as never); });

describe('chipTokensQuery: what the top bar\'s token chip asks /api/tokens for', () => {
  it('a Claude session id goes along, on this server and on a box', () => {
    expect(chipTokensQuery({ sessionId: CLAUDE_ID, cwd: '/srv/www/test' }, sess(CLAUDE_ID))).toEqual({ project: '/srv/www/test', sessionId: CLAUDE_ID });
    expect(chipTokensQuery({ sessionId: CLAUDE_ID, cwd: '/p' }, sess(CLAUDE_ID, { host: 'lab' }))).toEqual({ project: '/p', sessionId: CLAUDE_ID });
  });

  it('any other id (a session still starting) never goes along; this server still gets its project totals as before', () => {
    expect(chipTokensQuery({ sessionId: 'pending-1', cwd: '/srv/www/test' }, undefined)).toEqual({ project: '/srv/www/test', sessionId: undefined });
    expect(chipTokensQuery({ sessionId: 'cw-test-1', cwd: '/srv/www/test' }, sess('cw-test-1'))).toEqual({ project: '/srv/www/test', sessionId: undefined });
  });

  it('a box session without a Claude session id is not asked about at all (its folder is a path on the box)', () => {
    expect(chipTokensQuery({ sessionId: 'pending-1', cwd: '/p' }, sess('pending-1', { host: 'lab' }))).toEqual({});
    expect(chipTokensQuery({ sessionId: 'pending-1', cwd: 'lab:p' }, undefined)).toEqual({});
  });

  it('no open worksheet: nothing asked', () => {
    expect(chipTokensQuery(undefined, undefined)).toEqual({});
  });
});

describe.skipIf(!reactDevBuild)('the token chip in the top bar', () => {
  it('asks with the open box session\'s Claude id, and asks nothing for a box session still starting', () => {
    useApp.setState({ sessions: [sess(CLAUDE_ID, { host: 'lab', tmux: 'cw-p-1', cwd: '/p' }), sess('pending-2', { host: 'lab', tmux: 'cw-p-2', cwd: '/p' })] });
    openSheetOf(CLAUDE_ID, '/p');
    render(createElement(Shell));
    expect(lastAsked()).toEqual(['/p', CLAUDE_ID]);
    act(() => openSheetOf('pending-2', '/p'));
    expect(lastAsked()).toEqual([undefined, undefined]);
  });
});
