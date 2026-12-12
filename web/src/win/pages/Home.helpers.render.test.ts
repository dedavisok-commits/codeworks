import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, within } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Sessions a Claude session opened (server: services/helperEnd.ts): Home shows "helper of <session>" beside the name, says
// when CodeWorks closed one, and never marks the owner's own. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.helpers.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const row = (id: string, title: string, extra = {}) => ({ id, cwd: '/srv/www/test', project: 'test', title, lastActivity: 1, messageCount: 2, ...extra });
const ROWS = [row('M1', 'My own work'), row('H1', 'Helper work'), row('K1', 'Kept work'), row('C1', 'Closed work'), row('P1', 'Past helper', { helper: { of: 'cw-old-1', closedAt: 1, was: 'cw-test-9' } })];
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string) => (p.startsWith('/api/history?') ? { sessions: ROWS, projects: ['test'] } : {})) };
});
vi.mock('../parts/actions', async (orig) => ({ ...(await orig<typeof import('../parts/actions')>()), recent: async () => [], openSheet: vi.fn(async () => undefined), openOrContinue: vi.fn(async () => undefined) }));
vi.mock('../Shell', () => ({ liveSessions: (s: Array<{ status: string }>) => s.filter((x) => x.status !== 'done'), sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/InterviewDialog', () => ({ default: () => null }));
vi.mock('../parts/NewProjectDialog', () => ({ default: () => null }));
vi.mock('../parts/HandoffPicker', () => ({ default: () => null, fromHandoffPrompt: (p: string) => p }));

const { default: Home } = await import('./Home');
const { default: SessionCard } = await import('../parts/SessionCard');
const { closedHelpers, helperText, helperTitle, HelperTag } = await import('../parts/HelperTag');
const { useApp } = await import('../../store/app');

const now = Date.now();
const live = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, project: 'test', cwd: '/srv/www/test', status: 'idle', since: now, activity: 'Idle', subagents: [], tasks: [],
  startedAt: now, lastEventAt: now, source: 'codeworks', ...extra,
}) as unknown as SessionView;
const SESSIONS = [
  live('M1'),
  live('H1', { helper: { of: 'cw-webapp-1' } }),
  live('K1', { helper: { of: 'cw-webapp-1', kept: true } }),
  live('C1', { tmux: undefined, status: 'done', helper: { of: 'cw-webapp-1', closedAt: now - 60_000, was: 'cw-webapp-4' } }),
];
const fluent = (child: ReturnType<typeof createElement>) => render(createElement(FluentProvider, { theme: webLightTheme }, child));
const tableRow = (title: string) => screen.getAllByText(title).map((el) => el.closest('tr')).find(Boolean) as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({ sessions: SESSIONS, projects: [], loadProjects: async () => undefined, settings: {} as never });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('the words', () => {
  it('say who opened it, and whether it became his', () => {
    expect(helperText({ of: 'cw-webapp-1' })).toBe('helper of cw-webapp-1');
    expect(helperText({ of: 'cw-webapp-1', kept: true })).toBe('helper of cw-webapp-1, kept');
    expect(helperTitle({ of: 'x' })).toMatch(/closes it once it has finished/);
    expect(helperTitle({ of: 'x', kept: true })).toMatch(/will not close it/);
    expect(helperTitle({ of: 'x', closedAt: 1 })).toMatch(/in History/);
  });
  it('closedHelpers lists the last day, newest first', () => {
    const t = 100 * 3600_000;
    const old = live('a', { helper: { of: 'x', closedAt: t - 25 * 3600_000 } });
    const one = live('b', { helper: { of: 'x', closedAt: t - 3600_000 } });
    const two = live('c', { helper: { of: 'x', closedAt: t - 60_000 } });
    expect(closedHelpers([old, one, two, live('d')], t).map((x) => x.id)).toEqual(['c', 'b']);
  });
});

describe.skipIf(!reactDevBuild)('Home and helpers', () => {
  it('marks a helper in the Sessions list, and never a session of his', async () => {
    fluent(createElement(Home, { onNew: () => undefined }));
    await waitFor(() => expect(tableRow('Helper work')).toBeTruthy());
    expect(within(tableRow('Helper work')).getByTestId('helper-tag').textContent).toBe('helper of cw-webapp-1');
    expect(within(tableRow('Kept work')).getByTestId('helper-tag').textContent).toBe('helper of cw-webapp-1, kept');
    expect(within(tableRow('My own work')).queryByTestId('helper-tag')).toBeNull();
  });

  it('a past helper keeps its label from the history row', async () => {
    fluent(createElement(Home, { onNew: () => undefined }));
    await waitFor(() => expect(tableRow('Past helper')).toBeTruthy());
    expect(within(tableRow('Past helper')).getByTestId('helper-tag').textContent).toBe('helper of cw-old-1');
    expect(within(tableRow('Past helper')).getByTestId('row-ended').textContent).toBe('Ended · closed when done');
  });

  it('says which helpers it closed, on the page, without a pop-up', async () => {
    fluent(createElement(Home, { onNew: () => undefined }));
    await waitFor(() => expect(tableRow('Closed work')).toBeTruthy());
    expect(screen.getByTestId('helpers-closed').textContent).toContain('(1): cw-webapp-4');
    expect(within(tableRow('Closed work')).getByTestId('row-ended').textContent).toBe('Ended · closed when done');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // jsdom has no layout, so what kept Open and End in view is what is checked: a table wider than its card at tablet width
  // (2026-10-31) pushed them past the edge with the name still fine.
  it('pins the actions to the right edge of the table, header too, opaque, whatever the width', async () => {
    fluent(createElement(Home, { onNew: () => undefined }));
    await waitFor(() => expect(tableRow('Helper work')).toBeTruthy());
    const cell = within(tableRow('Helper work')).getByTestId('row-actions');
    expect(within(cell).getByRole('button', { name: 'Open' })).toBeTruthy();
    expect(within(cell).getByRole('button', { name: 'End' })).toBeTruthy();
    expect(within(tableRow('Past helper')).getByTestId('row-actions').textContent).toContain('Resume');
    for (const el of [cell, screen.getByTestId('actions-head')]) {
      const css = getComputedStyle(el);
      expect(css.position).toBe('sticky');
      expect(css.right).toBe('0px');
      expect(css.background).toContain('--cw-row-bg'); // opaque, following the row
      expect(Number(css.zIndex)).toBeGreaterThan(0);
    }
    const last = cell.parentElement!.lastElementChild;
    expect(last).toBe(cell); // it must stay the last column, or sticky right has nothing to hold it to
  });

  it('marks it in Needs you too', async () => {
    useApp.setState({ sessions: [live('Q1', { status: 'needs_input', helper: { of: 'cw-webapp-1' }, needs: { kind: 'x', message: 'Which one?', at: now } })] });
    fluent(createElement(Home, { onNew: () => undefined }));
    const line = await screen.findByTestId('needs-line');
    expect(within(line.parentElement as HTMLElement).getByTestId('helper-tag').textContent).toBe('helper of cw-webapp-1');
  });

  it('marks it in Running now and on a session card', async () => {
    fluent(createElement(Home, { onNew: () => undefined }));
    await waitFor(() => expect(screen.getAllByTestId('running-line').length).toBeGreaterThan(0));
    const rows = screen.getAllByTestId('running-line').map((l) => l.closest('button') as HTMLElement);
    const helperRow = rows.find((r) => r.textContent?.startsWith('H1'))!;
    const mineRow = rows.find((r) => r.textContent?.startsWith('M1'))!;
    expect(within(helperRow).getByTestId('helper-tag').textContent).toBe('helper of cw-webapp-1');
    expect(within(mineRow).queryByTestId('helper-tag')).toBeNull();
    cleanup();
    fluent(createElement(SessionCard, { s: live('H1', { helper: { of: 'cw-webapp-1' } }) }));
    expect(screen.getByTestId('helper-tag').textContent).toBe('helper of cw-webapp-1');
  });

  it("the tab's short form says helper until it is his, and the label can't widen its row", () => {
    fluent(createElement(HelperTag, { helper: { of: 'cw-webapp-1' }, plain: true }));
    expect(screen.getByTestId('helper-tag').textContent).toBe('· helper');
    cleanup();
    fluent(createElement(HelperTag, { helper: { of: 'cw-webapp-1', kept: true }, plain: true }));
    expect(screen.queryByTestId('helper-tag')).toBeNull();
    cleanup();
    fluent(createElement(HelperTag, { helper: { of: 'a-very-long-project-name-that-goes-on-1' } }));
    const tag = screen.getByTestId('helper-tag');
    expect(tag.style.maxWidth).toBe('100%');
    expect(tag.style.textOverflow).toBe('ellipsis');
  });
});
