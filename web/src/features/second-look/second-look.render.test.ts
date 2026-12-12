import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// Second look on the screens: the button and findings in the Changes window, and the mark on a reviewer's tab.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/second-look/second-look.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
let handler: (p: string, body?: Record<string, unknown>) => unknown = () => ({});
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return { ...real, api: vi.fn(async (p: string, opts: { body?: Record<string, unknown> } = {}) => { calls.push({ path: p, ...opts }); return handler(p, opts.body); }) };
});
const hoisted = vi.hoisted(() => ({ on: true }));
vi.mock('../all', async () => {
  const { feature } = await import('./index');
  return { WEB_FEATURES: [feature], WEB_FEATURE_PROBLEMS: [] };
});
vi.mock('../state', () => ({
  useFeatures: () => [{ id: 'second-look', title: 'Second look', description: '', group: 'eng', edition: 'both', on: hoisted.on, switchable: true }],
  useFeatureOn: () => hoisted.on,
  featureOnNow: () => hoisted.on,
  refreshFeatures: async () => undefined,
}));

const { default: SecondLookBanner } = await import('./SecondLookBanner');
const { default: ReviewerTag } = await import('./ReviewerTag');
const { Slot } = await import('../Slot');

const session = { id: 'S1', tmux: 'cw-test-1', name: 'alpha', project: 'test', cwd: '/work/lab', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const finding = (o = {}) => ({ file: 'src/a.ts', line: 12, severity: 'high', category: 'bug', summary: 'Divides by zero', scenario: 'An empty cart crashes.', state: 'open', ...o });
const review = (o = {}) => ({ id: 'ab12cd34', status: 'reported', covers: 'your uncommitted changes: 2 files changed', commit: 'a'.repeat(40), session: 'S1', startedAt: 1, reportedAt: 2, summary: 'One problem.', capped: false, canSend: true, endedWithoutReport: false, findings: [finding()], ...o });

beforeEach(() => { hoisted.on = true; calls.length = 0; vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe.skipIf(!reactDevBuild)('Second look › the Changes window', () => {
  const props = { cwd: '/work/lab', session };
  it('says what is sent and what it costs before anything starts, then starts with the session and range', async () => {
    handler = (p) => (p.startsWith('/api/second-look/reviews') ? { reviews: [] } : p.endsWith('/limits') ? { maxDiffKb: 60 } : { tmux: 'cw-test-2', sessionId: 'S2', review: 'ab12cd34' });
    render(wrap(createElement(SecondLookBanner, props as never)));
    fireEvent.click(screen.getByRole('button', { name: 'Second look' }));
    await waitFor(() => expect(screen.getByTestId('second-look-cost').textContent).toMatch(/up to 60 KB/));
    const cost = screen.getByTestId('second-look-cost').textContent!;
    expect(cost).toMatch(/your own Claude usage/);
    expect(cost).toMatch(/no way to edit or run anything/);
    expect(cost).toMatch(/only when you press Start/);
    expect(calls.find((c) => c.path === '/api/second-look/start')).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Start the second look' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/second-look/start')).toBeTruthy());
    expect(calls.find((c) => c.path === '/api/second-look/start')!.body).toEqual({ project: '/work/lab', session: 'S1', range: 'uncommitted' });
  });

  it('names the model the server will start the reviewer on (a clean server\'s default for new sessions), never a fixed one', async () => {
    handler = (p) => (p.startsWith('/api/second-look/reviews') ? { reviews: [] } : p.endsWith('/limits') ? { maxDiffKb: 60, model: 'sonnet' } : {});
    render(wrap(createElement(SecondLookBanner, props as never)));
    fireEvent.click(screen.getByRole('button', { name: 'Second look' }));
    await waitFor(() => expect(screen.getByTestId('second-look-cost').textContent).toMatch(/up to 60 KB/));
    const cost = screen.getByTestId('second-look-cost').textContent!;
    expect(cost).toMatch(/\(Sonnet, in plan mode/);
    expect(cost).not.toMatch(/Opus/);
  });

  it('shows the reason when it cannot start', async () => {
    handler = (p) => { if (p.endsWith('/start')) throw new Error('This project has no git history to ask about yet. Make a commit first.'); return p.startsWith('/api/second-look/reviews') ? { reviews: [] } : { maxDiffKb: 60 }; };
    render(wrap(createElement(SecondLookBanner, props as never)));
    fireEvent.click(screen.getByRole('button', { name: 'Second look' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start the second look' }));
    expect(await screen.findByText(/no git history/)).toBeTruthy();
  });

  it('lists findings with Send and Dismiss, and updates the row from the answer', async () => {
    handler = (p, b) => {
      if (p.startsWith('/api/second-look/reviews')) return { reviews: [review()] };
      if (p.endsWith('/send')) return { ok: true, review: review({ findings: [finding({ state: 'sent' })] }) };
      return { ok: true, review: review({ findings: [finding({ state: 'dismissed' })] }), b };
    };
    render(wrap(createElement(SecondLookBanner, props as never)));
    expect(await screen.findByText('Divides by zero')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send finding 1 to the session' }));
    await waitFor(() => expect(screen.getByText('sent to the session')).toBeTruthy());
    expect(calls.find((c) => c.path === '/api/second-look/send')!.body).toEqual({ project: '/work/lab', id: 'ab12cd34', numbers: [1] });
    expect(screen.queryByRole('button', { name: 'Dismiss finding 1' })).toBeNull();
  });

  it('a quick double click on Send sends the finding once', async () => {
    let answer: (v: unknown) => void = () => undefined;
    handler = (p) => {
      if (p.startsWith('/api/second-look/reviews')) return { reviews: [review()] };
      if (p.endsWith('/send')) return new Promise((res) => { answer = res; });
      return { ok: true };
    };
    render(wrap(createElement(SecondLookBanner, props as never)));
    const send = await screen.findByRole('button', { name: 'Send finding 1 to the session' });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(calls.filter((c) => c.path === '/api/second-look/send').length).toBe(1);
    answer({ ok: true, review: review({ findings: [finding({ state: 'sent' })] }) });
    await waitFor(() => expect(screen.getByText('sent to the session')).toBeTruthy());
  });

  it('switching project drops the old project\'s reviews, even when the new list cannot be read', async () => {
    handler = (p) => {
      if (p.includes(encodeURIComponent('/work/other'))) throw new Error('That folder isn\'t a project folder');
      return p.startsWith('/api/second-look/reviews') ? { reviews: [review()] } : { ok: true };
    };
    const view = render(wrap(createElement(SecondLookBanner, props as never)));
    expect(await screen.findByText('Divides by zero')).toBeTruthy();
    view.rerender(wrap(createElement(SecondLookBanner, { ...props, cwd: '/work/other' } as never)));
    await waitFor(() => expect(calls.some((c) => c.path.includes(encodeURIComponent('/work/other')))).toBe(true));
    await waitFor(() => expect(screen.queryByText('Divides by zero')).toBeNull());
  });

  it('an ended-without-report review says so and can be dismissed; Send is hidden when the session is not running', async () => {
    handler = (p) => (p.startsWith('/api/second-look/reviews') ? { reviews: [review({ status: 'waiting', findings: [], endedWithoutReport: true }), review({ id: 'bb12cd34', canSend: false })] } : { ok: true });
    render(wrap(createElement(SecondLookBanner, props as never)));
    expect(await screen.findByText(/ended without a report/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send finding 1 to the session' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss finding 1' })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /Dismiss the review/ })[0]);
    await waitFor(() => expect(calls.find((c) => c.path === '/api/second-look/dismiss-review')!.body).toEqual({ project: '/work/lab', id: 'ab12cd34' }));
  });

  it('a clean result says it does not mean safe', async () => {
    handler = (p) => (p.startsWith('/api/second-look/reviews') ? { reviews: [review({ findings: [], summary: '' })] } : {});
    render(wrap(createElement(SecondLookBanner, props as never)));
    expect(await screen.findByText(/Found nothing\. That doesn.t mean it.s safe\./)).toBeTruthy();
  });

  it('survives a missing or partial answer', async () => {
    handler = () => ({});
    render(wrap(createElement(SecondLookBanner, props as never)));
    expect(await screen.findByRole('button', { name: 'Second look' })).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('Second look › the switch and the tab mark', () => {
  it('draws in the Changes slot while on, and nothing (and no request) while off', () => {
    handler = (p) => (p.startsWith('/api/second-look/reviews') ? { reviews: [] } : {});
    render(wrap(createElement(Slot, { name: 'changes.banner', props: { cwd: '/work/lab', session } })));
    expect(screen.getByTestId('second-look-banner')).toBeTruthy();
    cleanup(); calls.length = 0;
    hoisted.on = false;
    render(wrap(createElement(Slot, { name: 'changes.banner', props: { cwd: '/work/lab', session } })));
    expect(screen.queryByTestId('second-look-banner')).toBeNull();
    expect(calls).toEqual([]);
  });
  it('marks only a session CodeWorks\' records name as a reviewer, whatever any session is called', async () => {
    handler = (p) => (p.endsWith('/reviewers') ? { sessions: ['R9'] } : {});
    render(wrap(createElement(ReviewerTag, { session: { ...session, id: 'R9', name: 'alpha' } } as never)));
    expect(await screen.findByTestId('reviewer-tag')).toBeTruthy();
    cleanup();
    render(wrap(createElement(ReviewerTag, { session: { ...session, name: 'Second look: pretending' } } as never)));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/reviewers'))).toBe(true));
    expect(screen.queryByTestId('reviewer-tag')).toBeNull();
  });
});
