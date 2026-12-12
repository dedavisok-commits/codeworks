import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Explain it back on the screens: the "Explain my work" button in the Changes window and the Interview window in its
// explain mode (a quiz: no "you decide", no Change, no Send to planning, a report instead of a spec).
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/explain-it-back/explain.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
let handler: (p: string, body?: Record<string, unknown>) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts.body); }) };
});
const openSheet = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../win/parts/actions', async (orig) => ({ ...(await orig<typeof import('../../win/parts/actions')>()), openSheet }));

const hoisted = vi.hoisted(() => ({ on: true }));
vi.mock('../all', async () => {
  const { feature } = await import('./index');
  return { WEB_FEATURES: [feature], WEB_FEATURE_PROBLEMS: [] };
});
vi.mock('../state', () => ({
  useFeatures: () => [{ id: 'explain-it-back', title: 'Explain it back', description: '', group: 'edu', edition: 'both', on: hoisted.on, switchable: false }],
  useFeatureOn: () => hoisted.on,
  featureOnNow: () => hoisted.on,
  refreshFeatures: async () => undefined,
}));

const { default: ExplainBanner } = await import('./ExplainBanner');
const { Slot } = await import('../Slot');
const { default: InterviewView } = await import('../../win/parts/Interview');

const session = {
  id: 'S1', tmux: 'cw-test-1', project: 'test', cwd: '/work/lab', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks',
  interview: { idea: 'Explain my work: your last 3 commits', spec: '/work/lab/.codeworks/explain/ab.md', mode: 'explain' },
} as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const state = (over: Record<string, unknown> = {}) => ({
  idea: 'Explain my work: your last 3 commits', mode: 'explain', specPath: '.codeworks/explain/ab.md', spec: null, specAt: null, finished: false,
  questions: [{ id: 't1:0', question: 'Why a Map in addItem()?', header: '1 of ~6', options: [{ label: 'Fast lookup' }, { label: 'Order' }], answer: 'Fast lookup' }],
  progress: { n: 2, total: 6 }, decideLabel: null, planPrompt: 'Plan the build', planned: false, ...over,
});

beforeEach(() => { hoisted.on = true; calls.length = 0; openSheet.mockClear(); vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Explain it back › the button in the Changes window', () => {
  const props = { cwd: '/work/lab', session };
  it('says what it costs before it starts, and starts with the uncommitted changes by default', async () => {
    handler = (p) => (p.endsWith('/limits') ? { maxDiffKb: 60 } : { tmux: 'cw-test-2', sessionId: 'S2' });
    render(wrap(createElement(ExplainBanner, props as never)));
    fireEvent.click(screen.getByRole('button', { name: 'Explain my work' }));
    await waitFor(() => expect(screen.getByTestId('explain-cost').textContent).toMatch(/up to 60 KB/));
    expect(screen.getByTestId('explain-cost').textContent).toMatch(/your own Claude usage/);
    expect(screen.getByTestId('explain-cost').textContent).toMatch(/no score/);
    fireEvent.click(screen.getByRole('button', { name: 'Start the questions' }));
    await waitFor(() => expect(openSheet).toHaveBeenCalledWith({ sessionId: 'S2', tmux: 'cw-test-2', cwd: '/work/lab', interview: true }));
    expect(calls.find((c) => c.path === '/api/explain-it-back/start')!.body).toEqual({ project: '/work/lab', range: 'uncommitted' });
  });

  it('can ask about the last few commits, and shows the server\'s reason when it cannot start', async () => {
    handler = (p) => { if (p.endsWith('/start')) throw new Error('This project has no git history to ask about yet. Make a commit first.'); return { maxDiffKb: 60 }; };
    render(wrap(createElement(ExplainBanner, props as never)));
    fireEvent.click(screen.getByRole('button', { name: 'Explain my work' }));
    fireEvent.click(screen.getByRole('radio', { name: 'My last commits' }));
    fireEvent.change(screen.getByLabelText('How many commits'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start the questions' }));
    expect(await screen.findByText(/no git history/)).toBeTruthy();
    expect(calls.find((c) => c.path === '/api/explain-it-back/start')!.body).toEqual({ project: '/work/lab', range: 'commits', commits: 5 });
    expect(openSheet).not.toHaveBeenCalled();
  });
});

describe.skipIf(!reactDevBuild)('Explain it back › the switch', () => {
  it('draws its button in the Changes window slot while on, and nothing at all while off', () => {
    const slot = () => createElement(Slot, { name: 'changes.banner', props: { cwd: '/work/lab', session } });
    render(wrap(slot()));
    expect(screen.getByTestId('explain-banner')).toBeTruthy();
    expect(screen.getByRole('group', { name: /Explain my work.*from Explain it back/ })).toBeTruthy();
    cleanup();
    hoisted.on = false;
    render(wrap(slot()));
    expect(screen.queryByTestId('explain-banner')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Explain my work' })).toBeNull();
    expect(calls).toEqual([]); // and it asked the server for nothing
  });
});

describe.skipIf(!reactDevBuild)('Explain it back › the Interview window in explain mode', () => {
  it('is a quiz: its own heading, no Change button, no decide button, and the report waits on the right', async () => {
    handler = (p) => (p.startsWith('/api/interviews/') ? state() : { ok: true });
    render(wrap(createElement(InterviewView, { session })));
    expect(await screen.findByText('Explain my work')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('interview-answered').textContent).toContain('Fast lookup'));
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
    expect(screen.queryByTestId('decide-for-me')).toBeNull();
    expect(screen.getByText('Your report appears here when the questions are done.')).toBeTruthy();
  });

  it('finished: the report is ready, with no Send to planning and no export', async () => {
    handler = (p) => (p.startsWith('/api/interviews/') ? state({ finished: true, spec: '# Explain my work\nStatus: finished\n\nFine.\n' }) : { ok: true });
    render(wrap(createElement(InterviewView, { session })));
    expect(await screen.findByText('Your report is ready')).toBeTruthy();
    expect(screen.getByTestId('interview-finished').textContent).toMatch(/practice, not a grade/);
    expect(screen.queryByRole('button', { name: /planning/ })).toBeNull();
    expect(screen.queryByTestId('iv-export')).toBeNull();
  });
});
