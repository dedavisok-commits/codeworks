import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';

// The Pull request strip on the screens: the line and buttons in the Changes window, the chip on a tab and in a Home row.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/pull-requests/pull-requests.render.test.ts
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
  useFeatures: () => [{ id: 'pull-requests', title: 'Pull request strip', description: '', group: 'eng', edition: 'both', on: hoisted.on, switchable: true }],
  useFeatureOn: () => hoisted.on,
  featureOnNow: () => hoisted.on,
  refreshFeatures: async () => undefined,
}));

const { default: PrBanner } = await import('./PrBanner');
const { TabChip } = await import('./PrChip');
const { Slot } = await import('../Slot');
const { chipText } = await import('./types');

const session = { id: 'S1', tmux: 'cw-test-1', name: 'alpha', project: 'test', cwd: '/work/lab', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks' } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);
const state = (o: Record<string, unknown> = {}) => ({
  project: '/work/lab', name: 'lab', status: 'ok', branch: 'feat/cart', repo: 'o/r',
  pr: { number: 12, title: 'Add the cart', url: 'https://github.com/o/r/pull/12', state: 'OPEN', isDraft: false, reviewDecision: 'REVIEW_REQUIRED' },
  counts: { passing: 2, failing: 1, pending: 0 }, failing: [{ name: 'test', workflow: 'CI', link: 'https://github.com/o/r/actions/runs/1' }],
  line: 'PR #12 · 1 check failing · review needed', at: 1, ...o,
});

beforeEach(() => { hoisted.on = true; calls.length = 0; vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { vi.unstubAllGlobals(); cleanup(); });

describe('the chip text', () => {
  it('is short, and empty without a pull request', () => {
    expect(chipText(state() as never)).toBe('#12 ✗');
    expect(chipText(state({ counts: { passing: 3, failing: 0, pending: 0 } }) as never)).toBe('#12 ✓');
    expect(chipText(state({ counts: { passing: 1, failing: 0, pending: 1 } }) as never)).toBe('#12 …');
    expect(chipText(state({ pr: { ...state().pr, state: 'MERGED' } }) as never)).toBe('#12 merged');
    expect(chipText(state({ status: 'no-pr', pr: null }) as never)).toBe('');
  });
});

describe.skipIf(!reactDevBuild)('Pull request strip › the Changes window', () => {
  const props = { cwd: '/work/lab', session };
  it('off for the project: only the switch, and turning it on is a request to the server', async () => {
    handler = (p) => (p.startsWith('/api/pull-requests?') ? { enabled: false, state: null } : p === '/api/pull-requests/all' ? { projects: [] } : { enabled: true });
    render(wrap(createElement(PrBanner, props as never)));
    const sw = await screen.findByRole('switch', { name: /Watch this project/ });
    expect(screen.queryByTestId('pr-line')).toBeNull();
    fireEvent.click(sw);
    await waitFor(() => expect(calls.find((c) => c.path === '/api/pull-requests/watch')!.body).toEqual({ project: '/work/lab', on: true }));
  });
  it('shows the line and the fix buttons, and Fix failing checks lines a job up for this session', async () => {
    handler = (p) => (p.startsWith('/api/pull-requests?') ? { enabled: true, state: state() } : { ok: true });
    render(wrap(createElement(PrBanner, props as never)));
    expect((await screen.findByTestId('pr-line')).textContent).toContain('PR #12 · 1 check failing · review needed');
    fireEvent.click(screen.getByRole('button', { name: 'Fix failing checks' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/pull-requests/fix')!.body).toEqual({ project: '/work/lab', session: 'S1', what: 'checks' }));
    expect(await screen.findByText(/Up next list: fix the failing checks/)).toBeTruthy();
  });
  it('Fix failing checks is off while nothing fails', async () => {
    handler = (p) => (p.startsWith('/api/pull-requests?') ? { enabled: true, state: state({ counts: { passing: 3, failing: 0, pending: 0 }, failing: [] }) } : {});
    render(wrap(createElement(PrBanner, props as never)));
    await screen.findByTestId('pr-line');
    expect((screen.getByRole('button', { name: 'Fix failing checks' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('Open pull request shows the exact commands first and lines up only after Line it up', async () => {
    handler = (p) => {
      if (p.startsWith('/api/pull-requests?')) return { enabled: true, state: state({ status: 'no-pr', pr: null, line: 'No pull request for this branch yet.', counts: { passing: 0, failing: 0, pending: 0 }, failing: [] }) };
      if (p.startsWith('/api/pull-requests/open-plan')) return { branch: 'feat/cart', repo: 'o/r', commands: ['git push -u origin feat/cart', 'gh pr create --repo o/r --head feat/cart --fill'] };
      return { ok: true };
    };
    render(wrap(createElement(PrBanner, props as never)));
    fireEvent.click(await screen.findByRole('button', { name: 'Open pull request' }));
    expect((await screen.findByTestId('pr-plan')).textContent).toContain('gh pr create --repo o/r --head feat/cart --fill');
    expect(calls.find((c) => c.path === '/api/pull-requests/open')).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Line it up' }));
    // The plan's own branch and repository go with it, so the server refuses if they are no longer the project's.
    await waitFor(() => expect(calls.find((c) => c.path === '/api/pull-requests/open')!.body).toEqual({ project: '/work/lab', session: 'S1', branch: 'feat/cart', repo: 'o/r' }));
  });
  it('another project picked in the Changes window: the old project\'s plan goes, and a late answer for it is not shown', async () => {
    const noPr = (project: string) => state({ project, status: 'no-pr', pr: null, line: 'No pull request for this branch yet.', counts: { passing: 0, failing: 0, pending: 0 }, failing: [] });
    let releaseA: () => void = () => undefined;
    handler = (p) => {
      if (p.startsWith('/api/pull-requests?') && p.includes(encodeURIComponent('/work/a'))) return { enabled: true, state: noPr('/work/a') };
      if (p.startsWith('/api/pull-requests?')) return { enabled: true, state: noPr('/work/lab') };
      if (p.startsWith('/api/pull-requests/open-plan')) return { branch: 'featA', repo: 'ownerA/a', commands: ['git push -u origin featA', 'gh pr create --repo ownerA/a --head featA --fill'] };
      return { ok: true };
    };
    const view = render(wrap(createElement(PrBanner, { cwd: '/work/a', session } as never)));
    fireEvent.click(await screen.findByRole('button', { name: 'Open pull request' }));
    expect((await screen.findByTestId('pr-plan')).textContent).toContain('ownerA/a');
    view.rerender(wrap(createElement(PrBanner, props as never)));
    expect(screen.queryByTestId('pr-plan')).toBeNull();
    // A slow answer for the old project that lands after the new one's is dropped.
    handler = (p) => {
      if (p.startsWith('/api/pull-requests?') && p.includes(encodeURIComponent('/work/a'))) return new Promise((r) => { releaseA = () => r({ enabled: true, state: state({ project: '/work/a', line: 'PR #77 · from a' }) }); });
      if (p.startsWith('/api/pull-requests?')) return { enabled: true, state: state() };
      return { ok: true };
    };
    view.rerender(wrap(createElement(PrBanner, { cwd: '/work/a', session } as never)));
    view.rerender(wrap(createElement(PrBanner, props as never)));
    await waitFor(() => expect(screen.getByTestId('pr-line').textContent).toContain('PR #12'));
    releaseA();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId('pr-line').textContent).toContain('PR #12');
  });
  it('moving to a folder the strip refuses clears the last project\'s switch, line, buttons and command plan', async () => {
    handler = (p) => {
      if (p.startsWith('/api/pull-requests?project=%2Fwork%2Fcopy')) throw new Error('That folder isn\'t a project folder.');
      if (p.startsWith('/api/pull-requests?')) return { enabled: true, state: state({ status: 'no-pr', pr: null, line: 'No pull request for this branch yet.', counts: { passing: 0, failing: 0, pending: 0 }, failing: [] }) };
      if (p.startsWith('/api/pull-requests/open-plan')) return { commands: ['git push -u origin feat/cart'] };
      return {};
    };
    const view = render(wrap(createElement(PrBanner, props as never)));
    fireEvent.click(await screen.findByRole('button', { name: 'Open pull request' }));
    await screen.findByTestId('pr-plan');
    view.rerender(wrap(createElement(PrBanner, { ...props, cwd: '/work/copy' } as never)));
    await waitFor(() => expect(calls.some((c) => c.path.includes('%2Fwork%2Fcopy'))).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('pr-line')).toBeNull());
    expect(screen.queryByTestId('pr-plan')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open pull request' })).toBeNull();
    expect((screen.getByRole('switch', { name: /Watch this project/ }) as HTMLInputElement).checked).toBe(false);
  });
  it('shows the server\'s reason, and survives a partial answer', async () => {
    handler = (p) => { if (p.endsWith('/refresh')) throw new Error('GitHub did not answer.'); return p.startsWith('/api/pull-requests?') ? { enabled: true, state: state() } : {}; };
    render(wrap(createElement(PrBanner, props as never)));
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText(/GitHub did not answer/)).toBeTruthy();
    cleanup();
    handler = () => ({});
    render(wrap(createElement(PrBanner, props as never)));
    expect(await screen.findByRole('switch', { name: /Watch this project/ })).toBeTruthy();
  });
});

describe.skipIf(!reactDevBuild)('Pull request strip › chips and the switch', () => {
  it('a chip on a tab for a session inside a watched project, and none outside', async () => {
    handler = (p) => (p === '/api/pull-requests/all' ? { projects: [state()] } : {});
    render(wrap(createElement(TabChip, { session } as never)));
    expect((await screen.findByTestId('pr-chip')).textContent).toBe('#12 ✗');
    cleanup();
    render(wrap(createElement(TabChip, { session: { ...session, cwd: '/elsewhere' } } as never)));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(screen.queryByTestId('pr-chip')).toBeNull();
  });
  it('draws in the Changes slot while on, and nothing (and no request) while off', async () => {
    handler = (p) => (p.startsWith('/api/pull-requests?') ? { enabled: false, state: null } : {});
    render(wrap(createElement(Slot, { name: 'changes.banner', props: { cwd: '/work/lab', session } })));
    expect(screen.getByTestId('pr-banner')).toBeTruthy();
    cleanup(); calls.length = 0;
    hoisted.on = false;
    render(wrap(createElement(Slot, { name: 'changes.banner', props: { cwd: '/work/lab', session } })));
    expect(screen.queryByTestId('pr-banner')).toBeNull();
    expect(calls).toEqual([]);
  });
});
