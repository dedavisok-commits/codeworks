import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { SessionView } from '../../lib/types';
import { feature } from './index';
import BakeOffWindow, { type BakeOffView } from './BakeOffWindow';

// The Bake-off window, drawn: the cost shown before Start (Start sends its token), the lanes side by side with the judge's
// result, Land asking first, and nothing breaking on a partial answer.
//   cd web && NODE_ENV=test npx vitest run src/features/bake-off

const P = '/srv/p/demo';
const session = { id: 'S0', tmux: 'cw-demo-1', cwd: P } as unknown as SessionView;
const run = (): BakeOffView => ({ id: 'abcdef012345', project: P, task: 'Add a cart', base: 'b'.repeat(40), judge: 'npm test', at: 1, lanes: [
  { copy: '/c/1', name: 'bake-1', branch: 'cw/bake-1', sessionId: 'S1', tmux: 'cw-demo-2', model: 'opus', effort: 'high', note: '', status: 'idle', exists: true, commits: 2, uncommitted: 0, files: 3, added: 40, removed: 2, tokens: 1200, tookMs: 120000,
    judge: { state: 'pass', exitCode: 0, timedOut: false, reading: 'tests passed', tail: '12 passed', durationMs: 1, at: 1, command: 'npm test', sandboxed: true } },
  { copy: '/c/2', name: 'bake-2', branch: 'cw/bake-2', sessionId: 'S2', tmux: 'cw-demo-3', model: 'sonnet', effort: 'medium', note: 'simplest', status: 'needs_input', exists: true, commits: 1, uncommitted: 0, files: 1, added: 3, removed: 0, tokens: null, tookMs: null },
] });
let calls: Array<{ url: string; method: string; body: unknown }> = [];
let answers: Record<string, unknown> = {};
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  answers = {
    '/api/bake-off': { project: P, judge: 'npm test', goNote: null, bakeoffs: [run()] },
    '/api/bake-off/preview': { lanes: 2, stale: true, lines: ['No usage reading yet.', '2 lanes draw these windows about 2 times as fast as one session doing the task.'], token: 'tok-1' },
    '/api/bake-off/start': { bakeoff: run(), problems: [] },
    '/api/bake-off/land': { merged: true, into: 'main' },
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const a = answers[url.split('?')[0]];
    return a instanceof Response ? a : json(a ?? {});
  }));
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the Bake-off window', () => {
  it('is the feature\'s one window', () => { expect(Object.keys(feature.views ?? {})).toEqual(['bakeoff']); });

  it('shows the cost first, and Start sends what was shown', async () => {
    render(createElement(BakeOffWindow, { session, scale: 1, winId: 'W1' }));
    fireEvent.change(screen.getByTestId('bakeoff-task'), { target: { value: 'Add a cart' } });
    expect(screen.queryByTestId('bakeoff-go')).toBeNull();
    fireEvent.click(screen.getByTestId('bakeoff-cost'));
    expect((await screen.findByTestId('bakeoff-preview')).textContent).toContain('2 times as fast');
    fireEvent.click(screen.getByTestId('bakeoff-go'));
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bake-off/start')?.body).toMatchObject({ project: P, task: 'Add a cart', preview: 'tok-1', judge: 'npm test', lanes: [{ model: 'opus' }, { model: 'sonnet' }] }));
  });

  it('shows the lanes side by side with the judge\'s result, and lands the one picked', async () => {
    render(createElement(BakeOffWindow, { session, scale: 1, winId: 'W1' }));
    const lanes = await screen.findAllByTestId('bakeoff-lane');
    expect(lanes).toHaveLength(2);
    expect(lanes[0].textContent).toContain('+40 −2');
    expect(lanes[0].textContent).toContain('passed (exit 0) · tests passed');
    expect(lanes[1].textContent).toContain('Judge: not run');
    // The session's state in plain words, and one commit / one file in the singular.
    expect(lanes[0].textContent).toContain('cw/bake-1 · idle');
    expect(lanes[0].textContent).toContain('2 commits · 0 not committed · 3 files, +40');
    expect(lanes[1].textContent).toContain('cw/bake-2 · waiting on you');
    expect(lanes[1].textContent).not.toContain('needs_input');
    expect(lanes[1].textContent).toContain('1 commit · 0 not committed · 1 file, +3');
    fireEvent.click(screen.getAllByTestId('bakeoff-land')[1]);
    await waitFor(() => expect(calls.find((c) => c.url === '/api/bake-off/land')?.body).toEqual({ id: 'abcdef012345', copy: '/c/2' }));
    expect((await screen.findByRole('status')).textContent).toContain('Landed cw/bake-2 into main');
  });

  it('offers only the models the server lists, and says so when own copies are off', async () => {
    answers['/api/bake-off'] = { project: P, judge: null, goNote: null, models: ['opus', 'sonnet'], ownCopies: false, bakeoffs: [] };
    render(createElement(BakeOffWindow, { session, scale: 1, winId: 'W1' }));
    expect(await screen.findByTestId('bakeoff-no-copies')).toBeTruthy();
    const pick = screen.getByLabelText('Lane 1 model') as HTMLSelectElement;
    expect([...pick.options].map((o) => o.value)).toEqual(['opus', 'sonnet']);
    fireEvent.change(screen.getByTestId('bakeoff-task'), { target: { value: 'x' } });
    expect((screen.getByTestId('bakeoff-cost') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says when the judge was already running, and reloads on a bake-off message', async () => {
    answers['/api/bake-off/judge'] = { started: false };
    render(createElement(BakeOffWindow, { session, scale: 1, winId: 'W1' }));
    fireEvent.click(await screen.findByTestId('bakeoff-run-judge'));
    expect((await screen.findByRole('status')).textContent).toContain('already running');
    const before = calls.filter((c) => c.url.startsWith('/api/bake-off?')).length;
    window.dispatchEvent(new CustomEvent('cw-feature-message', { detail: { t: 'bake-off:changed', project: P } }));
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith('/api/bake-off?')).length).toBeGreaterThan(before));
  });

  it('a Start the server refuses takes the cost box away, so the next press asks for the cost again', async () => {
    answers['/api/bake-off/start'] = json({ error: 'The project changed while the copies were made, so they would not start equal. Nothing was started; try again.' }, 409);
    render(createElement(BakeOffWindow, { session, scale: 1, winId: 'W1' }));
    fireEvent.change(screen.getByTestId('bakeoff-task'), { target: { value: 'Add a cart' } });
    fireEvent.click(screen.getByTestId('bakeoff-cost'));
    fireEvent.click(await screen.findByTestId('bakeoff-go'));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Nothing was started'));
    expect(screen.queryByTestId('bakeoff-go')).toBeNull();
    expect(screen.queryByTestId('bakeoff-preview')).toBeNull();
  });

  it('Discard names the files git ignores that go with the folder before it removes the copy', async () => {
    answers['/api/own-copies/removal'] = { uncommitted: [], keepBranch: false, branch: 'cw/bake-1', sessions: [], token: 'rm-1', ignored: ['.env', 'data.sqlite'], ignoredCount: 2 };
    render(createElement(BakeOffWindow, { session, scale: 1, winId: 'W1' }));
    await screen.findAllByTestId('bakeoff-lane');
    fireEvent.click(screen.getAllByText('Discard…')[0]);
    await waitFor(() => expect(calls.some((c) => c.url === '/api/own-copies/remove')).toBe(true));
    const asked = vi.mocked(window.confirm).mock.calls.map((c) => String(c[0])).find((t) => t.startsWith('Discard'));
    expect(asked).toContain('.env, data.sqlite');
  });

  it('draws on a partial or failed answer without throwing', async () => {
    answers['/api/bake-off'] = { project: P, bakeoffs: [{ id: 'x', task: 't', base: '', at: 1 }] };
    render(createElement(BakeOffWindow, { session, scale: 1, winId: 'W1' }));
    expect(await screen.findByTestId('bakeoff-run')).toBeTruthy();
    cleanup();
    answers['/api/bake-off'] = json({ error: 'nope' }, 500);
    render(createElement(BakeOffWindow, { session, scale: 1, winId: 'W1' }));
    expect(await screen.findByRole('status')).toBeTruthy();
  });
});
