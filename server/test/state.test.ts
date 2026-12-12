import { describe, it, expect } from 'vitest';
import { normalizeHook } from '../src/lib/normalize.js';
import { applyEvent, applyAgentState, newSession } from '../src/lib/state.js';
import { allHooks, SAMPLES_HERE } from './fixtures.js';
import { testProject } from './testProject.js';

const ROOTS = ['/srv/www'];
const ev = (b: Record<string, unknown>, id: number) => ({ ...normalizeHook(b, ROOTS, id * 1000), id });

describe('session state machine over the real captured session', () => {
  it.skipIf(!SAMPLES_HERE)('walks working → needs_input → working → idle → done with subagents tracked', () => {
    const hooks = allHooks();
    const s = newSession(String(hooks[0].session_id), {}, 0);
    const seen: string[] = [];
    let maxSubs = 0;
    hooks.forEach((b, i) => {
      applyEvent(s, ev(b, i + 1));
      if (seen.at(-1) !== s.status) seen.push(s.status);
      maxSubs = Math.max(maxSubs, s.subagents.length);
      if (b.hook_event_name === 'PermissionRequest') {
        expect(s.status).toBe('needs_input');
        expect(s.needs?.tool).toBe('Bash');
        expect(s.needs?.detail).toContain('echo "edited"');
      }
    });
    expect(maxSubs).toBe(2);
    expect(seen).toEqual(['working', 'needs_input', 'working', 'idle', 'working', 'idle', 'done']);
    expect(s.subagents).toEqual([]);
    // A this server session's hooks say what its permission prompts are for: no pending tool calls are kept for it.
    expect('pendingTools' in s).toBe(false);
  });

  it('Notification after PermissionRequest keeps the richer detail', () => {
    const s = newSession('x', {}, 0);
    applyEvent(s, { id: 1, ts: 1, session_id: 'x', project: '', agent: 'main', kind: 'permission_request', summary: 'Asking permission: Running: ls', payload: { tool_name: 'Bash', tool_input: { command: 'ls' } } });
    applyEvent(s, { id: 2, ts: 2, session_id: 'x', project: '', agent: 'main', kind: 'notification', summary: 'Claude needs your permission', payload: { notification_type: 'permission_prompt', message: 'Claude needs your permission' } });
    expect(s.needs).toMatchObject({ kind: 'permission_request', detail: 'ls' });
  });

  it('tracks TodoWrite and Task tools', () => {
    const s = newSession('x', {}, 0);
    applyEvent(s, { id: 1, ts: 1, session_id: 'x', project: '', agent: 'main', kind: 'pre_tool_use', summary: '', payload: { tool_name: 'TodoWrite', tool_input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] } } });
    expect(s.tasks.map((t) => t.status)).toEqual(['completed', 'in_progress']);
    applyEvent(s, { id: 2, ts: 2, session_id: 'x', project: '', agent: 'main', kind: 'task_created', summary: 'Task added: c', payload: { task_id: '9', task_subject: 'c' } });
    applyEvent(s, { id: 3, ts: 3, session_id: 'x', project: '', agent: 'main', kind: 'task_completed', summary: '', payload: { task_id: '9' } });
    expect(s.tasks.find((t) => t.id === '9')?.status).toBe('completed');
  });

  it('folds claude agents states', () => {
    const s = newSession('x', {}, 0);
    applyAgentState(s, 'blocked', 5, 'permission');
    expect(s).toMatchObject({ status: 'needs_input', needs: { message: 'permission' } });
    applyAgentState(s, 'failed', 6);
    expect(s.status).toBe('failed');
    applyAgentState(s, 'done', 7);
    expect(s.status).toBe('done');
  });
});

import { Sessions } from '../src/services/sessions.js';
describe("a tool call read from a box session's log while its screen shows a question", () => {
  const pre = (id: string, ts: number) => ({ id: ts, ts, session_id: 'b', project: 'lamp2:blog', agent: 'main', kind: 'pre_tool_use', summary: `Bash: step ${id}`, payload: { tool_use_id: id, tool_name: 'Bash' } });
  const asking = (host?: string) => {
    const s = newSession('b', host ? { host } : {}, 0);
    applyEvent(s, pre('t1', 1));
    // Raised from the box's screen (Sessions.applyScreenPrompt): no hook says it on a box.
    s.status = 'needs_input'; s.since = 2;
    s.needs = { kind: 'screen_prompt', message: 'Allow: Bash: step t1', at: 2 };
    return s;
  };

  it("a box session keeps its screen-raised needs-you (never needs_input with nothing it needs)", () => {
    const s = asking('lamp2');
    applyEvent(s, pre('t2', 3)); // a line copied late, or a tool call from before the question
    expect(s.status).toBe('needs_input');
    expect(s.needs).toMatchObject({ kind: 'screen_prompt', message: 'Allow: Bash: step t1' });
    expect(s.pendingTools?.map((t) => t.id)).toEqual(['t1', 't2']);
  });

  it('a this server session is as before: a new tool call means the turn moved on (hook-driven)', () => {
    const s = asking();
    applyEvent(s, pre('t2', 3));
    expect(s.needs).toBeUndefined();
    expect(s.status).toBe('needs_input'); // its hooks (PostToolUse, Stop) move the status on, as they always did
    expect('pendingTools' in s).toBe(false);
  });
});

