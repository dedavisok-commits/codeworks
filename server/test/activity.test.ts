import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ActivityClock, KEEP_MS, STALL_MS, projectKey, sessionKey, type ActivityJSON } from '../src/lib/activity.js';
import { normalizeHook } from '../src/lib/normalize.js';
import { SAMPLES, SAMPLES_HERE } from './fixtures.js';

const M = 60_000;
const T0 = Date.UTC(2026, 9, 12, 14, 0); // 14:00 UTC
const at = (min: number) => T0 + min * M;
type Ev = Parameters<ActivityClock['note']>[0];
/** An event `min` minutes after T0 in session `sid` of project demo. */
const ev = (min: number, kind: string, payload: Record<string, unknown> = {}, o: { sid?: string; agent?: string; project?: string } = {}): Ev => ({
  ts: at(min), session_id: o.sid ?? 'A', project: o.project ?? 'demo', agent: o.agent ?? 'main', kind, payload,
});
const feed = (c: ActivityClock, evs: Ev[]) => { for (const e of evs) c.note(e); return c; };
/** Work minutes on a key between two times (in minutes after T0), with "now" at the end of the range unless given. */
const work = (c: ActivityClock, key: string, from: number, to: number, now = to) => c.workMs(key, at(from), at(to), at(now)) / M;
const S = sessionKey('A');
const P = projectKey('demo');

