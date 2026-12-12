import { describe, expect, it } from 'vitest';
import { applyAgentState, applyEvent, BOX_WAITING, boxWaitingMessage, newSession } from '../src/lib/state.js';
import { parseAgents } from '../src/services/agents.js';
import { Sessions } from '../src/services/sessions.js';

// Needs-you without hooks (one-way for every box): a box session waiting for the owner is seen
// in its box's `claude agents --json --all` list. The records below have the shape that command prints for an interactive
// session (Claude Code 2.1.300: cwd, kind, name, pid, sessionId, startedAt, status, and waitingFor while it waits); the
// values are invented.

const SID = '0f6c3a2e-1b2c-4d5e-8f90-123456789abc';
const agentsOutput = (status: string, waitingFor?: string) => JSON.stringify([
  { cwd: '/home/cwbox/projects/blog', kind: 'interactive', name: 'blog', pid: 4242, sessionId: SID, startedAt: 1_760_000_000_000, status, ...(waitingFor ? { waitingFor } : {}) },
]);

function sessions() {
  const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
  return new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, broadcast() {} } as never, {} as never, { get: () => ({ projectRoots: [] }) } as never);
}

describe('a box session waiting for the owner, from its box\'s claude agents list', () => {
  it('shows as needs-you with a message saying what it waits for, and clears when the session is busy or idle again', () => {
    const s = sessions();
    // The session's log said it started a tool call (remote/logEvents.ts makes this event from the copied log).
    s.ingest({ ts: 1, session_id: SID, project: 'lamp2:blog', agent: 'main', kind: 'pre_tool_use', summary: 'Running: npm publish', payload: { tool_name: 'Bash', tool_input: { command: 'npm publish' } }, host: 'lamp2' });
    const [waiting] = parseAgents(agentsOutput('waiting', 'permission prompt'))!;
    s.applyAgent(waiting, 'lamp2');
    expect(s.get(SID)).toMatchObject({ status: 'needs_input', needs: { kind: BOX_WAITING, message: 'Allow: Running: npm publish' } });
    // Answered: the next list says busy.
    s.applyAgent(parseAgents(agentsOutput('busy'))![0], 'lamp2');
    expect(s.get(SID)?.status).toBe('working');
    expect(s.get(SID)?.needs).toBeUndefined();
    // Waiting again (a dialog), then answered with the turn over: idle.
    s.applyAgent(parseAgents(agentsOutput('waiting', 'dialog open'))![0], 'lamp2');
    expect(s.get(SID)).toMatchObject({ status: 'needs_input', needs: { message: 'A question is open in the terminal' } });
    s.applyAgent(parseAgents(agentsOutput('idle'))![0], 'lamp2');
    expect(s.get(SID)).toMatchObject({ status: 'idle', needs: undefined });
  });

  it('only the session\'s own box can say so', () => {
    const s = sessions();
    s.ingest({ ts: 1, session_id: SID, project: 'lamp2:blog', agent: 'main', kind: 'prompt', summary: 'Prompt: x', payload: {}, host: 'lamp2' });
    s.applyAgent(parseAgents(agentsOutput('waiting', 'permission prompt'))![0]); // this box's list
    s.applyAgent(parseAgents(agentsOutput('waiting', 'permission prompt'))![0], 'lamp3');
    expect(s.get(SID)?.status).toBe('working');
  });

  it('messages: a question, input, a sandbox request, anything else, and nothing known', () => {
    expect(boxWaitingMessage('permission prompt', 'Using AskUserQuestion')).toBe('Claude is asking you a question');
    expect(boxWaitingMessage('permission prompt', 'Waiting for your next prompt')).toBe('Claude is asking for your permission');
    expect(boxWaitingMessage('permission prompt', 'Prompt: deploy it')).toBe('Claude is asking for your permission');
    expect(boxWaitingMessage('input needed', 'Using github › create_issue')).toBe('Claude needs your input: Using github › create_issue');
    expect(boxWaitingMessage('sandbox request', '')).toBe('A sandboxed command needs network access');
    expect(boxWaitingMessage('goal proposal', '')).toBe('Waiting for you: goal proposal');
    expect(boxWaitingMessage(undefined, '')).toBe('Waiting for you');
  });

  it('keeps a richer needs-you (the folder-trust question read from the pane) while the list says waiting or busy', () => {
    const v = newSession(SID, { host: 'lamp2' }, 0);
    v.status = 'needs_input';
    v.needs = { kind: 'trust', message: 'Trust this folder?', at: 1 };
    applyAgentState(v, 'waiting', 2, 'dialog open');
    expect(v.needs).toMatchObject({ kind: 'trust' });
    applyAgentState(v, 'busy', 3);
    expect(v).toMatchObject({ status: 'needs_input', needs: { kind: 'trust' } });
  });

  it('a log event that moves the turn on clears it as a hook\'s would (the tool ran after it was allowed)', () => {
    const v = newSession(SID, { host: 'lamp2' }, 0);
    applyAgentState(v, 'waiting', 1, 'permission prompt');
    applyEvent(v, { id: 1, ts: 2, session_id: SID, project: 'lamp2:blog', agent: 'main', kind: 'post_tool_use', summary: 'x — done', payload: {}, host: 'lamp2' });
    expect(v).toMatchObject({ status: 'working', needs: undefined });
  });

  it('names only a tool call still pending: a finished one is never named, the oldest pending one is', () => {
    const s = sessions();
    const pre = (ts: number, id: string, command: string, summary: string) => s.ingest({ ts, session_id: SID, project: 'lamp2:blog', agent: 'main', kind: 'pre_tool_use', summary, payload: { tool_name: 'Bash', tool_input: { command }, tool_use_id: id }, host: 'lamp2' });
    const post = (ts: number, id: string, summary: string) => s.ingest({ ts, session_id: SID, project: 'lamp2:blog', agent: 'main', kind: 'post_tool_use', summary: `${summary} — done`, payload: { tool_name: 'Bash', tool_use_id: id }, host: 'lamp2' });
    pre(1, 'toolu_1', 'ls', 'Running: ls');
    post(2, 'toolu_1', 'Running: ls');
    // Its activity still names ls, but ls is done: the permission prompt is for something not read yet.
    expect(s.get(SID)?.activity).toBe('Running: ls');
    s.applyAgent(parseAgents(agentsOutput('waiting', 'permission prompt'))![0], 'lamp2');
    expect(s.get(SID)?.needs).toMatchObject({ kind: BOX_WAITING, message: 'Claude is asking for your permission' });
    s.applyAgent(parseAgents(agentsOutput('busy'))![0], 'lamp2');
    // Two calls in one message: Claude Code asks for them in order, so the oldest still pending is the one asked about.
    pre(3, 'toolu_2', 'npm test', 'Running: npm test');
    pre(4, 'toolu_3', 'npm publish', 'Running: npm publish');
    s.applyAgent(parseAgents(agentsOutput('waiting', 'permission prompt'))![0], 'lamp2');
    expect(s.get(SID)?.needs?.message).toBe('Allow: Running: npm test');
    post(5, 'toolu_2', 'Running: npm test');
    s.applyAgent(parseAgents(agentsOutput('waiting', 'permission prompt'))![0], 'lamp2');
    expect(s.get(SID)?.needs?.message).toBe('Allow: Running: npm publish');
    // A turn end leaves nothing pending.
    s.ingest({ ts: 6, session_id: SID, project: 'lamp2:blog', agent: 'main', kind: 'stop', summary: 'Finished responding', payload: {}, host: 'lamp2' });
    expect(s.get(SID)?.pendingTools).toEqual([]);
  });

  it('the race: the list says waiting before the tool call\'s log line is copied; when the line comes, it stays waiting and says for what', () => {
    const s = sessions();
    s.ingest({ ts: 1, session_id: SID, project: 'lamp2:blog', agent: 'main', kind: 'prompt', summary: 'Prompt: publish it', payload: {}, host: 'lamp2' });
    s.applyAgent(parseAgents(agentsOutput('waiting', 'permission prompt'))![0], 'lamp2');
    expect(s.get(SID)).toMatchObject({ status: 'needs_input', needs: { kind: BOX_WAITING, message: 'Claude is asking for your permission' } });
    const at = s.get(SID)!.needs!.at;
    s.ingest({ ts: 2, session_id: SID, project: 'lamp2:blog', agent: 'main', kind: 'pre_tool_use', summary: 'Running: npm publish', payload: { tool_name: 'Bash', tool_input: { command: 'npm publish' }, tool_use_id: 'toolu_9' }, host: 'lamp2' });
    expect(s.get(SID)).toMatchObject({ status: 'needs_input', activity: 'Running: npm publish', needs: { kind: BOX_WAITING, message: 'Allow: Running: npm publish', at } });
    // The next list says the same: nothing changes.
    s.applyAgent(parseAgents(agentsOutput('waiting', 'permission prompt'))![0], 'lamp2');
    expect(s.get(SID)?.needs).toMatchObject({ message: 'Allow: Running: npm publish', at });
    // Allowed: the tool's result comes and the turn goes on.
    s.ingest({ ts: 3, session_id: SID, project: 'lamp2:blog', agent: 'main', kind: 'post_tool_use', summary: 'Running: npm publish — done', payload: { tool_name: 'Bash', tool_use_id: 'toolu_9' }, host: 'lamp2' });
    expect(s.get(SID)).toMatchObject({ status: 'working', needs: undefined, pendingTools: [] });
  });

  it('a session on this server is unchanged: its hooks say when it waits, and an interactive record\'s status is not read', () => {
    const v = newSession(SID, {}, 0);
    v.status = 'working';
    applyAgentState(v, 'waiting', 1, 'permission prompt');
    applyAgentState(v, 'busy', 2);
    expect(v.status).toBe('working');
    expect(v.needs).toBeUndefined();
    applyAgentState(v, 'idle', 3);
    expect(v.status).toBe('idle');
    // A background session's states work for both, as before.
    // Its hook-driven needs-you is cleared by the next tool call as before, and no pending tool calls are kept for it.
    const h = newSession(SID, {}, 0);
    const ev = (id: number, kind: string, payload: Record<string, unknown> = {}) => applyEvent(h, { id, ts: id, session_id: SID, project: 'blog', agent: 'main', kind, summary: kind === 'pre_tool_use' ? 'Running: npm test' : kind, payload });
    ev(1, 'prompt');
    ev(2, 'pre_tool_use', { tool_name: 'Bash', tool_use_id: 'toolu_1' });
    ev(3, 'notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    expect(h).toMatchObject({ status: 'needs_input', needs: { kind: 'permission_prompt', message: 'Claude needs your permission to use Bash' } });
    ev(4, 'pre_tool_use', { tool_name: 'Bash', tool_use_id: 'toolu_2' });
    expect(h.needs).toBeUndefined();
    expect(h.status).toBe('needs_input');
    ev(5, 'post_tool_use', { tool_name: 'Bash', tool_use_id: 'toolu_2' });
    ev(6, 'stop');
    expect(h.status).toBe('idle');
    expect('pendingTools' in h).toBe(false);
    const b = newSession('b', { host: 'lamp2' }, 0);
    applyAgentState(b, 'blocked', 4, 'permission');
    expect(b).toMatchObject({ status: 'needs_input', needs: { kind: 'blocked', message: 'permission' } });
  });
});
