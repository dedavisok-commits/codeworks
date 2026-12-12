import { describe, it, expect, vi, afterEach } from 'vitest';
import type { SessionView } from '../../lib/types';

const calls: string[] = [];
let answer: unknown = { steps: {} };
vi.mock('../../lib/api', () => ({ api: vi.fn(async (p: string) => { calls.push(p); return answer; }) }));

const { fmtSpan, stepText, stateText, statusLine, oldestWait, loadSteps, useSteps } = await import('./statusLine');

const NOW = new Date(2026, 9, 16, 14, 30).getTime();
const MIN = 60_000;
const v = (extra: Partial<SessionView>): SessionView => ({
  id: 'a', project: 'test', cwd: '/srv/www/test', status: 'idle', since: NOW - 5 * MIN, activity: 'Waiting for your next prompt',
  subagents: [], tasks: [], startedAt: 0, lastEventAt: 0, source: 'codeworks', ...extra,
});
const step = { n: 3, total: 7, done: 2, text: 'Add the route', etaMinutes: 25, etaHow: "by Claude's estimates" };

afterEach(() => { calls.length = 0; answer = { steps: {} }; useSteps.setState({ steps: {} }); });

describe('fmtSpan', () => {
  it('says seconds under a minute, then minutes and hours', () => {
    expect(fmtSpan(0)).toBe('0 s');
    expect(fmtSpan(40_000)).toBe('40 s');
    expect(fmtSpan(6 * MIN + 20_000)).toBe('6 min');
    expect(fmtSpan(130 * MIN)).toBe('2 h 10 min');
    expect(fmtSpan(-5000)).toBe('0 s');
  });
});

describe('stepText', () => {
  it("says the step, the work left and how it was worked out", () => {
    expect(stepText(step)).toBe("Step 3 of 7 · about 25 min left (by Claude's estimates)");
    expect(stepText({ ...step, etaHow: 'at the recent pace', etaMinutes: 70 })).toBe('Step 3 of 7 · about 1 h 10 min left (at the recent pace)');
  });
  it('says so when there is no estimate, under a minute is left, or every step is ticked', () => {
    expect(stepText({ ...step, etaMinutes: null, etaHow: '' })).toBe('Step 3 of 7 · no estimate yet');
    expect(stepText({ ...step, etaMinutes: 0.2 })).toBe('Step 3 of 7 · under 1 min left');
    expect(stepText({ ...step, n: null, done: 7, etaMinutes: 0 })).toBe('All 7 steps done');
    expect(stepText({ ...step, n: null, total: 1, done: 1 })).toBe('All 1 step done');
  });
  it('is empty with no list', () => {
    expect(stepText(undefined)).toBe('');
    expect(stepText(null)).toBe('');
    expect(stepText({ ...step, total: 0 })).toBe('');
  });
});