describe('reapMissing', () => {
  it('marks stale external sessions done, keeps live and tmux-hosted ones', () => {
    const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
    const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, broadcast() {} } as never, {} as never, { get: () => ({ projectRoots: [] }) } as never);
    s.ingest({ ts: 0, session_id: 'dead', project: 'p', agent: 'main', kind: 'permission_request', summary: 'x', payload: {} });
    s.ingest({ ts: 0, session_id: 'live', project: 'p', agent: 'main', kind: 'permission_request', summary: 'x', payload: {} });
    s.reapMissing(new Set(['live']), 10 * 60_000);
    expect(s.get('dead')?.status).toBe('done');
    expect(s.get('live')?.status).toBe('needs_input');
  });
});

describe('snapshot opt-out', () => {
  it('adds the skip-snapshot note only when snapshot is false', async () => {
    const { skipSnapshotNote } = await import('../src/services/sessions.js');
    const argvs: string[][] = [];
    const tmux = { nextName: async () => 'cw-test-9', create: async (_n: string, _c: string, argv: string[]) => { argvs.push(argv); } };
    const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
    const tp = testProject(); // a throwaway project (never a real folder of this machine)
    const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, broadcast() {} } as never, tmux as never, { get: () => ({ projectRoots: [tp.root] }) } as never);
    await s.start({ project: tp.project });
    await s.start({ project: tp.project, snapshot: false });
    const appended = (a: string[]) => a[a.indexOf('--append-system-prompt') + 1];
    if (skipSnapshotNote()) { // the clean edition has no such note
      expect(appended(argvs[0])).not.toContain(skipSnapshotNote());
      expect(appended(argvs[1])).toContain(skipSnapshotNote());
    }
    expect(appended(argvs[0])).toMatch(/\.codeworks\/task-[0-9a-f]{8}\.md/);
  });
});

// The feature "One honest status line for every session": the main thread's tool call running now and when it started,
// which the line counts from ("Running: npm test · 6 min").
describe('the tool call running now', () => {
  const e = (ts: number, kind: string, payload: Record<string, unknown> = {}, agent = 'main', summary = kind) => ({ id: ts, ts, session_id: 'x', project: '', agent, kind, summary, payload });
  it('starts at its PreToolUse and ends at its PostToolUse or failure', () => {
    const s = newSession('x', {}, 0);
    applyEvent(s, e(1, 'prompt', { prompt: 'go' }));
    expect(s.running).toBeUndefined();
    applyEvent(s, e(2, 'pre_tool_use', { tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: 'npm test' } }, 'main', 'Running: npm test'));
    expect(s.running).toEqual({ summary: 'Running: npm test', at: 2, id: 't1' });
    applyEvent(s, e(3, 'post_tool_use', { tool_name: 'Bash', tool_use_id: 't1' }));
    expect(s.running).toBeUndefined();
    applyEvent(s, e(4, 'pre_tool_use', { tool_name: 'Bash', tool_use_id: 't2' }, 'main', 'Running: false'));
    applyEvent(s, e(5, 'tool_failure', { tool_name: 'Bash', tool_use_id: 't2' }));
    expect(s.running).toBeUndefined();
  });
  it("a helper's tool calls never count, and an earlier call ending leaves a later one running", () => {
    const s = newSession('x', {}, 0);
    applyEvent(s, e(1, 'pre_tool_use', { tool_name: 'Read', tool_use_id: 'a' }, 'main', 'Reading a.ts'));
    applyEvent(s, e(2, 'pre_tool_use', { tool_name: 'Read', tool_use_id: 'b' }, 'main', 'Reading b.ts'));
    applyEvent(s, e(3, 'pre_tool_use', { tool_name: 'Grep', tool_use_id: 'h1', agent_id: 'h' }, 'h', 'Searching'));
    expect(s.running).toEqual({ summary: 'Reading b.ts', at: 2, id: 'b' });
    applyEvent(s, e(4, 'post_tool_use', { tool_name: 'Grep', tool_use_id: 'h1', agent_id: 'h' }, 'h'));
    applyEvent(s, e(5, 'post_tool_use', { tool_name: 'Read', tool_use_id: 'a' }));
    expect(s.running).toEqual({ summary: 'Reading b.ts', at: 2, id: 'b' });
  });
  it("keeps a question's text, one line", () => {
    const s = newSession('x', {}, 0);
    applyEvent(s, e(1, 'pre_tool_use', { tool_name: 'AskUserQuestion', tool_use_id: 'q', tool_input: { questions: [{ question: 'Which\n layout?', options: [] }, { question: 'Second?' }] } }, 'main', 'Using AskUserQuestion'));
    expect(s.running).toEqual({ summary: 'Using AskUserQuestion', at: 1, id: 'q', question: 'Which layout?' });
  });
  it('is cleared when the turn ends, fails, goes idle, or the session ends or starts again', () => {
    for (const [kind, payload] of [['stop', {}], ['stop_failure', {}], ['notification', { notification_type: 'idle_prompt' }], ['session_end', {}], ['session_start', { source: 'resume' }], ['prompt', { prompt: 'next' }]] as const) {
      const s = newSession('x', {}, 0);
      applyEvent(s, e(1, 'pre_tool_use', { tool_name: 'Bash', tool_use_id: 't' }, 'main', 'Running: sleep'));
      applyEvent(s, e(2, kind, payload));
      expect(s.running, kind).toBeUndefined();
    }
  });
});
