import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, within, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Home's Needs you and Running now with each session's status line (the feature "One honest status line for every
// session", parts/statusLine.ts): real times, and the checklist step from GET /api/todo/steps. Invented stand-ins only.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/win/pages/Home.statusLine.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const STEP = { n: 3, total: 7, done: 2, text: 'Add the route', etaMinutes: 25, etaHow: "by Claude's estimates" };
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real, api: vi.fn(async (p: string) => (p.startsWith('/api/history?') ? { sessions: [], projects: [] } : p === '/api/todo/steps' ? { now: 1, steps: { busy: STEP } } : {})),
  };
});
vi.mock('../parts/actions', async (orig) => ({ ...(await orig<typeof import('../parts/actions')>()), recent: async () => [], openSheet: vi.fn(async () => undefined), openOrContinue: vi.fn(async () => undefined) }));
vi.mock('../Shell', () => ({ liveSessions: (s: Array<{ status: string }>) => s.filter((x) => x.status !== 'done'), sessionLabel: (s: { name?: string; id: string }) => s.name ?? s.id }));
vi.mock('../parts/InterviewDialog', () => ({ default: () => null }));
vi.mock('../parts/NewProjectDialog', () => ({ default: () => null }));
vi.mock('../parts/HandoffPicker', () => ({ default: () => null, fromHandoffPrompt: (p: string) => p }));
vi.mock('../parts/Approval', () => ({ default: () => null }));

const { default: Home } = await import('./Home');
const { useApp } = await import('../../store/app');
const { useSteps } = await import('../parts/statusLine');

const MIN = 60_000;
const live = (id: string, extra: Partial<SessionView> = {}) => ({
  id, tmux: `cw-${id}`, name: id, project: 'test', cwd: '/srv/www/test', status: 'working', since: Date.now() - 20 * MIN, activity: 'Editing a file', subagents: [], tasks: [],
  startedAt: 0, lastEventAt: Date.now(), source: 'codeworks', ...extra,
}) as unknown as SessionView;
const card = (name: string) => Array.from(screen.getByText('Running now').parentElement!.querySelectorAll('button'))
  .find((b) => b.textContent?.startsWith(name)) as HTMLElement;
const needsCard = () => screen.getByText('Needs you', { selector: 'span' }).closest('div')!.parentElement as HTMLElement;
const show = () => render(createElement(FluentProvider, { theme: webLightTheme }, createElement(Home, { onNew: () => undefined })));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  useApp.setState({
    sessions: [
      live('busy', { running: { summary: 'Running: npm test', at: Date.now() - 6 * MIN } }),
      live('asking', { status: 'needs_input', needs: { kind: 'notification', message: 'Claude needs your input', at: Date.now() - 130 * MIN }, running: { summary: 'Using AskUserQuestion', at: Date.now() - 131 * MIN, question: 'Which layout?' } }),
    ],
    projects: [], loadProjects: async () => undefined, settings: {} as never,
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useSteps.setState({ steps: {} }); });

describe.skipIf(!reactDevBuild)('Home: status lines', () => {
  it('Running now: what each session is doing with its real time, and its step on a line of its own', async () => {
    show();
    expect(within(card('busy')).getByTestId('running-line').textContent).toBe('Running: npm test · 6 min');
    await waitFor(() => expect(within(card('busy')).getByTestId('running-step').textContent).toBe("Step 3 of 7 · about 25 min left (by Claude's estimates)"));
    // The tooltip has the whole line.
    expect(within(card('busy')).getByTestId('running-line').getAttribute('title')).toBe("Running: npm test · 6 min · Step 3 of 7 · about 25 min left (by Claude's estimates)");
    expect(within(card('asking')).getByTestId('running-line').textContent).toBe('Waiting for your answer 2 h 10 min: Which layout?');
    expect(within(card('asking')).queryByTestId('running-step')).toBeNull(); // no list for it
  });

  it('Needs you: each waiting session says how long it has waited and for what', () => {
    show();
    const lines = within(needsCard()).getAllByTestId('needs-line').map((x) => x.textContent);
    expect(lines).toEqual(['Waiting for your answer 2 h 10 min: Which layout?']);
  });
});
