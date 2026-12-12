import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Sessions } from '../src/services/sessions.js';
import { accountEnv, accountOfPid, SECOND, type AccountId } from '../src/services/accounts.js';
import { startAgentsPoller, type AccountAgents } from '../src/services/agents.js';
import { testProject } from './testProject.js';

// A throwaway projects folder with its "test" project (never a real folder of this machine).
const TP = testProject();

/** Sessions with a fake tmux that records each launch's argv and environment, and a stub login check. */
const fake = (opts: { second?: boolean; signedIn?: boolean } = {}) => {
  const launches: Array<{ argv: string[]; env: Record<string, string> }> = [];
  const killed: string[] = [];
  const settings = { projectRoots: [`${TP.root}`], allowBypass: false };
  const tmux = {
    nextName: async () => `cw-test-${launches.length + 30}`,
    create: async (_n: string, _c: string, argv: string[], env: Record<string, string> = {}) => { launches.push({ argv, env }); },
    kill: async (n: string) => { killed.push(n); },
  };
  const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
  const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => settings } as never);
  s.hasSecondAccount = () => opts.second !== false;
  s.accountLogin = async () => ({ loggedIn: opts.signedIn !== false, at: Date.now() });
  const flag = (argv: string[], f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  return { s, launches, killed, flag };
};

const saved = process.env.CLAUDE_CONFIG_DIR;
afterEach(() => { if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved; });

describe('Claude accounts', () => {
  it('claude2 sets its config folder; Main removes any', () => {
    expect(accountEnv('2', { HOME: '/h' }).CLAUDE_CONFIG_DIR).toBe(SECOND.dir);
    expect('CLAUDE_CONFIG_DIR' in accountEnv('1', { HOME: '/h', CLAUDE_CONFIG_DIR: SECOND.dir })).toBe(false);
    expect('CLAUDE_CONFIG_DIR' in accountEnv(undefined, { CLAUDE_CONFIG_DIR: '/x' })).toBe(false);
  });

  it("reads a running process's account from its environment", () => {
    const proc = fs.mkdtempSync(path.join(os.tmpdir(), 'cwacct-'));
    const put = (pid: string, env: string) => { fs.mkdirSync(path.join(proc, pid)); fs.writeFileSync(path.join(proc, pid, 'environ'), env); };
    put('1', 'HOME=/h\0');
    put('2', `HOME=/h\0CLAUDE_CONFIG_DIR=${SECOND.dir}\0`);
    put('3', `CLAUDE_CONFIG_DIR=${path.join(os.homedir(), '.claude')}\0`);
    expect(accountOfPid(1, proc)).toBe('1');
    expect(accountOfPid(2, proc)).toBe('2');
    expect(accountOfPid(3, proc)).toBe('1');
    expect(accountOfPid(4, proc)).toBeNull();
    fs.rmSync(proc, { recursive: true, force: true });
  });

  it('starts on claude2 with its config folder in the pane, and remembers the account', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TP.project}`, account: '2' });
    expect(f.launches[0].env.CLAUDE_CONFIG_DIR).toBe(SECOND.dir);
    expect(f.s.get(r.sessionId)?.account).toBe('2');
    const m = await f.s.start({ project: `${TP.project}` });
    expect(f.launches[1].env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(f.s.get(m.sessionId)?.account).toBeUndefined();
  });

  it('Main drops a CLAUDE_CONFIG_DIR CodeWorks itself was started with', async () => {
    process.env.CLAUDE_CONFIG_DIR = SECOND.dir;
    const f = fake();
    await f.s.start({ project: `${TP.project}` });
    expect(f.launches[0].argv.slice(0, 4)).toEqual(['env', '-u', 'CLAUDE_CONFIG_DIR', 'claude']);
    await f.s.start({ project: `${TP.project}`, account: '2' });
    expect(f.launches[1].argv[0]).toBe('claude');
  });

  it('refuses claude2 before anything starts when it is signed out or missing', async () => {
    const out = fake({ signedIn: false });
    await expect(out.s.start({ project: `${TP.project}`, account: '2' })).rejects.toMatchObject({ statusCode: 409 });
    const none = fake({ second: false });
    await expect(none.s.start({ project: `${TP.project}`, account: '2' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(none.s.start({ project: `${TP.project}`, account: '3' as AccountId })).rejects.toMatchObject({ statusCode: 400 });
    expect(out.launches.length + none.launches.length).toBe(0);
  });

  it('a resume keeps the account the conversation last ran on', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TP.project}`, account: '2' });
    f.s.ingest({ ts: Date.now(), session_id: r.sessionId, project: 'test', agent: 'main', kind: 'session_end', summary: 'end', payload: {} });
    await f.s.kill(r.tmux).catch(() => undefined);
    const v = f.s.get(r.sessionId)!;
    v.tmux = undefined; v.status = 'done';
    await f.s.start({ project: `${TP.project}`, resume: r.sessionId });
    expect(f.launches[1].env.CLAUDE_CONFIG_DIR).toBe(SECOND.dir);
  });

  it('moves a running session to the other account and back: same conversation, same mode', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TP.project}`, permissionMode: 'acceptEdits', model: 'sonnet' });
    const moved = await f.s.moveAccount(r.tmux);
    expect(moved.account).toBe('2');
    expect(moved.sessionId).toBe(r.sessionId);
    expect(f.killed).toEqual([r.tmux]);
    const argv = f.launches[1].argv;
    expect(f.flag(argv, '--resume')).toBe(r.sessionId);
    expect(f.flag(argv, '--permission-mode')).toBe('acceptEdits');
    expect(f.flag(argv, '--model')).toBe('sonnet');
    expect(argv).not.toContain('--allow-dangerously-skip-permissions');
    expect(f.launches[1].env.CLAUDE_CONFIG_DIR).toBe(SECOND.dir);
    expect(f.s.get(r.sessionId)?.account).toBe('2');
    const back = await f.s.moveAccount(moved.tmux);
    expect(back.account).toBe('1');
    expect(f.launches[2].env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(f.s.get(r.sessionId)?.account).toBeUndefined();
  });

  it('a refused move leaves the session running', async () => {
    const f = fake({ signedIn: false });
    const r = await f.s.start({ project: `${TP.project}` });
    await expect(f.s.moveAccount(r.tmux)).rejects.toMatchObject({ statusCode: 409 });
    expect(f.killed).toEqual([]);
    expect(f.s.get(r.sessionId)?.tmux).toBe(r.tmux);
  });

  it('Restart with Bypass keeps a claude2 session on claude2', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TP.project}`, account: '2' });
    await f.s.restartWithBypass(r.tmux);
    expect(f.launches[1].env.CLAUDE_CONFIG_DIR).toBe(SECOND.dir);
    expect(f.flag(f.launches[1].argv, '--permission-mode')).toBe('bypassPermissions');
  });

  it('Restart with Bypass of a claude2 session that is signed out is refused before the pane closes', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TP.project}`, account: '2' });
    f.s.accountLogin = async () => ({ loggedIn: false, at: Date.now() });
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toMatchObject({ statusCode: 409 });
    expect(f.killed).toEqual([]);
  });

  it("ignores the other account's list for a launched session; a session CodeWorks didn't start takes the account that lists it", async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TP.project}`, account: '2' });
    f.s.applyAgent({ sessionId: r.sessionId, state: 'working' }, undefined, '1'); // the old account, just after a move
    expect(f.s.get(r.sessionId)?.status).not.toBe('working');
    const ext = '11111111-2222-3333-4444-555555555555';
    f.s.ingest({ ts: Date.now(), session_id: ext, project: 'test', agent: 'main', kind: 'user_prompt', summary: 'hi', payload: {} });
    f.s.applyAgent({ sessionId: ext, state: 'idle' }, undefined, '2');
    expect(f.s.get(ext)?.account).toBe('2');
  });
});

