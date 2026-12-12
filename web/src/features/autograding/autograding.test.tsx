import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { dayOf, isGradeStatus, scoreLine, type GradeRun, type GradeStatus } from './grade';

// Autograding: the Grade tab.
// cd web && NODE_ENV=test npx vitest run src/features/autograding
const run = (over: Partial<GradeRun> = {}): GradeRun => ({
  id: 'r1', at: Date.UTC(2026, 10, 3, 9, 30), endedAt: Date.UTC(2026, 10, 3, 9, 31), source: 'manual', state: 'complete', score: 7, outOf: 10,
  tests: [
    { title: 'exists', points: 2, earned: 2, state: 'passed', reason: '', detail: '', durationMs: 5 },
    { title: 'sorts', points: 3, earned: 0, state: 'failed', reason: 'the output is not exactly the expected text; expected "1 2 3", got "3 2 1"', detail: '3 2 1', durationMs: 5 },
    { title: 'hello', points: 5, earned: 5, state: 'passed', reason: '', detail: '', durationMs: 5 },
  ],
  commit: 'c'.repeat(40), dirty: false, gradingHash: 'g'.repeat(64), testsHash: 't'.repeat(64), sandboxed: true, warnings: [], resultHash: 'h'.repeat(64), ...over,
});
const status = (over: Partial<GradeStatus> = {}): GradeStatus => ({
  project: '/p', sandbox: true,
  file: { path: 'grading.json', exists: true, tooBig: false, hash: 'a'.repeat(64), problem: null, outOf: 10, warnings: [], tests: [
    { title: 'exists', kind: 'command', command: 'sh tests/exists.sh', timeout: 30, points: 2 },
    { title: 'sorts', kind: 'output', command: 'sh -c echo 3 2 1', timeout: 30, points: 3, expect: '1 2 3', match: 'exact' },
  ] },
  approved: null, differs: false, deps: { files: ['tests/exists.sh'], changed: [], hash: 'd'.repeat(64) }, running: null, runs: [],
  timer: { on: false, minutes: 15, min: 5, max: 1440 }, name: '', words: 'As run on your server. This is a practice score, not a grade.', assignment: null, warnings: [], ...over,
});
const hoisted = vi.hoisted(() => ({ calls: [] as Array<{ p: string; body?: unknown }>, status: null as unknown, csvFail: false }));
vi.mock('../../lib/api', () => ({
  ApiError: class extends Error { status = 0; },
  api: async (p: string, o?: { body?: unknown; raw?: boolean }) => {
    hoisted.calls.push({ p, body: o?.body });
    if (p.startsWith('/api/autograding?')) return hoisted.status;
    if (p.startsWith('/api/autograding/view')) return { path: 'tests/exists.sh', text: 'test -f main.py', bytes: 15, note: '' };
    if (p.startsWith('/api/autograding/verify')) return { copy: 'changed', note: 'The copy was changed: its score or tests differ from what CodeWorks recorded.' };
    if (p.startsWith('/api/autograding/csv')) { if (hoisted.csvFail) throw new Error('There is no finished run'); return new Response('a,b\r\n', { status: 200 }); }
    if (p === '/api/autograding/approve') { hoisted.status = status({ approved: { at: Date.UTC(2026, 10, 2), hash: 'a'.repeat(64), outOf: 10, tests: 2 } }); return hoisted.status; }
    return hoisted.status;
  },
}));
// jsdom has no ResizeObserver, which Fluent's message bar uses.
(window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
const { GradeTab } = await import('./GradeTab');
afterEach(() => { cleanup(); hoisted.calls = []; hoisted.status = null; hoisted.csvFail = false; });

describe('words', () => {
  it('says the score in points, and says plainly when a run has none', () => {
    expect(scoreLine(run())).toBe('7 of 10 points. 2 of 3 tests pass.');
    expect(scoreLine(run({ state: 'incomplete' }))).toBe('This run did not finish, so there is no score.');
    expect(scoreLine(run({ state: 'running' }))).toBe('Running the tests...');
    expect(isGradeStatus(status())).toBe(true);
    expect(isGradeStatus({ project: '/p' })).toBe(false);
  });
});

describe('times', () => {
  it('shows a run\'s time in the viewer\'s own time zone, not UTC', () => {
    const was = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      expect(dayOf(Date.UTC(2026, 10, 13, 3, 30))).toBe('2026-11-12 19:30'); // 7:30 PM the evening before, not 03:30 the next day
    } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
  });
});

