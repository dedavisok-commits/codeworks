import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import todoRoutes from '../src/routes/todo.js';
import modRoutes from '../src/routes/mod.js';
import { HOOK_TOKEN } from '../src/config.js';
import { todoTracker, trackerFor, TodoTracker, type TodoView } from '../src/services/todo.js';
import { ProgressTracker } from '../src/services/progress.js';
import { taskNote } from '../src/services/sessions.js';
import { newSession } from '../src/lib/state.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { profile } from '../src/profile/index.js';
import { owner } from '../src/lib/owner.js';

// The design notes: the To-do & plan window. Every event carries a fixed time (T + minutes) and every checklist write a fixed
// mtime, so working time, starts, finishes and estimates come out exact.

const MIN = 60_000;
/** Three days ago, on the minute: well before any real "now" the routes use. */
const T = Math.floor(Date.now() / MIN) * MIN - 3 * 86_400_000;
const at = (min: number) => T + Math.round(min * MIN);

const S = '5e551017-0000-4000-8000-000000000001'; // the step checklist, its helpers and its estimates
const P = '9a7e0002-0000-4000-8000-000000000002'; // the whole plan (PLAN.md)
const U = '7a5c0003-0000-4000-8000-000000000003'; // a list first seen with a step already ticked
const W = '8b1d0004-0000-4000-8000-000000000004'; // Claude's own to-do list
const X = 'c3d40005-0000-4000-8000-000000000005'; // ticks between looks, a helper call that never started, the session's end
const Y = 'd4e50006-0000-4000-8000-000000000006'; // Claude's own to-do list, running a later task first
const Z = 'e5f60007-0000-4000-8000-000000000007'; // a list replaced for the next task, sharing a step

let t: TestCtx;
let app: FastifyInstance;
let tmp: string;
let demo: string;
let planDir: string;
let taskFile: string;
let planFile: string;

const ev = (id: string, min: number, kind: string, payload: Record<string, unknown> = {}, agent = 'main', project = id === P ? 'plandemo' : 'demo') =>
  t.ctx.sessions.ingest({ ts: at(min), session_id: id, project, agent, kind, summary: kind, payload });
const write = (file: string, md: string, min: number) => { fs.writeFileSync(file, md); fs.utimesSync(file, new Date(at(min)), new Date(at(min))); };
const view = (id: string, min: number): TodoView => {
  const v = t.ctx.sessions.get(id)!;
  return todoTracker(t.ctx).view(v, { planFile: id === P ? planFile : null, projectRoot: id === P ? planDir : demo, now: at(min) });
};
const tick = (s: string) => s.replace('- [ ]', '- [x]');

const STEP1 = '- [ ] Write the parser\n  - When: first\n  - How: a pure function in lib/parse.ts\n  - Who: Claude\n  - ETA: 10 min\n';
const STEP2 = '- [ ] Build the route\n  - When: after step 1\n  - How: GET /api/x in routes/x.ts\n  - Who: Claude, with an Opus subagent writing its tests\n  - ETA: 5 min\n';
const STEP3 = '- [ ] Test it\n';
const STEP4 = '- [ ] Write the docs\n';
const STEP5 = '- [ ] Commit\n';

