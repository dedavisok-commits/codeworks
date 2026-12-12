import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Sessions, launchArgs, modelAlias, skipSnapshotNote } from '../src/services/sessions.js';
import { ProgressTracker } from '../src/services/progress.js';
import { testProject } from './testProject.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// A throwaway projects folder with its "test" project (never a real folder of this machine).
const TP = testProject();

const fake = (allowBypass: boolean) => {
  const argvs: string[][] = [];
  const cwds: string[] = [];
  const killed: string[] = [];
  const settings = { projectRoots: [`${TP.root}`], allowBypass };
  const tmux: Record<string, unknown> = {
    nextName: async () => `cw-test-${argvs.length + 20}`,
    create: async (_n: string, c: string, argv: string[]) => { if (tmux.failCreate) throw new Error('tmux said no'); argvs.push(argv); cwds.push(c); },
    kill: async (n: string) => { killed.push(n); },
  };
  const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
  const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => settings } as never);
  /** A hook event from the session's main thread (or `agent`'s). */
  const hook = (id: string, kind: string, payload: Record<string, unknown> = {}, agent = 'main') => s.ingest({ ts: Date.now(), session_id: id, project: 'test', agent, kind, summary: kind, payload });
  const flag = (argv: string[], f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  return { s, argvs, cwds, killed, tmux, settings, hook, flag };
};

