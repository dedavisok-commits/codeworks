import { describe, it, expect } from 'vitest';
import type { CwEvent } from '../../src/lib/events.js';
import { Tracker, type SessionInfo } from '../../src/features/work-health/tracker.js';

// Events into samples: time to done by the To-do window's own working-time rules, waiting on the owner, tests at the end of a turn, "Not yet:".
const P = '/projects/demo';
let id = 0;
const MIN = 60_000;
const T0 = new Date(2026, 9, 28, 9, 0).getTime();
const ev = (ts: number, kind: string, payload: Record<string, unknown> = {}, over: Partial<CwEvent> = {}): CwEvent =>
  ({ id: ++id, ts, session_id: 'S1', project: 'demo', agent: 'main', kind, summary: '', payload, ...over });
const tool = (ts: number, cmd: string, failure?: string) => ev(ts, failure ? 'tool_failure' : 'post_tool_use', { tool_name: 'Bash', tool_input: { command: cmd }, ...(failure ? { error: failure } : {}) });
const run = (events: CwEvent[], info: SessionInfo = { project: P, skip: false }) => {
  const t = new Tracker(() => info);
  return events.flatMap((e) => t.note(e)).map((x) => x.sample);
};
const kinds = (s: ReturnType<typeof run>) => s.map((x) => x.kind);

describe('a turn', () => {
  it('gives its working time (a prompt to the stop), and a tests-none sample when it ran no tests', () => {
    const s = run([ev(T0, 'prompt', { prompt: 'fix it' }), ev(T0 + 3 * MIN, 'post_tool_use', { tool_name: 'Edit' }), ev(T0 + 12 * MIN, 'stop')]);
    expect(kinds(s)).toEqual(['done', 'tests-none']);
    expect(s[0]).toMatchObject({ kind: 'done', value: 12 * MIN, at: T0 + 12 * MIN });
  });
  it('leaves out the time Claude waited for the owner\'s answer', () => {
    const s = run([ev(T0, 'prompt', { prompt: 'go' }), ev(T0 + 2 * MIN, 'permission_request', { tool_name: 'Bash' }), ev(T0 + 62 * MIN, 'post_tool_use', { tool_name: 'Bash', tool_input: { command: 'ls' } }), ev(T0 + 65 * MIN, 'stop')]);
    expect(s[0]).toMatchObject({ kind: 'done', value: 5 * MIN });
  });
  it('keeps nothing of the prompt, the command or the files: a sample is a kind, a time, a number and an event id', () => {
    const s = run([ev(T0, 'prompt', { prompt: 'secret plan' }), tool(T0 + MIN, 'secret command && npm test'), ev(T0 + 2 * MIN, 'stop')]);
    expect(JSON.stringify(s)).not.toMatch(/secret/);
    for (const x of s) expect(Object.keys(x).sort()).toEqual(['at', 'kind', 'ref', 'value']);
  });
});

describe('tests at the end of a turn', () => {
  const turn = (...mid: CwEvent[]) => run([ev(T0, 'prompt', { prompt: 'x' }), ...mid, ev(T0 + 9 * MIN, 'stop')]).filter((x) => x.kind.startsWith('tests'))[0]?.kind;
  it('a test command that passed is tests-pass; one that exited with an error is tests-fail; the last one in the turn counts', () => {
    expect(turn(tool(T0 + MIN, 'npm test'))).toBe('tests-pass');
    expect(turn(tool(T0 + MIN, 'npx vitest run', 'Exit code 1\nFAIL x'))).toBe('tests-fail');
    expect(turn(tool(T0 + MIN, 'npm test', 'Exit code 1\nFAIL'), tool(T0 + 2 * MIN, 'npm test'))).toBe('tests-pass');
    expect(turn(tool(T0 + MIN, 'npm test'), tool(T0 + 2 * MIN, 'npm test', 'Exit code 1\n3 failed'))).toBe('tests-fail');
  });
  it('a command that is not a test run, a denied call, or a failure whose own summary says it passed does not change it', () => {
    expect(turn(tool(T0 + MIN, 'ls -la'))).toBe('tests-none');
    expect(turn(tool(T0 + MIN, 'npm test', "The user doesn't want to proceed"))).toBe('tests-none');
    expect(turn(tool(T0 + MIN, 'npm test && git stash pop', 'Exit code 1\n12 passed'))).toBe('tests-none');
  });
  it('a test run in the background only says it started, so it is not a pass', () => {
    expect(turn(ev(T0 + MIN, 'post_tool_use', { tool_name: 'Bash', tool_input: { command: 'npm test', run_in_background: true } }))).toBe('tests-none');
  });
  it('a test run in a subagent is not the turn\'s', () => {
    expect(turn(ev(T0 + MIN, 'post_tool_use', { tool_name: 'Bash', tool_input: { command: 'npm test' } }, { agent: 'sub1' }))).toBe('tests-none');
  });
});

describe('waiting on the owner', () => {
  it('is the time from the stop to the next prompt, left out after a day', () => {
    const s = run([ev(T0, 'prompt', { prompt: 'a' }), ev(T0 + 5 * MIN, 'stop'), ev(T0 + 35 * MIN, 'prompt', { prompt: 'b' }), ev(T0 + 36 * MIN, 'stop'), ev(T0 + 36 * MIN + 25 * 3600_000, 'prompt', { prompt: 'c' })]);
    expect(s.filter((x) => x.kind === 'wait').map((x) => x.value)).toEqual([30 * MIN]);
  });
  it('a background task\'s note is not the owner speaking', () => {
    const s = run([ev(T0, 'prompt', { prompt: 'a' }), ev(T0 + MIN, 'stop'), ev(T0 + 5 * MIN, 'prompt', { prompt: '<task-notification><status>done</status></task-notification>' })]);
    expect(s.filter((x) => x.kind === 'wait')).toEqual([]);
  });
});

describe('rework and what is left out', () => {
  it('a prompt starting "Not yet:" is a piece of rework', () => {
    expect(kinds(run([ev(T0, 'prompt', { prompt: 'Not yet: the button is still blue' })])).filter((k) => k === 'not-yet')).toEqual(['not-yet']);
    expect(kinds(run([ev(T0, 'prompt', { prompt: 'not yet done?' })]))).toEqual([]);
  });
  it('sessions that do not count make no samples: tests, helpers, interviews, other boxes, no project', () => {
    const events = [ev(T0, 'prompt', { prompt: 'Not yet: x' }), ev(T0 + MIN, 'stop')];
    expect(run(events, { project: P, skip: true })).toEqual([]);
    expect(run(events, { project: null, skip: false })).toEqual([]);
    expect(run(events.map((e) => ({ ...e, host: 'other-box' })))).toEqual([]);
  });
  it('forgets a session when it ends (nothing more is kept of it), and a resumed one starts afresh', () => {
    const t = new Tracker(() => ({ project: P, skip: false }));
    t.note(ev(T0, 'prompt', { prompt: 'a' }));
    t.note(ev(T0 + MIN, 'session_end', {}));
    expect(t.note(ev(T0 + 2 * MIN, 'stop'))).toEqual([]); // the turn that was running is gone
    expect((t as unknown as { mem: Map<string, unknown> }).mem.has('S1')).toBe(true); // the stop made a fresh entry, as any event does
    t.note(ev(T0 + 3 * MIN, 'session_end', {}));
    expect((t as unknown as { mem: Map<string, unknown> }).mem.has('S1')).toBe(false);
  });
  it('a stop with no prompt before it (a missed start) gives nothing', () => {
    expect(run([ev(T0, 'stop')])).toEqual([]);
  });
});