beforeAll(async () => {
  t = makeCtx();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwtodo-')));
  demo = path.join(tmp, 'demo');
  planDir = path.join(tmp, 'plandemo');
  for (const d of [demo, planDir]) fs.mkdirSync(path.join(d, '.codeworks'), { recursive: true });
  taskFile = path.join(demo, '.codeworks', `task-${S.slice(0, 8)}.md`);
  planFile = path.join(planDir, 'PLAN.md');
  t.ctx.snapshot.projects = [{ name: 'demo', path: demo, root: tmp }, { name: 'plandemo', path: planDir, root: tmp, plan: { file: 'PLAN.md' } }];
  todoTracker(t.ctx); // as startServices does, before any event
  app = await buildApp(t.ctx, [todoRoutes, modRoutes]);
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('the step checklist, step by step', () => {
  it('a new list: its first step runs from when the list was written; Claude lines and estimates come with each step', () => {
    ev(S, 0, 'session_start', { cwd: demo, source: 'startup' });
    t.ctx.sessions.get(S)!.taskFile = taskFile;
    ev(S, 1, 'prompt', { prompt: 'build the parser and the route' });
    write(taskFile, STEP1 + STEP2 + STEP3, 2);
    ev(S, 2, 'post_tool_use', { tool_name: 'Write', tool_input: { file_path: taskFile } });
    const r = view(S, 5);
    expect(r).toMatchObject({ now: at(5), source: 'step checklist', file: taskFile, changedAt: at(2), quietMin: 3 });
    expect(r.task).toMatchObject({ done: 0, total: 3, percent: 0, source: 'step checklist' });
    expect(r.steps.map((s) => s.state)).toEqual(['running', 'later', 'later']);
    expect(r.steps[0]).toMatchObject({
      n: 1, text: 'Write the parser', claude: { when: 'first', how: 'a pure function in lib/parse.ts', who: 'Claude', eta: '10 min' },
      estimateMin: 10, waitsOnOwner: false, startedAt: at(2), finishedAt: null, workMin: 3, tickedWith: null, over: false, startsInMin: null, startsInBasis: '', helpers: [],
    });
    // Step 2 starts when step 1's 7 minutes left are done; step 3 after step 2's 5 more. All by Claude's own estimates.
    expect(r.steps[1]).toMatchObject({ startedAt: null, workMin: null, estimateMin: 5, startsInMin: 7 });
    expect(r.steps[1].startsInBasis).toMatch(/Claude's estimates/);
    expect(r.steps[2]).toMatchObject({ estimateMin: null, startsInMin: 12, claude: { when: '', how: '', who: '', eta: '' } });
    // Step 3 has no ETA line and nothing has been timed yet: no estimate, and it says why.
    expect(r.task!.eta.minutes).toBeNull();
    expect(r.task!.eta.basis).toMatch(/no ETA line/);
  });

  it('a tick finishes the step at the moment it was made and starts the next one; the pace comes from timed steps', () => {
    write(taskFile, tick(STEP1) + STEP2 + STEP3, 14);
    ev(S, 14, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: taskFile } });
    const r = view(S, 15);
    expect(r.task).toMatchObject({ done: 1, total: 3, percent: 33 });
    expect(r.changedAt).toBe(at(14));
    expect(r.steps.map((s) => s.state)).toEqual(['done', 'running', 'later']);
    expect(r.steps[0]).toMatchObject({ startedAt: at(2), finishedAt: at(14), workMin: 12, tickedWith: null, over: false });
    expect(r.steps[1]).toMatchObject({ startedAt: at(14), finishedAt: null, workMin: 1 });
    expect(r.steps[2]).toMatchObject({ startsInMin: 4 });
    // 4 min left of step 2 by Claude's estimate, then step 3 at the pace of step 1 (12 min).
    expect(r.task!.eta.minutes).toBe(16);
    expect(r.task!.eta.basis).toMatch(/Claude's estimates for 1 of the 2 steps left/);
    expect(r.task!.eta.basis).toMatch(/12 min/);
  });

  it('helpers: seen live from SubagentStart/SubagentStop, on the step that was running, with the model they really ran on', () => {
    ev(S, 16, 'pre_tool_use', { tool_name: 'Agent', tool_use_id: 'toolu_1', tool_input: { description: 'write the route tests', prompt: '…', subagent_type: 'general-purpose' } });
    ev(S, 16 + 1 / 60, 'subagent_start', { agent_id: 'a1', agent_type: 'general-purpose' }, 'general-purpose:a1');
    ev(S, 16 + 2 / 60, 'post_tool_use', { tool_name: 'Agent', tool_use_id: 'toolu_1', tool_input: { description: 'write the route tests', subagent_type: 'general-purpose' }, tool_response: { isAsync: true, status: 'async_launched', agentId: 'a1', description: 'write the route tests', resolvedModel: 'claude-opus-5-5' } });
    ev(S, 17, 'subagent_start', { agent_id: 'a2', agent_type: 'Explore' }, 'Explore:a2'); // no Agent call seen for it
    let r = view(S, 18);
    expect(r.steps[0].helpers).toEqual([]);
    expect(r.steps[2].helpers).toEqual([]);
    expect(r.steps[1].helpers).toEqual([
      { id: 'a1', type: 'general-purpose', description: 'write the route tests', model: 'Opus', startedAt: at(16 + 1 / 60), stoppedAt: null },
      { id: 'a2', type: 'Explore', description: '', model: '', startedAt: at(17), stoppedAt: null },
    ]);
    ev(S, 20, 'subagent_stop', { agent_id: 'a2', agent_type: 'Explore', background_tasks: [{ id: 'a2', type: 'subagent', status: 'running', description: 'list the files', agent_type: 'Explore' }] }, 'Explore:a2');
    ev(S, 25, 'subagent_stop', { agent_id: 'a1', agent_type: 'general-purpose' }, 'general-purpose:a1');
    ev(S, 26, 'subagent_stop', { agent_id: 'zz' }, 'agent:zz'); // an internal helper CodeWorks never saw start
    r = view(S, 30);
    expect(r.steps[1].helpers).toEqual([
      { id: 'a1', type: 'general-purpose', description: 'write the route tests', model: 'Opus', startedAt: at(16 + 1 / 60), stoppedAt: at(25) },
      { id: 'a2', type: 'Explore', description: 'list the files', model: '', startedAt: at(17), stoppedAt: at(20) },
    ]);
  });

  it('a step running past its estimate is over; waiting for the owner and idle time are not work', () => {
    let r = view(S, 30);
    expect(r.steps[1]).toMatchObject({ state: 'running', workMin: 16, estimateMin: 5, over: true });
    expect(r.task!.eta.basis).toMatch(/step 2 is past its estimate/);
    ev(S, 31, 'permission_request', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
    r = view(S, 35);
    expect(r.steps[1]).toMatchObject({ state: 'waiting', workMin: 17 });
    ev(S, 36, 'post_tool_use', { tool_name: 'Bash', tool_input: { command: 'npm test' } });
    ev(S, 37, 'stop', {});
    r = view(S, 50);
    expect(r.steps[1]).toMatchObject({ state: 'paused', workMin: 18 });
    expect(r.quietMin).toBe(18); // the list hasn't moved for 18 min of work (not the 36 min on the clock)
  });

  it('the bridge mod gets the running step and how many open steps have no ETA line', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/mod/checklist', payload: { sessionId: S }, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ file: taskFile, exists: true, done: 1, total: 3, mtime: at(14), missing: 1, running: { n: 2, text: 'Build the route', workMin: 18, estimateMin: 5, who: 'Claude, with an Opus subagent writing its tests' } });
    // Without a checklist of its own (an external session) there is nothing to add.
    ev(U, 0, 'session_start', { cwd: demo });
    expect((await app.inject({ method: 'POST', url: '/api/mod/checklist', payload: { sessionId: U }, headers: { authorization: `Bearer ${HOOK_TOKEN}` }, remoteAddress: '127.0.0.1' })).json()).toEqual({ file: null });
  });

  it('ProgressTracker (the /progress route) gives the same estimate, with how it was worked out', () => {
    const v = t.ctx.sessions.get(S)!;
    const p = new ProgressTracker(t.ctx.kv).compute(v, null, at(50), demo);
    const r = view(S, 50);
    expect(trackerFor(t.ctx.kv)).toBe(todoTracker(t.ctx));
    expect(p.plan).toBeNull();
    expect(p.task).toEqual({
      done: 1, total: 3, percent: 33, etaMinutes: r.task!.eta.minutes, etaBasis: r.task!.eta.basis, source: 'step checklist',
      steps: [{ text: 'Write the parser', done: true }, { text: 'Build the route', done: false }, { text: 'Test it', done: false }],
    });
    expect(p.task!.etaBasis).not.toBe('');
  });

  it('a night with nobody working doesn\'t count: the step took 28 min of work, not a day', () => {
    ev(S, 1440, 'prompt', { prompt: 'carry on' });
    write(taskFile, tick(STEP1) + tick(STEP2) + STEP3 + STEP4 + STEP5, 1450);
    ev(S, 1450, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: taskFile } });
    const r = view(S, 1451);
    expect(r.steps.map((s) => s.state)).toEqual(['done', 'done', 'running', 'later', 'later']);
    expect(r.steps[1]).toMatchObject({ startedAt: at(14), finishedAt: at(1450), workMin: 28, over: true });
    expect(r.steps[2]).toMatchObject({ startedAt: at(1450), workMin: 1 });
    // No step left has an ETA line: all three at the pace of the two timed steps (12 and 28 min → 20 each), less the
    // minute step 3 has run.
    expect(r.task!.eta.minutes).toBe(59);
    expect(r.task!.eta.basis).toMatch(/3 steps left × about 20 min each, the pace of the last 2 steps/);
  });

  it('steps ticked together: the first takes the time, the others say they were ticked with it', () => {
    write(taskFile, tick(STEP1) + tick(STEP2) + tick(STEP3) + tick(STEP4) + tick(STEP5), 1470);
    ev(S, 1470, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: taskFile } });
    const r = view(S, 1471);
    expect(r.steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'done', 'done']);
    expect(r.steps[2]).toMatchObject({ startedAt: at(1450), finishedAt: at(1470), workMin: 20, tickedWith: null });
    expect(r.steps[3]).toMatchObject({ finishedAt: at(1470), workMin: 0, tickedWith: 3 });
    expect(r.steps[4]).toMatchObject({ finishedAt: at(1470), workMin: 0, tickedWith: 3 });
    expect(r.task).toMatchObject({ done: 5, total: 5, percent: 100 });
    expect(r.task!.eta).toEqual({ minutes: 0, basis: expect.stringMatching(/all 5 steps ticked/) });
  });

  it('a step already ticked when CodeWorks first sees the list is not timed', () => {
    const file = path.join(demo, '.codeworks', `task-${U.slice(0, 8)}.md`);
    t.ctx.sessions.get(U)!.taskFile = file;
    ev(U, 1, 'prompt', { prompt: 'go' });
    write(file, '- [x] Read the code\n- [ ] Fix it\n  - ETA: 15 min\n', 3);
    const r = view(U, 5);
    expect(r.steps[0]).toMatchObject({ state: 'done', startedAt: null, finishedAt: null, workMin: null, tickedWith: null });
    expect(r.steps[1]).toMatchObject({ state: 'running', startedAt: at(3), workMin: 2 });
    expect(r.task!.eta).toEqual({ minutes: 13, basis: expect.stringMatching(/Claude's estimate/) });
  });

  it("Claude's own to-do list wins when it changed last; it has no detail lines", () => {
    ev(W, 0, 'session_start', { cwd: demo });
    const v = t.ctx.sessions.get(W)!;
    const file = path.join(demo, '.codeworks', `task-${W.slice(0, 8)}.md`);
    v.taskFile = file;
    write(file, '- [ ] old step\n', 1);
    v.tasks = [{ id: '1', subject: 'Read', status: 'completed' }, { id: '2', subject: 'Fix', status: 'in_progress' }, { id: '3', subject: 'Test', status: 'pending' }];
    v.tasksAt = at(2);
    ev(W, 3, 'prompt', { prompt: 'go' });
    const r = view(W, 4);
    expect(r).toMatchObject({ source: "Claude's to-do list", file: null, changedAt: at(2) });
    expect(r.steps.map((s) => [s.text, s.state])).toEqual([['Read', 'done'], ['Fix', 'running'], ['Test', 'later']]);
    expect(r.steps[1].claude).toEqual({ when: '', how: '', who: '', eta: '' });
    expect(new ProgressTracker(t.ctx.kv).compute(v, null, at(4), demo).task).toMatchObject({ source: "Claude's to-do list", done: 1, total: 3 });
    expect(new ProgressTracker(t.ctx.kv).compute(v, null, at(4), demo).task?.steps).toBeUndefined();
  });

  it("Claude's own to-do list running a later task first: that task is the one timed, and the one listed before it waits for it", () => {
    ev(Y, 0, 'session_start', { cwd: demo });
    const v = t.ctx.sessions.get(Y)!;
    v.tasks = [{ id: '1', subject: 'Read', status: 'completed' }, { id: '2', subject: 'Fix', status: 'pending' }, { id: '3', subject: 'Test', status: 'in_progress' }];
    v.tasksAt = at(2);
    ev(Y, 2, 'prompt', { prompt: 'go' });
    const r = view(Y, 6);
    expect(r.steps.map((s) => [s.text, s.state])).toEqual([['Read', 'done'], ['Fix', 'later'], ['Test', 'running']]);
    expect(r.steps[2]).toMatchObject({ startedAt: at(2), workMin: 4 });
    expect(r.steps[1]).toMatchObject({ startedAt: null, workMin: null, startsInMin: null, startsInBasis: 'step 3 has no ETA line' });
  });

  it('a list written afresh for the next task starts afresh, even when it shares its first step with the last one', () => {
    const file = path.join(demo, '.codeworks', `task-${Z.slice(0, 8)}.md`);
    ev(Z, 0, 'session_start', { cwd: demo });
    t.ctx.sessions.get(Z)!.taskFile = file;
    ev(Z, 1, 'prompt', { prompt: 'first job' });
    write(file, '- [ ] Read the code\n- [ ] Fix the bug\n', 2);
    ev(Z, 2, 'post_tool_use', { tool_name: 'Write', tool_input: { file_path: file } });
    write(file, '- [x] Read the code\n- [x] Fix the bug\n', 30);
    ev(Z, 30, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: file } });
    ev(Z, 31, 'stop', {});
    ev(Z, 60, 'prompt', { prompt: 'next job' });
    write(file, '- [ ] Read the code\n  - ETA: 5 min\n- [ ] Add the route\n', 61);
    ev(Z, 61, 'post_tool_use', { tool_name: 'Write', tool_input: { file_path: file } });
    const r = view(Z, 64);
    expect(r.steps.map((s) => s.state)).toEqual(['running', 'later']);
    // Not 33 min (the last job's work and this one's), which would read as far past its 5 minutes.
    expect(r.steps[0]).toMatchObject({ startedAt: at(61), workMin: 3, estimateMin: 5, over: false });
  });
});

