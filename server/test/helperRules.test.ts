import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { carriesOn, stillRunning, takeAsked, type AskedHelper } from '../src/lib/helperRules.js';
import { applyEvent, newSession } from '../src/lib/state.js';
import { Sessions } from '../src/services/sessions.js';
import { todoTracker, type TodoView } from '../src/services/todo.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The feature "Show each helper's task; clear helpers that stopped": the end of each turn lists the background work still
// running; a helper it doesn't carry on is closed out (marked "no stop signal seen" in To-do & plan), a workflow's helpers
// count as running while it runs, and each running helper shows the task it was given.

const sub = (id: string, description = '') => ({ id, type: 'subagent', status: 'running', description, agent_type: 'general-purpose' });
const workflow = (id: string) => ({ id, type: 'workflow', status: 'running', description: 'night build', name: 'night' });

describe('the shared rule (lib/helperRules.ts)', () => {
  it('reads the helpers and workflows a turn end lists as still running; no list means nothing can be closed out', () => {
    expect(stillRunning({})).toBeNull();
    expect(stillRunning({ background_tasks: 'x' })).toBeNull();
    const r = stillRunning({ background_tasks: [sub('a1', 'write the tests'), { id: 'b1', type: 'shell', status: 'running', command: 'npm run dev' }, workflow('w1'), sub('a9'), { ...sub('a3'), status: 'completed' }, null, { type: 'subagent' }] })!;
    expect([...r.helpers]).toEqual([['a1', 'write the tests'], ['a9', '']]);
    expect(r.workflows).toEqual(['w1']);
  });

  it('a helper carries on when the list names it, or while any workflow runs', () => {
    const plain = stillRunning({ background_tasks: [sub('a1')] })!;
    expect(carriesOn('a1', plain)).toBe(true);
    expect(carriesOn('a2', plain)).toBe(false);
    const wf = stillRunning({ background_tasks: [workflow('w1')] })!;
    expect(carriesOn('a2', wf)).toBe(true);
    expect(carriesOn('a2', stillRunning({ background_tasks: [] })!)).toBe(false);
  });

  it('a started helper takes the first waiting call of its type, else the first waiting call', () => {
    const q: AskedHelper[] = [
      { toolUseId: 't1', description: 'look around', type: 'Explore', model: '' },
      { toolUseId: 't2', description: 'build it', type: 'general-purpose', model: '' },
    ];
    expect(takeAsked(q, 'general-purpose')?.description).toBe('build it');
    expect(takeAsked(q, 'Plan')?.description).toBe('look around');
    expect(takeAsked(q, 'Plan')).toBeUndefined();
  });
});