describe('GradeTab', () => {
  it('names the list by what it is: after an edit it is grading.json now, not the tests you approved, and the approved copy\'s count and points show', async () => {
    hoisted.status = status({ approved: { at: Date.UTC(2026, 10, 2), hash: 'b'.repeat(64), outOf: 3, tests: 1 }, differs: true });
    render(<GradeTab session={{} as never} project="/p" />);
    expect(await screen.findByText(/The tests in grading\.json now \(not approved\)/)).toBeTruthy();
    expect(screen.queryByText(/The tests you approved/)).toBeNull();
    expect(screen.getByText(/The approved copy runs: 1 test, 3 points in all/)).toBeTruthy();
    cleanup();
    hoisted.status = status({ approved: { at: Date.UTC(2026, 10, 2), hash: 'a'.repeat(64), outOf: 10, tests: 2 } });
    render(<GradeTab session={{} as never} project="/p" />);
    expect(await screen.findByText('The tests you approved')).toBeTruthy();
    expect(screen.queryByText(/The approved copy runs/)).toBeNull();
  });
  it('lists each covered file with its hash and a View button that shows its text', async () => {
    hoisted.status = status({ deps: { files: ['tests/', 'tests/exists.sh'], changed: [], hash: 'd'.repeat(64), hashes: { 'tests/': 'folder:1', 'tests/exists.sh': 'abcdef0123456789' }, explicit: true, problems: [] } });
    render(<GradeTab session={{} as never} project="/p" />);
    expect(await screen.findByTestId('grade-covered')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'View tests/' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View tests/exists.sh' }));
    expect(await screen.findByLabelText('Contents of tests/exists.sh')).toBeTruthy();
  });
  it('shows the tests exactly as they will run and sends the approval with the hashes first seen', async () => {
    hoisted.status = status();
    render(<GradeTab session={{} as never} project="/p" />);
    expect(await screen.findByTestId('grade-tab')).toBeTruthy();
    expect(screen.getAllByTestId('grade-test')).toHaveLength(2);
    expect(screen.getByText(/sh tests\/exists\.sh/)).toBeTruthy();
    expect(screen.getByText(/practice score, not a grade/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Approve these tests' }));
    await waitFor(() => expect(hoisted.calls.some((c) => c.p === '/api/autograding/approve')).toBe(true));
    expect(hoisted.calls.find((c) => c.p === '/api/autograding/approve')!.body).toEqual({ project: '/p', hash: 'a'.repeat(64), depsHash: 'd'.repeat(64) });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Run now' }) as HTMLButtonElement).disabled).toBe(false));
  });
  it('shows the newest run with why a test failed, and offers the CSV only after a finished run', async () => {
    hoisted.status = status({ approved: { at: 1, hash: 'a'.repeat(64), outOf: 10, tests: 2 }, runs: [run()] });
    render(<GradeTab session={{} as never} project="/p" />);
    expect(await screen.findByText('7 of 10 points. 2 of 3 tests pass.')).toBeTruthy();
    expect(screen.getByText(/expected "1 2 3", got "3 2 1"/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Download scores.csv' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Check the copy in my project' }));
    expect(await screen.findByTestId('grade-copy')).toBeTruthy();
    cleanup();
    hoisted.status = status({ approved: { at: 1, hash: 'a'.repeat(64), outOf: 10, tests: 2 }, runs: [run({ state: 'incomplete', score: 0 })] });
    render(<GradeTab session={{} as never} project="/p" />);
    expect(await screen.findByText('This run did not finish, so there is no score.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Download scores.csv' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('says so when there is no grading.json, and when there is no sandbox nothing can be approved', async () => {
    hoisted.status = status({ sandbox: false, warnings: ['This server has no sandbox (bubblewrap).'], file: { path: 'grading.json', exists: false, tooBig: false, hash: null, problem: 'There is no grading.json in this project.', tests: [], outOf: 0, warnings: [] } });
    render(<GradeTab session={{} as never} project="/p" />);
    expect(await screen.findByText('There is no grading.json in this project.')).toBeTruthy();
    expect(screen.getByText(/no sandbox/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Approve these tests' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