describe('between looks', () => {
  it('each tick is recorded when its event comes, so two ticks before anyone looks keep their own times', () => {
    const file = path.join(demo, '.codeworks', `task-${X.slice(0, 8)}.md`);
    ev(X, 0, 'session_start', { cwd: demo });
    t.ctx.sessions.get(X)!.taskFile = file;
    ev(X, 1, 'prompt', { prompt: 'go' });
    write(file, '- [ ] a\n- [ ] b\n- [ ] c\n', 2);
    ev(X, 2, 'post_tool_use', { tool_name: 'Write', tool_input: { file_path: file } });
    write(file, '- [x] a\n- [ ] b\n- [ ] c\n', 5);
    ev(X, 5, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: file } });
    write(file, '- [x] a\n- [x] b\n- [ ] c\n', 9);
    ev(X, 9, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: file } });
    const r = view(X, 10);
    expect(r.steps[0]).toMatchObject({ finishedAt: at(5), workMin: 3, tickedWith: null });
    expect(r.steps[1]).toMatchObject({ startedAt: at(5), finishedAt: at(9), workMin: 4, tickedWith: null });
    expect(r.steps[2]).toMatchObject({ state: 'running', startedAt: at(9), workMin: 1 });
  });

  it("an Agent call that never started isn't given to a later helper; the session's end stops its helpers", () => {
    ev(X, 11, 'pre_tool_use', { tool_name: 'Agent', tool_use_id: 'toolu_9', tool_input: { description: 'never ran', subagent_type: 'Plan' } });
    ev(X, 11.5, 'tool_failure', { tool_name: 'Agent', tool_use_id: 'toolu_9', tool_input: { description: 'never ran', subagent_type: 'Plan' }, error: 'denied' });
    ev(X, 12, 'subagent_start', { agent_id: 'b1', agent_type: 'Explore' }, 'Explore:b1');
    ev(X, 13, 'session_end', { reason: 'exit' });
    expect(view(X, 14).steps[2].helpers).toEqual([{ id: 'b1', type: 'Explore', description: '', model: '', startedAt: at(12), stoppedAt: at(13) }]);
  });
});

