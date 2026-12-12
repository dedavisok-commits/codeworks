import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';

// Repeating jobs, web side (server/src/features/repeats/): the Up next section and the plain-word helpers. Invented stand-ins only.
//   cd web && NODE_ENV=test npx vitest run src/features/repeats/repeats.render.test.ts
const reactDevBuild = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV !== 'production';

const calls: Array<{ path: string; method?: string; body?: unknown }> = [];
let jobs: unknown[] = [];
let refuse = '';
const facts = { models: ['sonnet', 'opus'], modes: ['manual', 'plan'], maxPerProject: 2, maxJobs: 20, minIntervalMinutes: 60, maxText: 8000, minCap: 100000, maxCap: 50000000, defaultCap: 10000000, defaultAccountPercent: 50, defaultWeekPercent: 90 };
const job = (o: Record<string, unknown> = {}) => ({ id: 'r1', project: '/srv/p', name: 'Weekly check', schedule: 'weekdays at 6am', cron: '0 6 * * 1-5', text: 'Check.', model: 'sonnet', mode: 'manual', account: '1', tokenCap: 10000000, maxAccountPercent: 50, paused: false, addedAt: 1, nextAt: 4e12, runs: [], sends: 'SCHEDULED\n\nCheck.', next: [4e12], ...o });
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (p: string, opts?: { body?: unknown; method?: string }) => {
      calls.push({ path: p, method: opts?.method, body: opts?.body });
      if (refuse && opts?.body !== undefined) throw new real.ApiError(403, refuse);
      if (p === '/api/repeats/preview') return { sends: 'SCHEDULED\n\nCheck.', next: [4e12, 4.1e12], approval: 'abc', cron: '0 6 * * 1-5', warnings: ['This account reports no 5-hour usage reading, so the 5-hour level is not checked.'] };
      if (p === '/api/repeats' && opts?.body !== undefined) return job({ id: 'new' });
      if (p.startsWith('/api/repeats')) return { jobs, ...facts };
      return {};
    }),
  };
});

const { default: RepeatsSection } = await import('./RepeatsSection');
const { feature } = await import('./index');
const { lastRunLine, nextLine, tokensText } = await import('./text');
const SESSION = { id: 'sess-1', project: 'demo', cwd: '/srv/p', account: '1' } as never;
const draw = () => render(createElement(RepeatsSection, { session: SESSION, project: '/srv/p' }));

beforeEach(() => { calls.length = 0; jobs = []; refuse = ''; });
afterEach(() => cleanup());

describe('the words', () => {
  it('say the last run, what it cost and the next time in plain words', () => {
    expect(lastRunLine({ runs: [] })).toBe('Has not run yet.');
    expect(lastRunLine({ runs: [{ at: 1, status: 'stopped', why: 'It reached its limit.', tokens: 2_500_000 }] })).toMatch(/^Stopped at its limit, .*: It reached its limit\. · about 2\.5M tokens$/);
    expect(lastRunLine({ runs: [{ at: 1, status: 'skipped', why: 'Busy.' }] })).not.toMatch(/tokens/);
    expect(nextLine({ paused: true, pausedWhy: 'Because.', next: [] })).toBe('Paused. Because.');
    expect(nextLine({ paused: false, next: [] })).toBe('It does not come due again.');
    expect(tokensText(950)).toBe('950 tokens');
    expect(tokensText(120_000)).toBe('120k tokens');
  });
  it('plugs into the Up next window and nothing else', () => {
    expect(feature.id).toBe('repeats');
    expect((feature.slots ?? []).map((s) => s.slot)).toEqual(['upnext.section']);
  });
});