describe('stateText', () => {
  it('waiting for an answer: how long since the question came, and the question itself', () => {
    const s = v({ status: 'needs_input', since: NOW - 1 * MIN, needs: { kind: 'notification', message: 'Claude needs your input', at: NOW - 130 * MIN }, running: { summary: 'Using AskUserQuestion', at: NOW - 131 * MIN, question: 'Which layout?' } });
    expect(stateText(s, NOW)).toBe('Waiting for your answer 2 h 10 min: Which layout?');
    // No question text: the message it waits with.
    expect(stateText({ ...s, running: undefined }, NOW)).toBe('Waiting for your answer 2 h 10 min: Claude needs your input');
    // No needs record: from when its state changed.
    expect(stateText({ ...s, needs: undefined, running: undefined }, NOW)).toBe('Waiting for your answer 1 min: Claude is waiting for you');
  });
  it('waiting for a permission: "Waiting for your OK" and what it would do', () => {
    const s = v({ status: 'needs_input', needs: { kind: 'permission_request', message: 'Allow: Running: npm install', at: NOW - 3 * MIN } });
    expect(stateText(s, NOW)).toBe('Waiting for your OK 3 min: Running: npm install');
  });
  it("Claude's own question is a question, though Claude Code also sends a permission request for it", () => {
    // The event order of QuestionCard.test.ts: prompt, pre_tool_use AskUserQuestion, permission_request AskUserQuestion,
    // notification. The server's state machine (server/src/lib/state.ts applyEvent) leaves this view: the question on the
    // call running now, and the permission request's needs (the notification after it keeps that richer record).
    const asked = NOW - 130 * MIN;
    const s = v({
      status: 'needs_input', since: asked,
      running: { summary: 'Using AskUserQuestion', at: asked, id: 'toolu_1', question: 'Which color do you prefer?' },
      needs: { kind: 'permission_request', message: 'Allow: Using AskUserQuestion', tool: 'AskUserQuestion', at: asked },
    });
    expect(stateText(s, NOW)).toBe('Waiting for your answer 2 h 10 min: Which color do you prefer?');
    // Without the question's text: the request's tool, or its message naming the tool, still makes it a question.
    expect(stateText({ ...s, running: undefined }, NOW)).toBe('Waiting for your answer 2 h 10 min: Claude is asking you a question');
    expect(stateText({ ...s, running: undefined, needs: { kind: 'permission_request', message: 'Allow: Using AskUserQuestion', at: asked } }, NOW))
      .toBe('Waiting for your answer 2 h 10 min: Claude is asking you a question');
    // A question running with a request that names no tool: the question.
    expect(stateText({ ...s, needs: { kind: 'permission_request', message: 'Allow: something', at: asked } }, NOW)).toBe('Waiting for your answer 2 h 10 min: Which color do you prefer?');
    // A request for another tool stays a permission.
    expect(stateText({ ...s, running: undefined, needs: { kind: 'permission_request', message: 'Allow: Running: ls', tool: 'Bash', at: asked } }, NOW))
      .toBe('Waiting for your OK 2 h 10 min: Running: ls');
  });
  it("a box session's permission (its list or its screen, worded \"Allow: …\") is a wait for an OK", () => {
    const box = (needs: SessionView['needs'], extra: Partial<SessionView> = {}) => v({ status: 'needs_input', host: 'box2', needs, ...extra });
    const at = NOW - 4 * MIN;
    expect(stateText(box({ kind: 'waiting', message: 'Allow: Running: npm install', at }), NOW))
      .toBe('Waiting for your OK 4 min: Running: npm install');
    expect(stateText(box({ kind: 'screen_prompt', message: 'Allow: Bash command: rm -rf build', detail: 'rm -rf build', at }), NOW))
      .toBe('Waiting for your OK 4 min: Bash command: rm -rf build');
    expect(stateText(box({ kind: 'waiting', message: 'Claude is asking for your permission', at }), NOW)).toBe('Waiting for your OK 4 min: a permission prompt');
    expect(stateText(box({ kind: 'waiting', message: 'A sandboxed command needs network access: curl x', at }), NOW))
      .toBe('Waiting for your OK 4 min: A sandboxed command needs network access: curl x');
    // The screen is newer than a box log read seconds late: an earlier question still "running" doesn't hide the permission.
    expect(stateText(box({ kind: 'screen_prompt', message: 'Allow: Bash command: ls', at }, { running: { summary: 'Using AskUserQuestion', at, question: 'Which layout?' } }), NOW))
      .toBe('Waiting for your OK 4 min: Bash command: ls');
  });
  it("a box session's question is a wait for an answer", () => {
    const box = (needs: SessionView['needs'], extra: Partial<SessionView> = {}) => v({ status: 'needs_input', host: 'box2', needs, ...extra });
    const at = NOW - 4 * MIN;
    expect(stateText(box({ kind: 'screen_prompt', message: 'Claude asks: Which layout?', at }), NOW)).toBe('Waiting for your answer 4 min: Which layout?');
    expect(stateText(box({ kind: 'screen_prompt', message: 'Claude is asking you a question', at }), NOW)).toBe('Waiting for your answer 4 min: Claude is asking you a question');
    expect(stateText(box({ kind: 'waiting', message: 'Claude is asking you a question', at }), NOW)).toBe('Waiting for your answer 4 min: Claude is asking you a question');
    expect(stateText(box({ kind: 'waiting', message: 'Claude is asking you a question', at }, { running: { summary: 'Using AskUserQuestion', at, question: 'Which layout?' } }), NOW))
      .toBe('Waiting for your answer 4 min: Which layout?');
    expect(stateText(box({ kind: 'waiting', message: 'A question is open in the terminal', at }), NOW)).toBe('Waiting for your answer 4 min: A question is open in the terminal');
  });
  it('working on a tool call: the call and how long it has run, from the server\'s start time', () => {
    const s = v({ status: 'working', since: NOW - 20 * MIN, running: { summary: 'Running: npm test', at: NOW - 6 * MIN } });
    expect(stateText(s, NOW)).toBe('Running: npm test · 6 min');
  });
  it('working between tool calls: how long it has been working, and its helpers', () => {
    expect(stateText(v({ status: 'working', since: NOW - 12 * MIN }), NOW)).toBe('Working 12 min');
    const sub = { id: 'h', type: 'Explore', description: '', startedAt: 0, activity: '' };
    expect(stateText(v({ status: 'working', since: NOW - 45_000, subagents: [sub, { ...sub, id: 'g' }] }), NOW)).toBe('Working 45 s · 2 helpers running');
    expect(stateText(v({ status: 'working', since: NOW - 45_000, subagents: [sub] }), NOW)).toBe('Working 45 s · 1 helper running');
  });
  it('idle: when its last turn finished, else since when it is idle', () => {
    expect(stateText(v({ status: 'idle', turnEndedAt: new Date(2026, 9, 16, 14, 10).getTime() }), NOW)).toBe('Finished 2:10 PM');
    expect(stateText(v({ status: 'idle', turnEndedAt: new Date(2026, 9, 15, 9, 5).getTime() }), NOW)).toBe('Finished Oct 15, 9:05 AM');
    expect(stateText(v({ status: 'idle', since: new Date(2026, 9, 16, 14, 0).getTime() }), NOW)).toBe('Idle since 2:00 PM');
  });
  it('an error and an ended session say when', () => {
    expect(stateText(v({ status: 'failed', since: new Date(2026, 9, 16, 14, 20).getTime(), activity: 'Claude exited unexpectedly' }), NOW)).toBe('Error at 2:20 PM: Claude exited unexpectedly');
    expect(stateText(v({ status: 'failed', since: new Date(2026, 9, 16, 14, 20).getTime(), lastError: { message: 'Stopped with an error: overloaded', at: 1 } }), NOW)).toBe('Error at 2:20 PM: Stopped with an error: overloaded');
    expect(stateText(v({ status: 'done', since: new Date(2026, 9, 16, 13, 0).getTime() }), NOW)).toBe('Ended 1:00 PM');
  });
});