describe('the whole plan (PLAN.md)', () => {
  const PLAN = '# Plan\n## Build\n- [x] Set up the repo\n- [ ] Write the parser\n  - ETA: 30 min\n- [ ] Build the route\n## Later\n- [ ] Pair the phone\n  - Who: the owner (he pairs the phone in person)\n';

  it('open items with their lines; no estimate until an item is finished while CodeWorks watches', () => {
    write(planFile, PLAN, 0.5);
    ev(P, 0, 'session_start', { cwd: planDir });
    ev(P, 1, 'prompt', { prompt: 'work on the plan' });
    const r = view(P, 5);
    expect(r.plan).toMatchObject({ done: 1, total: 4, percent: 25, source: 'PLAN.md', file: planFile, sections: [{ name: 'Build', done: 1, total: 3 }, { name: 'Later', done: 0, total: 1 }] });
    expect(r.plan!.open).toEqual([
      { n: 2, text: 'Write the parser', section: 'Build', claude: { when: '', how: '', who: '', eta: '30 min' }, estimateMin: 30, waitsOnOwner: false },
      { n: 3, text: 'Build the route', section: 'Build', claude: { when: '', how: '', who: '', eta: '' }, estimateMin: null, waitsOnOwner: false },
      { n: 4, text: 'Pair the phone', section: 'Later', claude: { when: '', how: '', who: 'the owner (he pairs the phone in person)', eta: '' }, estimateMin: null, waitsOnOwner: true },
    ]);
    expect(r.plan!.eta.minutes).toBeNull();
    expect(r.plan!.eta.basis).toMatch(/no ETA line/);
    expect(r.plan!.eta.basis).toMatch(/waits on you/);
  });

  it("an item ticked while CodeWorks watches (an Edit of PLAN.md) sets the pace in the project's working time", () => {
    write(planFile, PLAN.replace('- [ ] Write the parser', '- [x] Write the parser'), 20);
    ev(P, 20, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: planFile } });
    const r = view(P, 21);
    // Open since the plan was first seen (0:30), finished at 20:00; the project worked from 1:00: 19 min.
    expect(r.plan).toMatchObject({ done: 2, total: 4 });
    expect(r.plan!.eta.minutes).toBe(19);
    expect(r.plan!.eta.basis).toMatch(/pace/);
    expect(r.plan!.eta.basis).toMatch(/waits on you/);
    const m = new ProgressTracker(t.ctx.kv).compute(t.ctx.sessions.get(P)!, planFile, at(21), planDir).plan;
    expect(m).toEqual({ done: 2, total: 4, percent: 50, etaMinutes: 19, etaBasis: r.plan!.eta.basis, source: 'PLAN.md' });
  });

  it('items that arrive already ticked are not completions (what froze the old estimate at 12 h)', () => {
    write(planFile, PLAN.replace('- [ ] Write the parser', '- [x] Write the parser') + '- [x] Done elsewhere\n- [x] And this\n', 22);
    ev(P, 22, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: planFile } });
    const r = view(P, 23);
    expect(r.plan).toMatchObject({ done: 4, total: 6 });
    expect(r.plan!.eta.minutes).toBe(19);
  });
});

