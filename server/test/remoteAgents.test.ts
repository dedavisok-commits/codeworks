import { describe, expect, it } from 'vitest';
import type { Health } from '../src/ctx.js';
import { boxAgentsPoll, claudeMissing, NO_CLAUDE_RECHECK_MS, type AgentBoxes } from '../src/services/agents.js';
import { HostUnreachable, RemoteCommandError } from '../src/services/remote/ssh.js';

// `claude agents` on each connected box. The boxes are stand-ins: nothing here
// reaches a machine.

type Reply = string | Error | Promise<string>;
function fakeBox(reply: () => Reply, connected = true) {
  const box = {
    connected,
    calls: [] as string[][],
    run: async (argv: string[]) => { box.calls.push(argv); const r = reply(); if (r instanceof Error) throw r; return await r; },
    status: () => ({ connected: box.connected, lastError: null, since: null }),
  };
  return box;
}

function setup(boxes: Record<string, ReturnType<typeof fakeBox>>) {
  const applied: Array<[unknown, string | undefined]> = [];
  const sessions = { applyAgent: (rec: unknown, box?: string) => { applied.push([rec, box]); } };
  const health: Health = { startedAt: 0, hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null };
  const reg: AgentBoxes = { ids: () => Object.keys(boxes), get: (id) => boxes[id] };
  let now = 1_000_000;
  const poll = boxAgentsPoll(sessions as never, reg, health, () => now);
  return { applied, health, poll, advance: (ms: number) => { now += ms; } };
}

const REC = (id: string) => ({ sessionId: id, state: 'working', kind: 'interactive' });

describe('boxAgentsPoll', () => {
  it('runs claude agents --json --all on each connected box and applies its records to that box only', async () => {
    const a = fakeBox(() => JSON.stringify([REC('s1')]));
    const b = fakeBox(() => JSON.stringify([REC('s2'), REC('s3')]));
    const { applied, poll } = setup({ lamp2: a, lamp3: b });
    await poll();
    expect(a.calls).toEqual([['claude', 'agents', '--json', '--all']]);
    expect(applied).toEqual([[REC('s1'), 'lamp2'], [REC('s2'), 'lamp3'], [REC('s3'), 'lamp3']]);
  });

  it('skips a box that isn\'t connected', async () => {
    const a = fakeBox(() => '[]', false);
    const { poll } = setup({ lamp2: a });
    await poll();
    expect(a.calls).toEqual([]);
  });

  it('skips a box whose last poll is still running', async () => {
    let release!: (v: string) => void;
    let n = 0;
    const a = fakeBox(() => (++n === 1 ? new Promise<string>((r) => { release = r; }) : '[]'));
    const { applied, poll } = setup({ lamp2: a });
    const first = poll();
    await poll();
    await poll();
    expect(a.calls.length).toBe(1);
    release(JSON.stringify([REC('s1')]));
    await first;
    expect(applied.length).toBe(1);
    await poll();
    expect(a.calls.length).toBe(2);
  });

  it('a box without Claude Code is noted once, then left alone for a while, then asked again quietly', async () => {
    const a = fakeBox(() => new RemoteCommandError('lamp2', 127, 'bash: line 1: claude: command not found\n'));
    const { health, poll, advance } = setup({ lamp2: a });
    await poll();
    expect(health.lastError?.message).toMatch(/Box lamp2: Claude Code isn't installed there/);
    health.lastError = null;
    await poll();
    await poll();
    expect(a.calls.length).toBe(1);
    advance(NO_CLAUDE_RECHECK_MS + 1);
    await poll();
    expect(a.calls.length).toBe(2);
    expect(health.lastError).toBeNull(); // not noted a second time
  });

  it('"not found" with another exit code counts as no Claude too', async () => {
    const a = fakeBox(() => new RemoteCommandError('lamp2', 1, 'sh: claude: not found\n'));
    const { health, poll } = setup({ lamp2: a });
    await poll();
    expect(health.lastError?.message).toMatch(/isn't installed there/);
  });

  it('only the shell\'s own words count as no Claude: claude saying something else wasn\'t found is a failure', async () => {
    const a = fakeBox(() => new RemoteCommandError('lamp2', 1, 'Error: project file not found\n'));
    const { health, poll } = setup({ lamp2: a });
    await poll();
    expect(health.lastError?.message).toMatch(/Box lamp2: claude agents: .*project file not found/);
    await poll();
    expect(a.calls.length).toBe(2); // asked again on the next round, not left alone
    for (const [code, err] of [[127, 'zsh: command not found: x\n'], [1, 'bash: line 1: claude: command not found\n'], [2, 'sh: 1: claude: not found\n']] as const) {
      expect(claudeMissing(new RemoteCommandError('lamp2', code, err))).toBe(true);
    }
    expect(claudeMissing(new RemoteCommandError('lamp2', 1, 'claude: session not found\n'))).toBe(false);
    expect(claudeMissing(new RemoteCommandError('lamp2', 1, 'myclaude: not found\n'))).toBe(false);
  });

  it('a box that can\'t be reached is passed over quietly; other failures and bad output are noted', async () => {
    let reply: Reply = new HostUnreachable('lamp2', 'timed out');
    const a = fakeBox(() => reply);
    const { health, applied, poll } = setup({ lamp2: a });
    await poll();
    expect(health.lastError).toBeNull();
    reply = new RemoteCommandError('lamp2', 2, 'Error: something broke\n');
    await poll();
    expect(health.lastError?.message).toMatch(/Box lamp2: claude agents: .*something broke/);
    reply = 'not json';
    await poll();
    expect(health.lastError?.message).toBe('Box lamp2: claude agents returned unreadable output');
    reply = '';
    await poll();
    expect(applied).toEqual([]);
  });

  it('follows a /clear in the box\'s panes from its list before applying its records', async () => {
    const recs = [{ sessionId: 's9', pid: 4242, status: 'busy' }];
    const a = fakeBox(() => JSON.stringify(recs));
    const order: string[] = [];
    const sessions = {
      applyAgent: (rec: { sessionId?: string }, box?: string) => { order.push(`apply ${rec.sessionId} ${box}`); },
      followBoxClear: async (box: string, got: unknown[]) => { await Promise.resolve(); order.push(`follow ${box} ${JSON.stringify(got)}`); },
    };
    const health: Health = { startedAt: 0, hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null };
    await boxAgentsPoll(sessions as never, { ids: () => ['lamp2'], get: () => a }, health)();
    expect(order).toEqual([`follow lamp2 ${JSON.stringify(recs)}`, 'apply s9 lamp2']);
  });

  it('with no boxes it does nothing', async () => {
    const { poll, applied, health } = setup({});
    await poll();
    expect(applied).toEqual([]);
    expect(health.lastError).toBeNull();
  });
});