describe('agents poll with two accounts', () => {
  const ctxOf = () => {
    const applied: Array<[string | undefined, string | undefined]> = [];
    const reaped: Array<Set<string>> = [];
    const ctx = {
      health: { lastError: null as null | { message: string } },
      snapshot: {} as Record<string, unknown>,
      bus: { broadcast() {} },
      sessions: { applyAgent: (a: { sessionId?: string }, _b: unknown, acct?: string) => applied.push([a.sessionId, acct]), reapMissing: (s: Set<string>) => reaped.push(s), ingest() {} },
    };
    return { ctx, applied, reaped };
  };
  const flush = () => new Promise((r) => setTimeout(r, 20));

  it('merges both lists, tagged by account, and reaps from the union', async () => {
    const x = ctxOf();
    const run: AccountAgents = async (id) => ({ agents: [{ sessionId: `s${id}`, kind: 'interactive', account: id }] });
    const stop = startAgentsPoller(x.ctx as never, 60_000, run, () => ['1', '2']);
    await flush(); stop();
    expect(x.applied).toEqual([['s1', '1'], ['s2', '2']]);
    expect([...x.reaped[0]]).toEqual(['s1', 's2']);
  });

  it('never reaps in a round where one list failed', async () => {
    const x = ctxOf();
    const run: AccountAgents = async (id) => (id === '2' ? { error: 'claude agents (claude2): boom' } : { agents: [{ sessionId: 's1', kind: 'interactive', account: id }] });
    const stop = startAgentsPoller(x.ctx as never, 60_000, run, () => ['1', '2']);
    await flush(); stop();
    expect(x.applied).toEqual([['s1', '1']]);
    expect(x.reaped).toEqual([]);
    expect(x.ctx.health.lastError?.message).toContain('claude2');
  });

  it("shows an account's last good list while its list fails", async () => {
    const x = ctxOf();
    let round = 0;
    const run: AccountAgents = async (id) => (id === '2' && round > 0 ? { error: 'boom' } : { agents: [{ sessionId: `s${id}`, kind: 'interactive', account: id }] });
    const stop = startAgentsPoller(x.ctx as never, 30, run, () => ['1', '2']);
    await flush(); round = 1; await flush(); stop();
    expect((x.ctx.snapshot.agents as Array<{ sessionId: string }>).map((a) => a.sessionId)).toEqual(['s1', 's2']);
    expect(x.reaped.length).toBeGreaterThan(0);
    expect(x.reaped.every((s) => s.has('s2'))).toBe(true); // reaped only in the good round
  });
});