describe('route and service', () => {
  it('GET /api/sessions/:id/todo: 404 for an unknown session, else the whole view', async () => {
    const H = { cookie: t.cookie };
    const no = await app.inject({ method: 'GET', url: '/api/sessions/nope/todo', headers: H });
    expect(no.statusCode).toBe(404);
    expect(no.json()).toEqual({ error: 'Unknown session' });
    expect((await app.inject({ method: 'GET', url: `/api/sessions/${S}/todo` })).statusCode).toBe(401); // browser login only
    const r = await app.inject({ method: 'GET', url: `/api/sessions/${S}/todo`, headers: H });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(Object.keys(b).sort()).toEqual(['changedAt', 'file', 'now', 'plan', 'quietMin', 'source', 'steps', 'task', 'track']);
    expect(b).toMatchObject({ source: 'step checklist', file: taskFile, plan: null, task: { done: 5, total: 5, eta: { minutes: 0 } } });
    // the old step flag goes out beside the new one only where the profile names it (home: one release; clean: never)
    const legacy = profile().legacyOwnerFields;
    expect(Object.keys(b.steps[0]).sort()).toEqual([...(legacy ? [legacy.waits] : []), 'claude', 'estimateMin', 'finishedAt', 'helpers', 'n', 'over', 'startedAt', 'startsInBasis', 'startsInMin', 'state', 'text', 'tickedWith', 'trackMin', 'waitsOnOwner', 'workMin'].sort());
    // one release of the old step flag beside the new one (lib/legacyOwnerFields.ts)
    const legacyWaits = legacy?.waits;
    if (legacyWaits) for (const st of b.steps) expect(st[legacyWaits]).toBe(st.waitsOnOwner);
    // The plan is the session's project's, found as the /progress route finds it.
    const p = (await app.inject({ method: 'GET', url: `/api/sessions/${P}/todo`, headers: H })).json();
    expect(p).toMatchObject({ source: null, task: null, steps: [], plan: { source: 'PLAN.md', file: planFile, done: 4, total: 6 } });
    expect(Object.keys(p.plan).sort()).toEqual(['done', 'eta', 'file', 'open', 'percent', 'sections', 'source', 'total']);
  });

  it('keeps its working-time clock in kv, and never lets an odd event into hook ingest', () => {
    const tr = todoTracker(t.ctx);
    expect(() => ev(S, 1500, 'post_tool_use', { tool_name: 'Agent', tool_response: 'not an object', tool_input: null })).not.toThrow();
    expect(() => tr.onEvent({ id: 1, ts: at(1501), session_id: S, project: 'demo', agent: 'main', kind: 'subagent_start', summary: '', payload: null })).not.toThrow();
    tr.save();
    const saved = t.ctx.kv.get<{ v: number; keys: Record<string, unknown> } | null>('todo:clock', null);
    expect(saved?.v).toBe(1);
    expect(Object.keys(saved!.keys)).toEqual(expect.arrayContaining([`s:${S}`, 'p:demo', `s:${P}`, 'p:plandemo']));
    // A new tracker on the same kv (a CodeWorks restart) picks the clock up again.
    expect(new TodoTracker(t.ctx.kv).clock.workMs(`s:${S}`, at(2), at(14), at(50))).toBe(12 * MIN);
  });

  it('a tracker without events (trackerFor on a bare kv) counts no working time: estimates come from Claude alone', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'bare-'));
    const file = path.join(dir, 'task.md');
    fs.writeFileSync(file, '- [ ] a\n  - ETA: 10 min\n- [ ] b\n  - ETA: 5 min\n');
    const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
    const v = newSession('bare', { cwd: dir, taskFile: file, startedAt: 0 });
    const p = new ProgressTracker(kv as never).compute(v, null);
    expect(p.task).toMatchObject({ done: 0, total: 2, etaMinutes: 15, source: 'step checklist' });
    expect(p.task!.etaBasis).toMatch(/Claude's estimates for the 2 steps left/);
  });
});