describe.skipIf(!reactDevBuild)('the section', () => {
  it('lists the jobs with next time, last result and exactly what each sends', async () => {
    jobs = [job({ runs: [{ at: 1, status: 'done', tokens: 120000 }] })];
    draw();
    await waitFor(() => expect(screen.getByTestId('repeat-job')).toBeTruthy());
    expect(screen.getByTestId('repeat-next').textContent).toMatch(/^Next: /);
    expect(screen.getByTestId('repeat-last').textContent).toMatch(/Done, .*120k tokens/);
    expect(screen.getByText(/SCHEDULED/)).toBeTruthy();
  });

  it('pauses and deletes through the server', async () => {
    jobs = [job()];
    draw();
    await waitFor(() => expect(screen.getByTestId('repeat-pause')).toBeTruthy());
    fireEvent.click(screen.getByTestId('repeat-pause'));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && (c.body as { paused: boolean }).paused === true)).toBe(true));
    fireEvent.click(screen.getByTestId('repeat-delete'));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/repeats/r1')).toBe(true));
  });

  it('adds only after a preview and a ticked approval, sending the approval it was given', async () => {
    draw();
    await waitFor(() => expect(screen.getByTestId('repeat-new')).toBeTruthy());
    fireEvent.click(screen.getByTestId('repeat-new'));
    const preview = screen.getByTestId('repeat-preview') as HTMLButtonElement;
    expect(preview.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('repeat-name'), { target: { value: 'Nightly' } });
    fireEvent.change(screen.getByTestId('repeat-text'), { target: { value: 'Check.' } });
    fireEvent.click(preview);
    await waitFor(() => expect(screen.getByTestId('repeat-sends').textContent).toContain('SCHEDULED'));
    expect(screen.getByTestId('repeat-warnings').textContent).toMatch(/not checked/);
    const add = screen.getByTestId('repeat-add') as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('repeat-approve').querySelector('input') ?? screen.getByTestId('repeat-approve'));
    await waitFor(() => expect(add.disabled).toBe(false));
    fireEvent.click(add);
    await waitFor(() => expect(calls.some((c) => c.path === '/api/repeats' && (c.body as { approval?: string })?.approval === 'abc')).toBe(true));
  });

  it('changing the text after a preview takes the preview and the approval away', async () => {
    draw();
    await waitFor(() => expect(screen.getByTestId('repeat-new')).toBeTruthy());
    fireEvent.click(screen.getByTestId('repeat-new'));
    fireEvent.change(screen.getByTestId('repeat-name'), { target: { value: 'N' } });
    fireEvent.change(screen.getByTestId('repeat-text'), { target: { value: 'Check.' } });
    fireEvent.click(screen.getByTestId('repeat-preview'));
    await waitFor(() => expect(screen.getByTestId('repeat-preview-box')).toBeTruthy());
    fireEvent.change(screen.getByTestId('repeat-text'), { target: { value: 'Something else.' } });
    expect(screen.queryByTestId('repeat-preview-box')).toBeNull();
  });

  it('says plainly why when the server refuses, and stops the New button at the most allowed', async () => {
    jobs = [job({ id: 'a' }), job({ id: 'b' })];
    draw();
    await waitFor(() => expect((screen.getByTestId('repeat-new') as HTMLButtonElement).disabled).toBe(true));
    cleanup();
    jobs = [];
    refuse = 'Only you can use repeating jobs, from your browser.';
    draw();
    await waitFor(() => expect(screen.getByTestId('repeat-new')).toBeTruthy());
    fireEvent.click(screen.getByTestId('repeat-new'));
    fireEvent.change(screen.getByTestId('repeat-name'), { target: { value: 'N' } });
    fireEvent.change(screen.getByTestId('repeat-text'), { target: { value: 'Check.' } });
    fireEvent.click(screen.getByTestId('repeat-preview'));
    await waitFor(() => expect(screen.getByTestId('repeat-error').textContent).toMatch(/Only you can/));
  });
});

describe('tokensText', () => {
  it('rounds before it picks the unit, so 999,700 is 1.0M, never 1000k', async () => {
    const { tokensText } = await import('./text');
    expect(tokensText(999_700)).toBe('1.0M tokens');
    expect(tokensText(999_499)).toBe('999k tokens');
    expect(tokensText(1500)).toBe('2k tokens');
    expect(tokensText(12)).toBe('12 tokens');
  });
});