describe('the session\'s running helpers (Status & helpers, the helper count, Restart with Bypass)', () => {
  const ev = (ts: number, kind: string, payload: Record<string, unknown> = {}, agent = 'main') =>
    ({ id: ts, ts, session_id: 'x', project: '', agent, kind, summary: kind, payload });
  const started = () => {
    const s = newSession('x', {}, 0);
    applyEvent(s, ev(1, 'prompt'));
    applyEvent(s, ev(2, 'subagent_start', { agent_id: 'a1', agent_type: 'general-purpose' }, 'general-purpose:a1'));
    applyEvent(s, ev(3, 'subagent_start', { agent_id: 'a2', agent_type: 'Explore' }, 'Explore:a2'));
    return s;
  };

  it('a turn end closes out the helpers it no longer lists, and gives a listed one its task if none was seen', () => {
    const s = started();
    applyEvent(s, ev(4, 'stop', { background_tasks: [sub('a2', 'list the files')] }));
    expect(s.subagents.map((a) => [a.id, a.description])).toEqual([['a2', 'list the files']]);
    applyEvent(s, ev(5, 'stop', { background_tasks: [] }));
    expect(s.subagents).toEqual([]);
  });

  it('while a workflow runs, every helper counts as still running', () => {
    const s = started();
    applyEvent(s, ev(4, 'stop', { background_tasks: [workflow('w1')] }));
    expect(s.subagents.map((a) => a.id)).toEqual(['a1', 'a2']);
    applyEvent(s, ev(9, 'stop', { background_tasks: [] })); // the workflow ended: its helpers' stop signals never came
    expect(s.subagents).toEqual([]);
  });

  it('a turn end with no list (an older Claude Code), or a helper\'s own Stop, closes nothing out', () => {
    const s = started();
    applyEvent(s, ev(4, 'stop', {}));
    expect(s.subagents).toHaveLength(2);
    applyEvent(s, ev(5, 'stop', { background_tasks: [] }, 'general-purpose:a1'));
    expect(s.subagents).toHaveLength(2);
    applyEvent(s, ev(6, 'stop_failure', { background_tasks: [] }));
    expect(s.subagents).toEqual([]);
  });

  it('a nested helper (started by a background one, never in the turn end\'s list) keeps running through a turn end that lists only its parent', () => {
    const s = started(); // a1 the background parent, a2 the helper it started
    s.subagents[1].description = 'list the files';
    applyEvent(s, ev(4, 'stop', { background_tasks: [sub('a1', 'build it')] }));
    expect(s.subagents.map((a) => a.id)).toEqual(['a1']);
    // a2's own tool call: alive after all, back with its type and task (activity from the call).
    applyEvent(s, ev(5, 'pre_tool_use', { agent_id: 'a2', tool_name: 'Grep' }, 'Explore:a2'));
    expect(s.subagents.map((a) => [a.id, a.type, a.description, a.startedAt])).toEqual([['a1', 'general-purpose', 'build it', 2], ['a2', 'Explore', 'list the files', 3]]);
    // Closed out again at the next turn end, and back again on its result.
    applyEvent(s, ev(6, 'stop', { background_tasks: [sub('a1')] }));
    applyEvent(s, ev(7, 'post_tool_use', { agent_id: 'a2', tool_name: 'Grep' }, 'Explore:a2'));
    expect(s.subagents.map((a) => a.id)).toEqual(['a1', 'a2']);
    // Its own stopped signal ends it for good: a late tool event doesn't bring it back, nor one from a helper never seen.
    applyEvent(s, ev(8, 'subagent_stop', { agent_id: 'a2' }, 'Explore:a2'));
    applyEvent(s, ev(9, 'post_tool_use', { agent_id: 'a2', tool_name: 'Grep' }, 'Explore:a2'));
    applyEvent(s, ev(9, 'pre_tool_use', { agent_id: 'zz', tool_name: 'Grep' }, 'agent:zz'));
    expect(s.subagents.map((a) => a.id)).toEqual(['a1']);
  });
});

const MIN = 60_000;
const T = Math.floor(Date.now() / MIN) * MIN - 3 * 86_400_000;
const at = (min: number) => T + Math.round(min * MIN);
const A = 'aa000001-0000-4000-8000-000000000001'; // tasks filled in from the Agent calls
const B = 'bb000002-0000-4000-8000-000000000002'; // closed out at a turn's end
const C = 'cc000003-0000-4000-8000-000000000003'; // a workflow's helpers

let t: TestCtx;
let tmp: string;
let demo: string;

const ev = (id: string, min: number, kind: string, payload: Record<string, unknown> = {}, agent = 'main') =>
  t.ctx.sessions.ingest({ ts: at(min), session_id: id, project: 'demo', agent, kind, summary: kind, payload });
const agentCall = (id: string, min: number, toolUseId: string, description: string, type = 'general-purpose') =>
  ev(id, min, 'pre_tool_use', { tool_name: 'Agent', tool_use_id: toolUseId, tool_input: { description, prompt: '…', subagent_type: type, run_in_background: true } });
const launched = (id: string, min: number, toolUseId: string, agentId: string, description: string) =>
  ev(id, min, 'post_tool_use', { tool_name: 'Agent', tool_use_id: toolUseId, tool_input: { description }, tool_response: { isAsync: true, status: 'async_launched', agentId, description, resolvedModel: 'claude-opus-5-5' } });
const start = (id: string, min: number, agentId: string, type = 'general-purpose') => ev(id, min, 'subagent_start', { agent_id: agentId, agent_type: type }, `${type}:${agentId}`);
/** A session with a one-step checklist (so the To-do & plan window has a step for helpers to show on). */
const begin = (id: string) => {
  ev(id, 0, 'session_start', { cwd: demo, source: 'startup' });
  const file = path.join(demo, '.codeworks', `task-${id.slice(0, 8)}.md`);
  fs.writeFileSync(file, '- [ ] Build it\n');
  fs.utimesSync(file, new Date(at(1)), new Date(at(1)));
  t.ctx.sessions.get(id)!.taskFile = file;
  ev(id, 1, 'prompt', { prompt: 'build it' });
};
const helpers = (id: string, min: number) => {
  const v = t.ctx.sessions.get(id)!;
  const r: TodoView = todoTracker(t.ctx).view(v, { planFile: null, projectRoot: demo, now: at(min) });
  return r.steps[0].helpers;
};