// The feature "One honest status line for every session": each running session's step in brief.
describe('GET /api/todo/steps and brief()', () => {
  it("brief(): the step being worked on out of how many, its text, and the work left with how it was worked out", () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'brief-'));
    const file = path.join(dir, 'task.md');
    fs.writeFileSync(file, '- [x] a\n- [ ] b\n  - ETA: 10 min\n- [ ] c\n  - ETA: 5 min\n');
    const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
    const tr = new TodoTracker(kv as never);
    const v = newSession('brief', { cwd: dir, taskFile: file, startedAt: 0 });
    expect(tr.brief(v, undefined)).toEqual({ n: 2, total: 3, done: 1, text: 'b', etaMinutes: 15, etaHow: "by Claude's estimates" });
    fs.writeFileSync(file, '- [x] a\n- [ ] b\n- [ ] c\n  - ETA: 5 min\n');
    expect(tr.brief(v, undefined)).toEqual({ n: 2, total: 3, done: 1, text: 'b', etaMinutes: null, etaHow: '' });
    fs.writeFileSync(file, '- [x] a\n- [x] b\n');
    expect(tr.brief(v, undefined)).toEqual({ n: null, total: 2, done: 2, text: '', etaMinutes: 0, etaHow: '' });
    expect(tr.brief(newSession('none', { cwd: path.join(dir, 'nowhere'), startedAt: 0 }), undefined)).toBeNull();
  });

  it('answers for every session that is still running, with the same numbers as its To-do & plan window', async () => {
    const H = { cookie: t.cookie };
    expect((await app.inject({ method: 'GET', url: '/api/todo/steps' })).statusCode).toBe(401); // browser login only
    const r = await app.inject({ method: 'GET', url: '/api/todo/steps', headers: H });
    expect(r.statusCode).toBe(200);
    const b = r.json() as { now: number; steps: Record<string, { n: number | null; total: number; etaMinutes: number | null }> };
    expect(typeof b.now).toBe('number');
    // W (Claude's own to-do list) is still running; X ended, so it is left out.
    expect(t.ctx.sessions.get(X)!.status).toBe('done');
    expect(b.steps[X]).toBeUndefined();
    const w = todoTracker(t.ctx).view(t.ctx.sessions.get(W)!, { planFile: null, projectRoot: demo });
    expect(b.steps[W]).toMatchObject({ total: w.task!.total, done: w.task!.done, etaMinutes: w.task!.eta.minutes });
    // A session with no list at all has no entry.
    expect(b.steps[P]).toBeUndefined();
  });
});