describe('ActivityClock', () => {
  it('counts a turn from the prompt to Stop, and only that', () => {
    const c = feed(new ActivityClock(), [ev(0, 'prompt'), ev(1, 'pre_tool_use', { tool_name: 'Read' }), ev(2, 'post_tool_use', { tool_name: 'Read' })]);
    expect(c.working(S, at(5))).toBe(true);
    expect(c.working(P, at(5))).toBe(true);
    feed(c, [ev(10, 'stop')]);
    expect(c.working(S, at(11))).toBe(false);
    expect(c.working(P, at(11))).toBe(false);
    expect(work(c, S, -60, 60)).toBe(10);
    expect(work(c, S, 5, 8)).toBe(3);
    expect(work(c, P, -60, 60)).toBe(10);
  });

  it('an open turn counts up to now', () => {
    const c = feed(new ActivityClock(), [ev(0, 'prompt'), ev(4, 'pre_tool_use', { tool_name: 'Bash' })]);
    expect(work(c, S, 0, 60, 7)).toBe(7);
    expect(c.working(S, at(7))).toBe(true);
  });

  it('leaves out the time a permission question waits for the owner', () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt'), ev(1, 'pre_tool_use', { tool_name: 'Bash' }), ev(2, 'permission_request', { tool_name: 'Bash' }),
      ev(2.1, 'notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' }),
      ev(12, 'post_tool_use', { tool_name: 'Bash' }), ev(15, 'stop'),
    ]);
    expect(work(c, S, 0, 60)).toBe(5);
  });

  it('leaves out the time an AskUserQuestion card waits for the owner', () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt'), ev(3, 'pre_tool_use', { tool_name: 'AskUserQuestion' }),
      ev(20, 'post_tool_use', { tool_name: 'AskUserQuestion' }), ev(25, 'stop'),
    ]);
    expect(work(c, S, 0, 60)).toBe(8);
    expect(c.working(S, at(10))).toBe(false);
  });

  it('a notification-only wait and an idle notification stop the clock too', () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt'), ev(5, 'notification', { notification_type: 'elicitation_dialog' }), ev(9, 'post_tool_use', { tool_name: 'mcp__x' }),
      ev(10, 'notification', { notification_type: 'idle_prompt' }),
    ]);
    expect(work(c, S, 0, 60)).toBe(6);
  });

  it('auto-compaction keeps the turn going; a new or cleared session ends it', () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt'), ev(5, 'pre_compact', { trigger: 'auto' }), ev(6, 'session_start', { source: 'compact' }),
      ev(7, 'post_compact', { trigger: 'auto' }), ev(10, 'stop'),
    ]);
    expect(work(c, S, 0, 60)).toBe(10);
    const d = feed(new ActivityClock(), [ev(0, 'prompt'), ev(6, 'session_start', { source: 'clear' }), ev(30, 'notification', { notification_type: 'auth_success' })]);
    expect(work(d, S, 0, 60)).toBe(6);
  });

  it('a helper still running in the background after Stop keeps counting until it stops', () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt'), ev(1, 'pre_tool_use', { tool_name: 'Agent', tool_input: { run_in_background: true } }),
      ev(1, 'subagent_start', { agent_id: 'h1', agent_type: 'Explore' }, { agent: 'Explore:h1' }),
      ev(1, 'post_tool_use', { tool_name: 'Agent' }),
      ev(2, 'stop', { background_tasks: [{ id: 'h1', type: 'subagent', status: 'running' }] }),
      ev(5, 'pre_tool_use', { tool_name: 'Bash', agent_id: 'h1' }, { agent: 'Explore:h1' }),
      ev(6, 'post_tool_use', { tool_name: 'Bash', agent_id: 'h1' }, { agent: 'Explore:h1' }),
      ev(12, 'subagent_stop', { agent_id: 'h1', agent_type: 'Explore' }, { agent: 'Explore:h1' }),
    ]);
    expect(work(c, S, 0, 60)).toBe(12);
    expect(c.working(S, at(13))).toBe(false);
  });

  it('a helper that lost its SubagentStop stops counting at the Stop that no longer lists it', () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt'), ev(1, 'subagent_start', { agent_id: 'h1' }, { agent: 'agent:h1' }), ev(4, 'stop', { background_tasks: [] }),
    ]);
    expect(work(c, S, 0, 60)).toBe(4);
  });

  it('a workflow still running when the turn ends keeps the clock going, even between its helpers, until a turn end no longer lists it', () => {
    const wf = { id: 'w1', type: 'workflow', status: 'running', description: 'night build', name: 'night' };
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt'), ev(1, 'pre_tool_use', { tool_name: 'Workflow' }), ev(1, 'post_tool_use', { tool_name: 'Workflow' }),
      ev(2, 'subagent_start', { agent_id: 'h1' }, { agent: 'agent:h1' }),
      ev(3, 'stop', { background_tasks: [wf] }),
      ev(10, 'subagent_stop', { agent_id: 'h1' }, { agent: 'agent:h1' }),
      ev(12, 'subagent_start', { agent_id: 'h2' }, { agent: 'agent:h2' }),
      ev(20, 'pre_tool_use', { tool_name: 'Bash', agent_id: 'h2' }, { agent: 'agent:h2' }),
    ]);
    expect(c.working(S, at(21))).toBe(true);
    // The workflow finishes and wakes Claude; that turn's end no longer lists it, and h2 lost its SubagentStop.
    feed(c, [ev(25, 'prompt'), ev(26, 'stop', { background_tasks: [] })]);
    expect(work(c, S, 0, 60)).toBe(26);
    expect(c.working(S, at(27))).toBe(false);
    expect(c.toJSON().sessions.A.subs).toEqual([]);
  });

  it('a workflow held by the clock is kept across a restart (toJSON) and dropped at the turn end that no longer lists it', () => {
    const wf = (id: string) => ({ id, type: 'workflow', status: 'running', description: '' });
    const c = feed(new ActivityClock(), [ev(0, 'prompt'), ev(1, 'stop', { background_tasks: [wf('w1'), wf('w2')] })]);
    const d = new ActivityClock(c.toJSON());
    expect(d.toJSON().sessions.A.subs).toEqual(['workflow:w1', 'workflow:w2']);
    feed(d, [ev(5, 'prompt'), ev(6, 'stop', { background_tasks: [wf('w2')] })]);
    expect(d.toJSON().sessions.A.subs).toEqual(['workflow:w2']);
    expect(d.working(S, at(7))).toBe(true);
  });

  it('nights and idle days are not work', () => {
    const c = feed(new ActivityClock(), [
      ev(8 * 60, 'prompt'), ev(8 * 60 + 30, 'stop'), // 22:00-22:30 UTC
      ev(24 * 60, 'prompt'), ev(24 * 60 + 20, 'stop'), // 14:00-14:20 UTC the next day
      ev(3 * 24 * 60, 'prompt'), ev(3 * 24 * 60 + 10, 'stop'), // two idle days later
    ]);
    expect(work(c, S, 0, 4 * 24 * 60)).toBe(60);
    expect(work(c, P, 0, 4 * 24 * 60)).toBe(60);
  });

  it('a turn that goes silent counts 30 min at most (a hung session, a missed Stop)', () => {
    const c = feed(new ActivityClock(), [ev(0, 'prompt')]);
    expect(work(c, S, 0, 120)).toBe(30); // 2 h with nothing heard
    expect(c.working(S, at(30))).toBe(true);
    expect(c.working(S, at(31))).toBe(false);
    feed(c, [ev(120, 'stop')]);
    expect(work(c, S, 0, 200)).toBe(30);
    // A long tool call: 30 min after the last event, then from the event that ends it.
    const d = feed(new ActivityClock(), [ev(0, 'prompt'), ev(1, 'pre_tool_use', { tool_name: 'Bash' }), ev(121, 'post_tool_use', { tool_name: 'Bash' }), ev(122, 'stop')]);
    expect(work(d, S, 0, 200)).toBe(32);
  });

  it("counts a project's overlapping sessions once", () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt', {}, { sid: 'A' }), ev(10, 'prompt', {}, { sid: 'B' }), ev(30, 'stop', {}, { sid: 'A' }), ev(40, 'stop', {}, { sid: 'B' }),
      ev(50, 'prompt', {}, { sid: 'C', project: 'other' }), ev(55, 'stop', {}, { sid: 'C', project: 'other' }),
    ]);
    expect(work(c, sessionKey('A'), 0, 60)).toBe(30);
    expect(work(c, sessionKey('B'), 0, 60)).toBe(30);
    expect(work(c, P, 0, 60)).toBe(40);
    expect(work(c, projectKey('other'), 0, 60)).toBe(5);
  });

  it("one session's idle events never stretch another session's silent turn on the same project", () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt', {}, { sid: 'A' }), ev(1, 'pre_tool_use', { tool_name: 'Bash' }, { sid: 'A' }), // A starts a long command
      ev(10, 'prompt', {}, { sid: 'B' }), ev(12, 'stop', {}, { sid: 'B' }),
      ev(20, 'notification', { notification_type: 'idle_prompt' }, { sid: 'B' }),
      ev(41, 'post_tool_use', { tool_name: 'Bash' }, { sid: 'A' }), ev(42, 'stop', {}, { sid: 'A' }),
    ]);
    expect(work(c, sessionKey('A'), 0, 60)).toBe(32);
    expect(work(c, P, 0, 60)).toBe(32);
  });

  it('a session that moves to another project counts there from then on', () => {
    const c = feed(new ActivityClock(), [ev(0, 'prompt'), ev(10, 'cwd_changed', {}, { project: 'other' }), ev(15, 'stop', {}, { project: 'other' })]);
    expect(work(c, P, 0, 60)).toBe(10);
    expect(work(c, projectKey('other'), 0, 60)).toBe(5);
    expect(work(c, S, 0, 60)).toBe(15);
  });

  it('a session that ends or exits unexpectedly stops counting', () => {
    const c = feed(new ActivityClock(), [ev(0, 'prompt'), ev(3, 'session_end', { reason: 'other' })]);
    expect(work(c, S, 0, 60)).toBe(3);
    const d = feed(new ActivityClock(), [ev(0, 'prompt'), ev(4, 'cw_session_failed', { tmux: 'cw-x-1' })]);
    expect(work(d, S, 0, 60)).toBe(4);
  });

  it('only hook events count: usage readings and notes change nothing', () => {
    const c = new ActivityClock();
    expect(c.note(ev(0, 'usage', { inputTokens: 5 }))).toBe(false);
    expect(c.note(ev(0, 'note', { text: 'hi' }))).toBe(false);
    expect(c.note({ ...ev(0, 'prompt'), session_id: '' })).toBe(false);
    expect(c.note(ev(0, 'prompt'))).toBe(true);
    expect(c.note(ev(0, 'usage'))).toBe(false);
    expect(work(c, S, 0, 5)).toBe(5);
    expect(work(c, 's:unknown', 0, 5)).toBe(0);
    expect(c.working('s:unknown', at(1))).toBe(false);
  });

  it('merges spans less than a second apart', () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt'), ev(5, 'stop'), { ...ev(5, 'prompt'), ts: at(5) + 500 }, ev(9, 'stop'),
    ]);
    expect(c.toJSON().keys[S].closed).toEqual([[at(0), at(9)]]);
    expect(work(c, S, 0, 60)).toBe(9);
  });

  it('keeps a span whole when the system clock steps back', () => {
    const c = feed(new ActivityClock(), [ev(10, 'prompt'), ev(15, 'pre_tool_use', { tool_name: 'Bash' }), ev(12, 'stop'), ev(13, 'prompt'), ev(20, 'stop')]);
    expect(c.toJSON().keys[S].closed).toEqual([[at(10), at(20)]]);
  });

  it('survives a JSON round trip and carries on the same', () => {
    const evs = [
      ev(0, 'prompt'), ev(1, 'subagent_start', { agent_id: 'h1' }, { agent: 'x:h1' }), ev(2, 'permission_request'),
      ev(4, 'post_tool_use', { tool_name: 'Bash' }), ev(6, 'prompt', {}, { sid: 'B' }),
    ];
    const rest = [ev(9, 'subagent_stop', { agent_id: 'h1' }, { agent: 'x:h1' }), ev(11, 'stop'), ev(13, 'stop', {}, { sid: 'B' })];
    const a = feed(new ActivityClock(), evs);
    const json = JSON.parse(JSON.stringify(a.toJSON())) as ActivityJSON;
    expect(json.v).toBe(1);
    expect(json.sessions.A).toEqual({ project: 'demo', turn: true, subs: ['h1'], waiting: false });
    const b = new ActivityClock(json);
    expect(b.toJSON()).toEqual(a.toJSON());
    feed(a, rest); feed(b, rest);
    expect(b.toJSON()).toEqual(a.toJSON());
    expect(work(b, S, 0, 60)).toBe(9);
    expect(work(b, P, 0, 60)).toBe(11);
    // Anything else saved under the key starts afresh.
    expect(new ActivityClock({ v: 2 } as never).toJSON()).toEqual({ v: 1, sessions: {}, keys: {} });
    expect(new ActivityClock(null).toJSON()).toEqual({ v: 1, sessions: {}, keys: {} });
    // Any session id round-trips as data.
    const odd = feed(new ActivityClock(), [ev(0, 'prompt', {}, { sid: '__proto__' })]);
    const back = new ActivityClock(JSON.parse(JSON.stringify(odd.toJSON())) as ActivityJSON);
    expect(Object.keys(back.toJSON().sessions)).toEqual(['__proto__']);
    expect(back.working(sessionKey('__proto__'), at(1))).toBe(true);
  });

  it('prune closes silent spans, forgets spans older than 14 days, and drops what is left empty', () => {
    const c = feed(new ActivityClock(), [
      ev(0, 'prompt', {}, { sid: 'old' }), ev(10, 'stop', {}, { sid: 'old' }),
      ev(0, 'prompt', {}, { sid: 'hung', project: 'x' }), // never heard from again
    ]);
    const day = 24 * 60;
    feed(c, [ev(20 * day, 'prompt', {}, { sid: 'new' }), ev(20 * day + 5, 'stop', {}, { sid: 'new' })]);
    c.prune(at(20 * day + 6));
    const j = c.toJSON();
    expect(Object.keys(j.keys).sort()).toEqual([projectKey('demo'), sessionKey('new')]);
    expect(Object.keys(j.sessions)).toEqual(['new']);
    expect(j.keys[P].closed).toEqual([[at(20 * day), at(20 * day + 5)]]);
    // A silent open span is closed at its last event plus 30 min, and kept while it is recent.
    const d = feed(new ActivityClock(), [ev(0, 'prompt')]);
    d.prune(at(60));
    expect(d.toJSON().keys[S]).toEqual({ closed: [[at(0), at(0) + STALL_MS]], openSince: null, lastAt: at(0) });
    expect(work(d, S, 0, 120)).toBe(30);
    d.prune(at(0) + KEEP_MS + STALL_MS + M);
    expect(d.toJSON()).toEqual({ v: 1, sessions: {}, keys: {} });
  });

  it.skipIf(!SAMPLES_HERE)("measures the real captured session: three turns, the permission wait left out", () => {
    const lines = fs.readFileSync(path.join(SAMPLES, 'hooks', 'all-events.jsonl'), 'utf8').split('\n').filter(Boolean);
    const evs = lines.map((l) => { const o = JSON.parse(l) as { at: number; body: Record<string, unknown> }; return normalizeHook(o.body, ['/srv/www'], o.at); });
    const c = new ActivityClock();
    for (const e of evs) c.note(e);
    const first = evs[0].ts, last = evs[evs.length - 1].ts;
    const ts = (name: string, n = 1) => evs.filter((e) => e.kind === name)[n - 1].ts;
    // prompt → PermissionRequest, PostToolUse after the answer → Stop, the third prompt → Stop
    const expected = (ts('permission_request') - first) + (ts('stop', 1) - ts('post_tool_use', 8)) + (ts('stop', 2) - ts('prompt', 4));
    expect(evs.filter((e) => e.kind === 'post_tool_use')[7]).toMatchObject({ agent: 'main', payload: { tool_name: 'Bash' } });
    expect(c.workMs(sessionKey(evs[0].session_id), first, last, last)).toBe(expected);
    expect(c.workMs(projectKey(evs[0].project), first, last, last)).toBe(expected);
    expect(expected).toBe(16_747);
    expect(c.working(sessionKey(evs[0].session_id), last)).toBe(false);
  });
});