describe('Bypass', () => {
  it("every start path gets the owner's Allow Bypass setting unless it says otherwise", async () => {
    const on = fake(true);
    await on.s.start({ project: `${TP.project}` }); // e.g. Interview or History, which send nothing
    await on.s.start({ project: `${TP.project}`, allowBypass: false }); // New session with the box unticked
    expect(on.argvs[0]).toContain('--allow-dangerously-skip-permissions');
    expect(on.argvs[1]).not.toContain('--allow-dangerously-skip-permissions');
    const off = fake(false);
    await off.s.start({ project: `${TP.project}` });
    await off.s.start({ project: `${TP.project}`, permissionMode: 'bypassPermissions' });
    expect(off.argvs[0]).not.toContain('--allow-dangerously-skip-permissions');
    expect(off.argvs[1]).toContain('--allow-dangerously-skip-permissions'); // starting in Bypass needs it
  });

  it("finds a session's launch flags in /proc (only a claude process with that id)", () => {
    const proc = fs.mkdtempSync(path.join(os.tmpdir(), 'cwproc-'));
    const put = (pid: string, args: string[]) => { fs.mkdirSync(path.join(proc, pid)); fs.writeFileSync(path.join(proc, pid, 'cmdline'), args.join('\0') + '\0'); };
    put('10', ['bash', '-c', 'claude --session-id aaa']);
    put('11', ['claude', '--session-id', 'aaa', '--model', 'opus', '--remote-control', 'x']);
    put('12', ['/usr/bin/claude', '--resume', 'bbb', '--effort', 'high']);
    fs.mkdirSync(path.join(proc, 'self'));
    expect(launchArgs('aaa', proc)).toEqual(['claude', '--session-id', 'aaa', '--model', 'opus', '--remote-control', 'x']);
    expect(launchArgs('bbb', proc)?.[0]).toBe('/usr/bin/claude');
    expect(launchArgs('ccc', proc)).toBeNull();
    // With the pane's name, a second copy of the conversation started in another window doesn't count.
    put('14', ['claude', '--resume', 'ddd']);
    fs.writeFileSync(path.join(proc, '14', 'environ'), 'HOME=/x\0');
    put('15', ['claude', '--resume', 'ddd', '--remote-control', 'cw-x-1']);
    fs.writeFileSync(path.join(proc, '15', 'environ'), 'HOME=/x\0CODEWORKS_TMUX=cw-x-1\0');
    expect(launchArgs('ddd', proc)).toEqual(['claude', '--resume', 'ddd']);
    expect(launchArgs('ddd', proc, 'cw-x-1')).toEqual(['claude', '--resume', 'ddd', '--remote-control', 'cw-x-1']);
    expect(launchArgs('ddd', proc, 'cw-x-2')).toBeNull();
    fs.rmSync(proc, { recursive: true, force: true });
  });

  it('a full model id maps to the alias start() takes', () => {
    expect(modelAlias('claude-sonnet-5-5')).toBe('sonnet');
    expect(modelAlias('claude-haiku-5-5')).toBe('haiku');
    expect(modelAlias('opus')).toBe('opus');
    expect(modelAlias('gpt-x')).toBeUndefined();
    expect(modelAlias(undefined)).toBeUndefined();
  });

  it('a restart keeps the conversation and turns Bypass on (allowed and the starting mode)', async () => {
    const f = fake(false);
    const r = await f.s.start({ project: `${TP.project}`, model: 'sonnet', snapshot: false, name: 'Mine' });
    expect(f.argvs[0]).not.toContain('--allow-dangerously-skip-permissions');
    const again = await f.s.restartWithBypass(r.tmux);
    expect(f.killed).toEqual([r.tmux]);
    expect(again.sessionId).toBe(r.sessionId);
    const argv = f.argvs[1];
    expect(argv.slice(argv.indexOf('--resume'), argv.indexOf('--resume') + 2)).toEqual(['--resume', r.sessionId]);
    expect(argv).toContain('--allow-dangerously-skip-permissions');
    expect(argv[argv.indexOf('--permission-mode') + 1]).toBe('bypassPermissions');
    expect(f.s.get(r.sessionId)?.bypassAvailable).toBe(true);
    // Not a CodeWorks process here (no /proc entry): it falls back to what the session view knows.
    expect(argv[argv.indexOf('--model') + 1]).toBe('sonnet');
    if (!IN_CLEAN_SOURCE) expect(skipSnapshotNote().length).toBeGreaterThan(0); // the clean edition has no such note
    // A session that never saved a conversation is started fresh under its own id (--resume would exit at once).
    const g = fake(false);
    const n = await g.s.start({ project: `${TP.project}` });
    await g.s.restartWithBypass(n.tmux, () => false);
    expect(g.argvs[1]).not.toContain('--resume');
    expect(g.argvs[1].slice(g.argvs[1].indexOf('--session-id'), g.argvs[1].indexOf('--session-id') + 2)).toEqual(['--session-id', n.sessionId]);
  });

  it("restarts in the folder the session was launched in, not wherever Claude last cd'd", async () => {
    const f = fake(false);
    const r = await f.s.start({ project: `${TP.project}` });
    f.hook(r.sessionId, 'cwd_changed', { cwd: `${TP.project}/demo` });
    expect(f.s.get(r.sessionId)?.cwd).toBe(`${TP.project}/demo`);
    const again = await f.s.restartWithBypass(r.tmux);
    expect(f.cwds[1]).toBe(`${TP.project}`);
    expect(again.cwd).toBe(`${TP.project}`);
    expect(f.s.get(r.sessionId)?.taskFile).toBe(path.join(`${TP.project}`, '.codeworks', `task-${r.sessionId.slice(0, 8)}.md`));
    // A session from before launches were recorded: the pane's start folder, from tmux.
    const g = fake(false);
    const n = await g.s.start({ project: `${TP.project}` });
    delete (g.s.get(n.sessionId) as { launch?: unknown }).launch;
    g.hook(n.sessionId, 'cwd_changed', { cwd: `${TP.project}/demo` });
    g.tmux.tmux = async (args: string[]) => (args[0] === 'display-message' ? `999999999\t${TP.project}\n` : '');
    await g.s.restartWithBypass(n.tmux);
    expect(g.cwds[1]).toBe(`${TP.project}`);
  });

  it('checks what can fail before closing the pane, and says so on the worksheet when the relaunch fails', async () => {
    const f = fake(false);
    const r = await f.s.start({ project: `${TP.project}` });
    f.settings.projectRoots = [`${TP.root}/none-such`];
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toThrow(/project root/);
    expect(f.killed).toEqual([]); // still running
    expect(f.s.get(r.sessionId)?.tmux).toBe(r.tmux);
    f.settings.projectRoots = [`${TP.root}`];
    f.tmux.failCreate = true;
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toThrow('tmux said no');
    const v = f.s.get(r.sessionId);
    expect(v?.status).toBe('failed');
    expect(v?.activity).toMatch(/^Restart failed: tmux said no/);
  });

  it('refuses while a subagent, a background command or a scheduled wake-up is running', async () => {
    const f = fake(false);
    const r = await f.s.start({ project: `${TP.project}` });
    f.hook(r.sessionId, 'stop', { background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: 'Dev server', command: 'npm run dev' }], session_crons: [] });
    expect(f.s.backgroundWork(r.tmux)).toEqual(['shell: Dev server']);
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('Dev server') });
    f.hook(r.sessionId, 'stop', { background_tasks: [], session_crons: [{ id: 'c1', schedule: '*/5 * * * *', recurring: true, prompt: 'check the build' }] });
    expect(f.s.backgroundWork(r.tmux)).toEqual(['scheduled wake-up: check the build']);
    f.hook(r.sessionId, 'stop', { background_tasks: [], session_crons: [] });
    f.hook(r.sessionId, 'subagent_start', { agent_id: 'a1', agent_type: 'Explore' }, 'Explore:a1');
    f.hook(r.sessionId, 'stop', { background_tasks: [{ id: 'a1', type: 'subagent', status: 'running', description: 'Explore' }], session_crons: [] });
    expect(f.s.backgroundWork(r.tmux)).toEqual(['subagent: Explore']); // named once, from the live list
    await expect(f.s.restartWithBypass(r.tmux)).rejects.toMatchObject({ statusCode: 409 });
    expect(f.killed).toEqual([]);
    f.hook(r.sessionId, 'subagent_stop', { agent_id: 'a1', agent_type: 'Explore' }, 'Explore:a1');
    expect(f.s.backgroundWork(r.tmux)).toEqual([]);
    await f.s.restartWithBypass(r.tmux);
    expect(f.killed).toEqual([r.tmux]);
  });

  it('after /clear it still keeps the model, Remote Control and the snapshot choice it was launched with', async () => {
    const f = fake(false);
    const r = await f.s.start({ project: `${TP.project}`, model: 'sonnet', remoteControl: true, snapshot: false });
    f.hook(r.sessionId, 'session_start', { model: 'claude-sonnet-5-5', cwd: `${TP.project}` });
    f.hook(r.sessionId, 'session_end', { reason: 'clear' });
    const newId = '11111111-2222-3333-4444-555555555555';
    f.hook(newId, 'session_start', { source: 'clear', cwd: `${TP.project}`, model: 'claude-sonnet-5-5' });
    expect(f.s.claudeIdFor(r.tmux)).toBe(newId);
    await f.s.restartWithBypass(r.tmux);
    const argv = f.argvs[1];
    expect(f.flag(argv, '--resume')).toBe(newId);
    expect(f.flag(argv, '--model')).toBe('sonnet');
    expect(f.flag(argv, '--remote-control')).toBe(r.tmux);
    expect(f.flag(argv, '--append-system-prompt')).toContain(skipSnapshotNote());
  });

  it('keeps the effort it runs at now: what the window shows, else what its hook events last said, else its launch level', async () => {
    const f = fake(false);
    const r = await f.s.start({ project: `${TP.project}`, effort: 'high' });
    f.hook(r.sessionId, 'post_tool_use', { tool_name: 'Read', effort: { level: 'max' } });
    await f.s.restartWithBypass(r.tmux);
    expect(f.flag(f.argvs[1], '--effort')).toBe('max');
    const g = fake(false);
    const n = await g.s.start({ project: `${TP.project}`, effort: 'high' });
    await g.s.restartWithBypass(n.tmux, () => true, { effort: 'low' });
    expect(g.flag(g.argvs[1], '--effort')).toBe('low');
    await g.s.restartWithBypass(g.s.get(n.sessionId)!.tmux!, () => true, { effort: 'nonsense' });
    expect(g.flag(g.argvs[2], '--effort')).toBe('low'); // its launch level, which the last restart set
  });

  it("keeps the name Claude Code showed, and only saves a name the owner gave", async () => {
    const f = fake(false);
    const r = await f.s.start({ project: `${TP.project}` }); // shown as its tmux name
    await f.s.restartWithBypass(r.tmux); // the new pane gets another tmux name
    expect(f.flag(f.argvs[1], '--name')).toBe(r.tmux);
    expect(f.s.nameOf(r.sessionId)).toBeUndefined();
    const g = fake(false);
    const n = await g.s.start({ project: `${TP.project}`, name: 'Mine', remoteControl: true });
    await g.s.restartWithBypass(n.tmux);
    expect(g.flag(g.argvs[1], '--name')).toBe('Mine');
    expect(g.flag(g.argvs[1], '--remote-control')).toBe('Mine');
    expect(g.s.nameOf(n.sessionId)).toBe('Mine');
  });
});

describe('To-do & plan window', () => {
  it('the step checklist comes with its steps', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwprog-'));
    const file = path.join(dir, 'task.md');
    fs.writeFileSync(file, '- [x] Read the code\n- [ ] Write the fix\n- [ ] Test it\n');
    const p = new ProgressTracker({ get: (_k: string, d: unknown) => d, set: () => undefined } as never);
    const r = p.compute({ id: 's', cwd: dir, taskFile: file, tasks: [], startedAt: 0 } as never, null);
    expect(r.task).toMatchObject({ done: 1, total: 3, source: 'step checklist', steps: [{ text: 'Read the code', done: true }, { text: 'Write the fix', done: false }, { text: 'Test it', done: false }] });
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
