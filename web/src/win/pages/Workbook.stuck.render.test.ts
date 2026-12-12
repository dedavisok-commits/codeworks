import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, within, act } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet } from '../workbook';

// A worksheet tab whose session may be stuck (server/src/services/stuck.ts): a small mark after its name, in the tab's
// own text colour, and the tab's classes (the owner's colours, win.css › .cw-tab) exactly as they would be without it.
// Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.stuck.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async () => ({})) };
});
vi.mock('../views', async () => {
  const { createElement: h } = await import('react');
  return { ViewBody: (p: { kind: string }) => h('div', { 'data-testid': `body-${p.kind}` }, p.kind) };
});
vi.mock('../Shell', () => ({ sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/ContextGauge', () => ({ TabGauge: () => null }));
vi.mock('../parts/messageBox', () => ({ insertIntoMessageBox: async () => true }));

const { default: Workbook } = await import('./Workbook');
const { useWorkbook, flushSaves } = await import('../workbook');
const { useApp } = await import('../../store/app');
const { useNav } = await import('../nav');
const { reloadSeen } = await import('../parts/unseen');

const session = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'working', since: 100, activity: 'Editing a file', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 100, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const LAYOUT: Layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'wc', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (id: string): Sheet => ({ sessionId: id, tmux: `cw-${id}`, cwd: '/srv/www/test', layout: LAYOUT });
const tab = (name: string) => screen.getAllByTestId('sheet-tab').find((t) => t.textContent?.startsWith(name)) as HTMLElement;
const mark = (name: string) => within(tab(name)).queryByTestId('sheet-stuck');
const QUIET = { kind: 'quiet' as const, text: 'Nothing from Claude for 15 min, and no command running', since: 100, key: 'quiet:100' };

beforeEach(() => {
  localStorage.clear(); reloadSeen();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [session('alpha'), session('beta')], settings: {} as never, stuck: null });
  useWorkbook.setState({ sheets: [sheet('alpha'), sheet('beta')], active: 'alpha' });
  useNav.setState({ route: { page: 'sessions' } });
});
afterEach(() => { flushSaves(); cleanup(); vi.unstubAllGlobals(); localStorage.clear(); reloadSeen(); useApp.setState({ stuck: null }); });

describe.skipIf(!reactDevBuild)('a tab whose session may be stuck', () => {
  it('gets the mark, on the tab in front and on another; its classes stay exactly as they were', () => {
    render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));
    const before = { alpha: tab('alpha').className, beta: tab('beta').className };
    expect(mark('alpha')).toBeNull();
    act(() => useApp.setState({ stuck: { at: 1, sessions: { alpha: [QUIET], beta: [QUIET] } } }));
    expect(mark('alpha')?.getAttribute('aria-label')).toBe(`May be stuck: ${QUIET.text}`);
    expect(mark('beta')).not.toBeNull();
    expect(tab('alpha').className).toBe(before.alpha);
    expect(tab('beta').className).toBe(before.beta);
    expect(tab('beta').getAttribute('data-needs')).toBeNull();
    act(() => useApp.setState({ stuck: { at: 2, sessions: {} } }));
    expect(mark('alpha')).toBeNull();
    expect(mark('beta')).toBeNull();
  });
});
