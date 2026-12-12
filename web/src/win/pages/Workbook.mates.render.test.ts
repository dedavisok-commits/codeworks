import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet } from '../workbook';

// The worksheet's "Also here" note (the feature "Warn when two sessions work in one folder"): in the bar of worksheet
// tabs, for the session in front, while it runs. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.mates.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: string[] = [];
const MATES = {
  mates: [{ id: 'other', tmux: 'cw-test-3', project: 'test', cwd: '/srv/www/test', status: 'working', activity: '', lastEventAt: 1, outside: false, files: [], fileCount: 0 }],
  mine: [], mineCount: 0, both: [],
};
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => { calls.push(p); return p.endsWith('/mates') ? MATES : {}; }) };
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

const session = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'idle', since: 0, activity: 'Waiting', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const LAYOUT: Layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'wc', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (id: string): Sheet => ({ sessionId: id, tmux: `cw-${id}`, cwd: '/srv/www/test', layout: LAYOUT, openedAt: 10 });
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));

beforeEach(() => {
  calls.length = 0; localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: [session('mine'), session('gone', { status: 'failed', tmux: undefined })], events: [], settings: {} as never });
});
afterEach(() => { flushSaves(); cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe.skipIf(!reactDevBuild)("the worksheet's Also here note", () => {
  it('shows in the bar of worksheet tabs for the session in front', async () => {
    useWorkbook.setState({ sheets: [sheet('mine'), sheet('gone')], active: 'mine' });
    show();
    const footer = screen.getByRole('contentinfo', { name: 'Open sessions' });
    expect((await within(footer).findByTestId('also-here')).textContent).toBe('Also here: cw-test-3');
    expect(calls).toContain('/api/sessions/mine/mates');
  });

  it("isn't asked for, or shown, for a session that has stopped", async () => {
    useWorkbook.setState({ sheets: [sheet('mine'), sheet('gone')], active: 'gone' });
    show();
    await waitFor(() => expect(screen.getByText('Claude stopped unexpectedly')).toBeTruthy());
    expect(screen.queryByTestId('also-here')).toBeNull();
    expect(calls.some((c) => c.endsWith('/mates'))).toBe(false);
  });
});