describe('statusLine', () => {
  it('joins what it is doing with its step', () => {
    const s = v({ status: 'working', running: { summary: 'Running: npm test', at: NOW - 6 * MIN } });
    expect(statusLine(s, step, NOW)).toBe("Running: npm test · 6 min · Step 3 of 7 · about 25 min left (by Claude's estimates)");
    expect(statusLine(s, null, NOW)).toBe('Running: npm test · 6 min');
  });
  it('an ended session has no step part', () => {
    expect(statusLine(v({ status: 'done', since: new Date(2026, 9, 16, 13, 0).getTime() }), step, NOW)).toBe('Ended 1:00 PM');
  });
});

describe('oldestWait', () => {
  it('how long the one that has waited longest has waited', () => {
    const a = v({ id: 'a', status: 'needs_input', needs: { kind: 'x', message: '', at: NOW - 5 * MIN } });
    const b = v({ id: 'b', status: 'needs_input', needs: { kind: 'x', message: '', at: NOW - 130 * MIN } });
    expect(oldestWait([a], NOW)).toBe('waiting 5 min');
    expect(oldestWait([a, b], NOW)).toBe('oldest waiting 2 h 10 min');
    expect(oldestWait([], NOW)).toBe('');
  });
});

describe('loadSteps', () => {
  it('asks /api/todo/steps and keeps what came back', async () => {
    answer = { now: 1, steps: { a: step } };
    await loadSteps();
    expect(calls).toEqual(['/api/todo/steps']);
    expect(useSteps.getState().steps).toEqual({ a: step });
  });
  it('an odd answer leaves no steps', async () => {
    useSteps.setState({ steps: { a: step } });
    answer = null;
    await loadSteps();
    expect(useSteps.getState().steps).toEqual({});
  });
});