beforeAll(() => {
  t = makeCtx();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhelpers-')));
  demo = path.join(tmp, 'demo');
  fs.mkdirSync(path.join(demo, '.codeworks'), { recursive: true });
  t.ctx.snapshot.projects = [{ name: 'demo', path: demo, root: tmp }];
  todoTracker(t.ctx);
});
afterAll(async () => { await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('each running helper shows the task it was given (Status & helpers)', () => {
  it('from the Agent call that started it, matched as To-do & plan matches them', () => {
    begin(A);
    agentCall(A, 2, 'toolu_1', 'write the route tests');
    agentCall(A, 2, 'toolu_2', 'look around the code', 'Explore');
    start(A, 2.1, 'a2', 'Explore');
    start(A, 2.2, 'a1');
    start(A, 3, 'a3'); // no Agent call seen for it
    const subs = t.ctx.sessions.get(A)!.subagents;
    expect(subs.map((a) => [a.id, a.description])).toEqual([['a2', 'look around the code'], ['a1', 'write the route tests'], ['a3', '']]);
    // The call's reply names the helper it started: one with no task yet gets it from there.
    agentCall(A, 4, 'toolu_4', 'check the build');
    launched(A, 4.1, 'toolu_4', 'a3', 'check the build');
    expect(t.ctx.sessions.get(A)!.subagents.find((a) => a.id === 'a3')?.description).toBe('check the build');
    // What would stop on a restart names each helper by its task.
    expect(t.ctx.sessions.backgroundWork(A)).toEqual(['subagent: look around the code', 'subagent: write the route tests', 'subagent: check the build']);
  });
});

describe('helpers whose stopped signal never came are closed out at the turn\'s end (To-do & plan, the helper count)', () => {
  it('one the turn end no longer lists is closed out and marked; a listed one keeps running; a late signal still counts', () => {
    begin(B);
    agentCall(B, 2, 'toolu_1', 'write the route tests');
    start(B, 2, 'b1');
    launched(B, 2, 'toolu_1', 'b1', 'write the route tests');
    start(B, 3, 'b2', 'Explore');
    ev(B, 5, 'stop', { background_tasks: [sub('b2', 'list the files')] });
    expect(t.ctx.sessions.get(B)!.subagents.map((a) => a.id)).toEqual(['b2']);
    expect(t.ctx.sessions.backgroundWork(B)).toEqual(['subagent: list the files']);
    expect(helpers(B, 6)).toEqual([
      { id: 'b1', type: 'general-purpose', description: 'write the route tests', model: 'Opus', startedAt: at(2), stoppedAt: at(5), noStopSignal: true },
      { id: 'b2', type: 'Explore', description: 'list the files', model: '', startedAt: at(3), stoppedAt: null },
    ]);
    // b1's own signal turns up after all: its real time replaces the mark.
    ev(B, 7, 'subagent_stop', { agent_id: 'b1', agent_type: 'general-purpose' }, 'general-purpose:b1');
    expect(helpers(B, 8)[0]).toEqual({ id: 'b1', type: 'general-purpose', description: 'write the route tests', model: 'Opus', startedAt: at(2), stoppedAt: at(7) });
    // A turn end without a list closes nothing out.
    ev(B, 9, 'stop', {});
    expect(helpers(B, 10)[1].stoppedAt).toBeNull();
  });

  it('a nested helper closed out at a turn end that lists only its parent runs on, unmarked, once it shows it is alive', () => {
    const D = 'dd000004-0000-4000-8000-000000000004';
    begin(D);
    agentCall(D, 2, 'toolu_1', 'build the feature');
    start(D, 2, 'd1');
    start(D, 3, 'd2', 'Explore'); // started by d1: Claude Code never lists it at a turn's end
    ev(D, 5, 'stop', { background_tasks: [sub('d1', 'build the feature')] });
    expect(helpers(D, 6)[1]).toMatchObject({ id: 'd2', stoppedAt: at(5), noStopSignal: true });
    ev(D, 7, 'pre_tool_use', { agent_id: 'd2', tool_name: 'Read' }, 'Explore:d2');
    expect(helpers(D, 8)[1]).toEqual({ id: 'd2', type: 'Explore', description: '', model: '', startedAt: at(3), stoppedAt: null });
    expect(t.ctx.sessions.get(D)!.subagents.map((a) => a.id)).toEqual(['d1', 'd2']);
    ev(D, 9, 'subagent_stop', { agent_id: 'd2', agent_type: 'Explore' }, 'Explore:d2');
    expect(helpers(D, 10)[1].stoppedAt).toBe(at(9));
  });

  it('a workflow\'s helpers count as running while it runs, then are closed out once a turn end no longer lists it', () => {
    begin(C);
    start(C, 2, 'c1');
    start(C, 3, 'c2', 'Explore');
    ev(C, 4, 'stop', { background_tasks: [workflow('w1')] });
    expect(t.ctx.sessions.get(C)!.subagents.map((a) => a.id)).toEqual(['c1', 'c2']);
    expect(helpers(C, 5).map((h) => h.stoppedAt)).toEqual([null, null]);
    ev(C, 30, 'stop', { background_tasks: [] });
    expect(t.ctx.sessions.get(C)!.subagents).toEqual([]);
    expect(helpers(C, 31).map((h) => [h.stoppedAt, h.noStopSignal])).toEqual([[at(30), true], [at(30), true]]);
  });
});

describe('the Agent calls waiting for their helper are not kept for sessions the list forgot', () => {
  const kvStore = () => { const m = new Map<string, unknown>(); return { get: (k: string, d: unknown) => (m.has(k) ? m.get(k) : d), set: (k: string, v: unknown) => { m.set(k, v); } }; };
  const make = () => {
    const tmux = { list: async () => [] }; // a stand-in: no real tmux is asked
    const events = { add: (e: unknown) => ({ ...(e as object), id: 1 }) };
    const bus = { emitEvent() {}, emit() {}, broadcast() {} };
    const settings = { allowBypass: false, projectRoots: [] };
    return new Sessions(events as never, kvStore() as never, bus as never, tmux as never, { get: () => settings } as never, os.tmpdir(), {});
  };
  const sid = (n: number) => `ee${String(n).padStart(6, '0')}-0000-4000-8000-000000000000`;
  const ask = (s: Sessions, id: string, ts: number) =>
    s.ingest({ ts, session_id: id, project: '', agent: 'main', kind: 'pre_tool_use', summary: 'Agent', payload: { tool_name: 'Agent', tool_use_id: `toolu_${id}`, tool_input: { description: 'the task', subagent_type: 'general-purpose' } } });
  const startIn = (s: Sessions, id: string, ts: number) =>
    s.ingest({ ts, session_id: id, project: '', agent: 'general-purpose:h1', kind: 'subagent_start', summary: 'started', payload: { agent_id: 'h1', agent_type: 'general-purpose' } });
  const asked = (s: Sessions) => (s as unknown as { askedHelpers: Map<string, unknown> }).askedHelpers;

  it('a session forgotten after a day takes its waiting calls with it', async () => {
    const s = make();
    const old = Date.now() - 25 * 3600_000;
    ask(s, sid(1), old);
    ask(s, sid(2), Date.now());
    await s.reconcile();
    expect(s.get(sid(1))).toBeUndefined();
    expect([...asked(s).keys()]).toEqual([sid(2)]);
    // It comes back (a late hook event): its old call is gone, so it can't name a new helper's task.
    startIn(s, sid(1), Date.now());
    expect(s.get(sid(1))!.subagents.map((a) => a.description)).toEqual(['']);
  });

  it('at most 200 sessions keep waiting calls; the least recently asked go first', () => {
    const s = make();
    const now = Date.now();
    for (let n = 0; n <= 200; n++) ask(s, sid(n), now + n);
    expect(asked(s).size).toBe(200);
    expect(asked(s).has(sid(0))).toBe(false);
    startIn(s, sid(1), now + 300);
    expect(s.get(sid(1))!.subagents.map((a) => a.description)).toEqual(['the task']);
  });
});
