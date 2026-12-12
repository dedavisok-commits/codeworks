import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { Layout, Sheet } from '../workbook';

// A worksheet tab's tooltip carries the session's status line (the feature "One honest status line for every session",
// parts/statusLine.ts): real times and its checklist step. The tab's colours stay as they are (the owner's tab colour rule).
// Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Workbook.statusLine.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const STEP = { n: 2, total: 5, done: 1, text: 'Write the tests', etaMinutes: 40, etaHow: 'at the recent pace' };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => (p === '/api/todo/steps' ? { now: 1, steps: { beta: STEP } } : {})) };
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
const { useSteps } = await import('../parts/statusLine');

const MIN = 60_000;
const session = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'working', since: Date.now() - 30 * MIN, activity: 'Editing a file', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: Date.now(), source: 'codeworks', ...extra,
}) as unknown as SessionView;
const LAYOUT: Layout = { cols: [{ id: 'c1', size: 100, windows: [{ id: 'wc', view: 'conversation', size: 100, scale: 1 }] }] };
const sheet = (id: string): Sheet => ({ sessionId: id, tmux: `cw-${id}`, cwd: '/srv/www/test', layout: LAYOUT });
const tab = (name: string) => screen.getAllByTestId('sheet-tab').find((t) => t.textContent?.startsWith(name)) as HTMLElement;
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Workbook)));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({
    sessions: [
      session('alpha'),
      session('beta', { running: { summary: 'Running: npm test', at: Date.now() - 6 * MIN } }),
    ],
    settings: {} as never,
  });
  useWorkbook.setState({ sheets: [sheet('alpha'), sheet('beta')], active: 'alpha' });
  useNav.setState({ route: { page: 'sessions' } });
});
afterEach(() => { flushSaves(); cleanup(); vi.unstubAllGlobals(); useSteps.setState({ steps: {} }); });

describe.skipIf(!reactDevBuild)("a worksheet tab's tooltip", () => {
  it('says what the session is doing with its real time, and its step with the work left', async () => {
    show();
    await waitFor(() => expect(useSteps.getState().steps.beta).toBeTruthy());
    fireEvent.mouseEnter(tab('beta'));
    fireEvent.focus(tab('beta'));
    await waitFor(() => expect(document.body.textContent).toContain('Running: npm test · 6 min · Step 2 of 5 · about 40 min left (at the recent pace) · double-click to rename'));
  });

  it('a session working between tool calls says how long it has worked', async () => {
    show();
    fireEvent.mouseEnter(tab('alpha'));
    fireEvent.focus(tab('alpha'));
    await waitFor(() => expect(document.body.textContent).toContain('Working 30 min · double-click to rename'));
    expect(document.body.textContent).not.toContain('Working: ');
  });
});