describe("the system prompt's checklist note", () => {
  it('asks for When/How/Who/ETA lines under each step, with the file in backticks', () => {
    expect(taskNote('/srv/www/demo/.codeworks/task-abcdef12.md')).toBe(
      "REQUIRED (the owner's standing rule): this session runs inside CodeWorks, and the owner follows your progress in its To-do & plan window. Before you start any task with more than one step, write its steps as a Markdown checklist to `/srv/www/demo/.codeworks/task-abcdef12.md` (replace the file for each new task). Under each step put four indented detail lines in plain words:\n" +
      '- [ ] Add the nightly cleanup script\n' +
      '  - When: after step 2\n' +
      '  - How: a bash script scripts/cleanup.sh, run by cron every night at 02:00\n' +
      '  - Who: Claude, with an Opus subagent writing its tests\n' +
      '  - ETA: 20 min\n' +
      `When is where the step falls (or what it waits for), How is what you will build or do, Who is you or the subagent (its type and model), ETA is how long the step itself should take once started. Tick each step (\`- [x]\`) as soon as you finish it, and keep the detail lines of the steps ahead true when the plan changes. Keep the file to the real steps and their details. If the project has PLAN.md (or docs/PLAN.md), keep its checkboxes current too; an item there may carry the same lines, and \`Who: ${owner()}\` marks one that waits on them. This is not optional: CodeWorks checks it during and after every turn that changes files.`,
    );
  });
});
