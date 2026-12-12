import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import projectsRoutes from '../src/routes/projects.js';
import { claudeTooOldForCoordinator, coordinatorAgents, coordinatorInterviewNote, coordinatorNote, mainCoderPrompt } from '../src/services/coordinator.js';
import { shJoin } from '../src/services/remote/quote.js';
import { KV_COORDINATOR_KINDS, Sessions, taskNote } from '../src/services/sessions.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { KV, openDb } from '../src/lib/db.js';
import { KV_COORDINATOR_DEFAULT, SettingsStore } from '../src/services/settings.js';
import { testProject } from './testProject.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// Coordinator sessions: `--agents` defines the coordinator (empty prompt, so the
// system prompt is left as it is) and the main coder, `--agent coordinator` picks it, COORDINATOR_NOTE carries its rules,
// it always runs on Opus, and every resume, restart and account move passes the same flags again.

/** Sessions with a fake tmux that records each launch's argv, and the events it records. */
/** A throwaway project and the root it sits in (never a real folder of this machine). */
const TP = testProject();
const TEST = TP.project;
const TEST_ROOT = TP.root;

const fake = (more: Record<string, unknown> = {}) => {
  const argvs: string[][] = [];
  const killed: string[] = [];
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const settings = { projectRoots: [TEST_ROOT], allowBypass: false, ...more };
  const tmux = {
    nextName: async () => `cw-test-${argvs.length + 40}`,
    create: async (_n: string, _c: string, argv: string[]) => { argvs.push(argv); },
    kill: async (n: string) => { killed.push(n); },
  };
  const mem = new Map<string, unknown>();
  const kv = { get: (k: string, d: unknown) => (mem.has(k) ? mem.get(k) : d), set: (k: string, v: unknown) => { mem.set(k, v); } };
  const store = { add: (e: { kind: string; payload: Record<string, unknown> }) => { events.push(e); return { ...e, id: events.length }; } };
  const s = new Sessions(store as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => settings } as never);
  s.hasSecondAccount = () => true;
  s.accountLogin = async () => ({ loggedIn: true, at: Date.now() });
  const flag = (argv: string[], f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  const launch = (id: string) => (s.get(id) as { launch?: { coordinator?: boolean; model?: string } } | undefined)?.launch;
  /** End a session the way it ends in CodeWorks, so its conversation can be resumed. */
  const end = (id: string) => {
    s.ingest({ ts: Date.now(), session_id: id, project: 'test', agent: 'main', kind: 'session_end', summary: 'end', payload: {} });
    const v = s.get(id)!; v.tmux = undefined; v.status = 'done';
  };
  return { s, argvs, killed, events, flag, launch, end, kv };
};

/** What a coordinator launch must carry. */
const expectCoordinator = (argv: string[], flag: (a: string[], f: string) => string | undefined) => {
  expect(flag(argv, '--agent')).toBe('coordinator');
  const agents = JSON.parse(flag(argv, '--agents')!);
  expect(agents).toEqual(coordinatorAgents());
  expect(agents.coordinator.prompt).toBe('');
  expect('memory' in agents.coordinator).toBe(false);
  expect(flag(argv, '--model')).toBe('opus');
  expect(flag(argv, '--append-system-prompt')).toContain(coordinatorNote());
};

describe('the coordinator agents', () => {
  it('are two Opus agents with no tools field; the coordinator has an empty prompt, the main coder its own', () => {
    expect(Object.keys(coordinatorAgents())).toEqual(['coordinator', 'main-coder']);
    expect(coordinatorAgents().coordinator).toEqual({ description: expect.any(String), prompt: '', model: 'opus' });
    expect(coordinatorAgents()['main-coder']).toEqual({ description: expect.any(String), model: 'opus', prompt: mainCoderPrompt() });
    for (const a of Object.values(coordinatorAgents())) expect('tools' in a).toBe(false);
  });

  it('their JSON reaches a box shell as one argument, byte for byte', () => {
    const json = JSON.stringify(coordinatorAgents());
    const out = execFileSync('/bin/sh', ['-c', `printf '%s\\0' ${shJoin(['--agents', json, '--append-system-prompt', coordinatorNote()])}`], { encoding: 'utf8' });
    expect(out.split('\0').slice(0, -1)).toEqual(['--agents', json, '--append-system-prompt', coordinatorNote()]);
  });

  it('a box Claude Code older than 2.1.281 is too old; one CodeWorks has no version for is not', () => {
    expect(claudeTooOldForCoordinator('2.1.280 (Claude Code)')).toBe(true);
    expect(claudeTooOldForCoordinator('2.0.999')).toBe(true);
    expect(claudeTooOldForCoordinator('1.9.400')).toBe(true);
    expect(claudeTooOldForCoordinator('2.1.281 (Claude Code)')).toBe(false);
    expect(claudeTooOldForCoordinator('2.1.310')).toBe(false);
    expect(claudeTooOldForCoordinator('3.0.0')).toBe(false);
    expect(claudeTooOldForCoordinator(undefined)).toBe(false);
    expect(claudeTooOldForCoordinator('dev build')).toBe(false);
  });
});

describe('starting a coordinator session', () => {
  it('launches the coordinator agent on Opus with its note after the checklist note, and records it', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TEST}`, model: 'sonnet', coordinator: true });
    const argv = f.argvs[0]!;
    expectCoordinator(argv, f.flag);
    const sys = f.flag(argv, '--append-system-prompt')!;
    const task = taskNote(f.s.get(r.sessionId)!.taskFile!);
    expect(sys.startsWith(`${task}\n\n${coordinatorNote()}`)).toBe(true);
    // The flags go before the starting prompt's "--", never after it.
    expect(argv.indexOf('--agent')).toBeLessThan(argv.indexOf('--append-system-prompt'));
    expect(f.s.get(r.sessionId)?.model).toBe('opus');
    expect(f.launch(r.sessionId)).toMatchObject({ coordinator: true, model: 'opus' });
    expect(f.events.find((e) => e.kind === 'cw_session_launch')!.payload).toMatchObject({ coordinator: true, model: 'opus' });
  });

  it('an ordinary start is unchanged: no agents, no note, the model asked for, recorded as plain (coordinator: false)', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TEST}`, model: 'sonnet' });
    const argv = f.argvs[0]!;
    expect(argv).not.toContain('--agent');
    expect(argv).not.toContain('--agents');
    expect(f.flag(argv, '--model')).toBe('sonnet');
    expect(f.flag(argv, '--append-system-prompt')).not.toContain('COORDINATOR SESSION');
    // Recorded as plain since 2026-11-22, so the web app's Resume keeps it plain instead of taking Settings' default.
    expect(f.launch(r.sessionId)!.coordinator).toBe(false);
    expect('coordinator' in f.events.find((e) => e.kind === 'cw_session_launch')!.payload).toBe(false);
    await f.s.start({ project: `${TEST}`, coordinator: false });
    expect(f.argvs[1]).not.toContain('--agent');
  });

  it('can be an interview: the coordinator asks the questions itself, with the interview note and then its own', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TEST}`, coordinator: true, interview: { idea: 'A parts screen' } });
    expectCoordinator(f.argvs[0], f.flag);
    const appended = f.flag(f.argvs[0], '--append-system-prompt')!;
    expect(appended.indexOf('INTERVIEW MODE')).toBeGreaterThan(appended.indexOf(coordinatorNote()));
    expect(appended.endsWith(coordinatorInterviewNote())).toBe(true);
    expect(f.launch(r.sessionId)).toMatchObject({ coordinator: true, model: 'opus' });
    expect(f.s.interviewOf(r.sessionId)).toMatchObject({ idea: 'A parts screen' });
    // A resume of it gets all three notes again (an appended system prompt lasts only as long as the process).
    f.end(r.sessionId);
    await f.s.start({ project: `${TEST}`, resume: r.sessionId });
    const again = f.flag(f.argvs[1], '--append-system-prompt')!;
    expectCoordinator(f.argvs[1], f.flag);
    expect(again).toContain('INTERVIEW MODE');
    expect(again.endsWith(coordinatorInterviewNote())).toBe(true);
    f.argvs.splice(1);
    // An ordinary interview never gets the coordinator's interview note.
    await f.s.start({ project: `${TEST}`, interview: { idea: 'A parts screen' } });
    expect(f.flag(f.argvs[1], '--append-system-prompt')).not.toContain('COORDINATOR');
  });

  it('Restart with Bypass keeps it a coordinator session', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TEST}`, coordinator: true });
    await f.s.restartWithBypass(r.tmux);
    expect(f.killed).toEqual([r.tmux]);
    expectCoordinator(f.argvs[1]!, f.flag);
    expect(f.flag(f.argvs[1]!, '--resume')).toBe(r.sessionId);
    expect(f.launch(r.sessionId)?.coordinator).toBe(true);
    // An ordinary one stays ordinary.
    const n = await f.s.start({ project: `${TEST}` });
    await f.s.restartWithBypass(n.tmux);
    expect(f.argvs[3]).not.toContain('--agent');
  });

  it('a move to the other account keeps it a coordinator session', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TEST}`, coordinator: true });
    const moved = await f.s.moveAccount(r.tmux);
    expect(moved.account).toBe('2');
    expectCoordinator(f.argvs[1]!, f.flag);
    expect(f.launch(r.sessionId)).toMatchObject({ coordinator: true, account: '2' });
  });

  it('a resume keeps what the conversation was launched with, unless the start says otherwise', async () => {
    const f = fake();
    const r = await f.s.start({ project: `${TEST}`, coordinator: true });
    f.end(r.sessionId);
    await f.s.start({ project: `${TEST}`, resume: r.sessionId });
    expectCoordinator(f.argvs[1]!, f.flag);
    expect(f.flag(f.argvs[1]!, '--resume')).toBe(r.sessionId);
    f.end(r.sessionId);
    await f.s.start({ project: `${TEST}`, resume: r.sessionId, coordinator: false });
    expect(f.argvs[2]).not.toContain('--agent');
    expect(f.launch(r.sessionId)!.coordinator).toBe(false);
    // A conversation CodeWorks never launched as one resumes as an ordinary session.
    const n = await f.s.start({ project: `${TEST}` });
    f.end(n.sessionId);
    await f.s.start({ project: `${TEST}`, resume: n.sessionId });
    expect(f.argvs[4]).not.toContain('--agent');
  });
});

describe('POST /api/sessions: coordinator', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  beforeAll(async () => { t = makeCtx([`${TEST_ROOT}`]); app = await buildApp(t.ctx, []); });
  afterAll(async () => { await app.close(); await t.cleanup(); });
  const post = (payload: unknown) => app.inject({ method: 'POST', url: '/api/sessions', payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });

  it('only true turns it on, false turns it off, and anything else leaves it out', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-test-1', sessionId: 'sid' });
    try {
      for (const coordinator of [true, false, 'true', 1, null, undefined]) expect((await post({ project: `${TEST}`, coordinator })).statusCode).toBe(200);
      const got = start.mock.calls.map((c) => c[0].coordinator);
      expect(got).toEqual([true, false, undefined, undefined, undefined, undefined]);
      expect(start.mock.calls.slice(2).every((c) => !('coordinator' in c[0]))).toBe(true);
    } finally { start.mockRestore(); }
  });
});

describe('the Settings default', () => {
  it.skipIf(IN_CLEAN_SOURCE)('is on by default at home, and is saved like the other start defaults', async () => {
    const t = makeCtx([`${TEST_ROOT}`]);
    const app = await buildApp(t.ctx, [projectsRoutes]);
    try {
      const put = (payload: unknown) => app.inject({ method: 'PUT', url: '/api/settings', payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
      expect(t.ctx.settings.get().coordinator).toBe(true);
      expect((await put({ coordinator: false })).json().coordinator).toBe(false);
      expect(t.ctx.settings.get().coordinator).toBe(false);
      expect((await put({ coordinator: true })).json().coordinator).toBe(true);
      expect(t.ctx.settings.get().coordinator).toBe(true);
      expect((await put({ coordinator: 'yes' })).statusCode).toBe(400);
    } finally { await app.close(); await t.cleanup(); }
  });
});

describe.skipIf(IN_CLEAN_SOURCE)('the one-time switch to Coordinator by default (2026-11-22)', () => {
  it.skipIf(IN_CLEAN_SOURCE)('turns on a saved false from before once, then leaves his own choice alone', () => {
    const kv = new KV(openDb(':memory:'));
    kv.set('settings', { theme: 'dark', coordinator: false });
    const first = new SettingsStore(kv);
    expect(first.get().coordinator).toBe(true);
    expect(first.get().theme).toBe('dark');
    expect(kv.get(KV_COORDINATOR_DEFAULT, null)).toBe('2026-11-22');
    first.update({ coordinator: false }); // his own choice afterwards
    expect(new SettingsStore(kv).get().coordinator).toBe(false);
  });

  it('writes no settings when there were none saved', () => {
    const kv = new KV(openDb(':memory:'));
    expect(new SettingsStore(kv).get().coordinator).toBe(true);
    expect(kv.get('settings', null)).toBeNull();
  });
});

describe("the coordinator's rules (it only coordinates and answers the person)", () => {
  it('never does any work itself: every task goes to a background agent, coding to the main coder', () => {
    const note = coordinatorNote();
    expect(note).toContain('Never do any of the work yourself, under any circumstances');
    expect(note).toContain('not one command, not a file read, search or lookup');
    expect(note).toContain('goes to a background agent');
    expect(note).toContain('goes to the main-coder agent');
    expect(note).toContain('Read a file only to edit one of those');
    expect(note).not.toMatch(/by reading files/); // the old way of answering him itself
    expect(coordinatorInterviewNote()).toContain('still goes to a background helper');
  });
});

describe('a resume the window has no record of (coordinator: settings, 2026-11-22)', () => {
  /** A conversation CodeWorks has no record of either way: started plain, ended, then both records taken away (as from before). */
  const unknown = async (f: ReturnType<typeof fake>, o: Record<string, unknown> = {}) => {
    const n = await f.s.start({ project: TEST, model: 'sonnet', ...o });
    f.end(n.sessionId);
    delete f.launch(n.sessionId)!.coordinator;
    f.kv.set(KV_COORDINATOR_KINDS, {});
    return n.sessionId;
  };

  it('takes Settings\' default only when the window asks for it', async () => {
    const f = fake({ coordinator: true });
    const id = await unknown(f);
    await f.s.start({ project: TEST, resume: id });
    expect(f.argvs.at(-1)).not.toContain('--agent'); // the API's own default stays plain
    f.end(id); delete f.launch(id)!.coordinator; f.kv.set(KV_COORDINATOR_KINDS, {});
    await f.s.start({ project: TEST, resume: id, coordinatorDefault: true });
    expectCoordinator(f.argvs.at(-1)!, f.flag);
    expect(f.launch(id)!.coordinator).toBe(true);
  });

  it('never with Settings off, nor for a conversation on the second account', async () => {
    const off = fake({ coordinator: false });
    const a = await unknown(off);
    await off.s.start({ project: TEST, resume: a, coordinatorDefault: true });
    expect(off.argvs.at(-1)).not.toContain('--agent');
    const on = fake({ coordinator: true });
    const b = await unknown(on, { account: '2' });
    await on.s.start({ project: TEST, resume: b, coordinatorDefault: true, account: '2' });
    expect(on.argvs.at(-1)).not.toContain('--agent');
  });

  it('never for a helper a Claude session opened, even once its view is gone', async () => {
    const f = fake({ coordinator: true });
    const id = await unknown(f, { starter: { tmux: 'cw-test-1', id: '11111111-2222-3333-4444-555555555555' } });
    delete (f.s.get(id) as { helper?: unknown }).helper; // the view's mark gone; the lasting starter record stays
    await f.s.start({ project: TEST, resume: id, coordinatorDefault: true });
    expect(f.argvs.at(-1)).not.toContain('--agent');
  });

  it('a recorded kind wins over the default, even once the window\'s record is gone (the lasting record in kv)', async () => {
    const f = fake({ coordinator: true });
    const plain = await f.s.start({ project: TEST, model: 'sonnet' });
    f.end(plain.sessionId);
    delete f.launch(plain.sessionId)!.coordinator; // the view's record gone; the lasting one says plain
    await f.s.start({ project: TEST, resume: plain.sessionId, coordinatorDefault: true });
    expect(f.argvs.at(-1)).not.toContain('--agent');
    const g = fake({ coordinator: false });
    const coord = await g.s.start({ project: TEST, coordinator: true });
    g.end(coord.sessionId);
    delete g.launch(coord.sessionId)!.coordinator; // the lasting one says coordinator, whatever Settings says
    await g.s.start({ project: TEST, resume: coord.sessionId, coordinatorDefault: true });
    expectCoordinator(g.argvs.at(-1)!, g.flag);
  });
});

describe('POST /api/sessions: coordinator: settings', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  beforeAll(async () => { t = makeCtx([TEST_ROOT]); app = await buildApp(t.ctx, []); });
  afterAll(async () => { await app.close(); await t.cleanup(); });
  it('asks for the default only on a resume', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-test-1', sessionId: 'sid' });
    try {
      const post = (payload: unknown) => app.inject({ method: 'POST', url: '/api/sessions', payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
      await post({ project: TEST, coordinator: 'settings' });
      await post({ project: TEST, resume: '11111111-2222-3333-4444-555555555555', coordinator: 'settings' });
      expect(start.mock.calls.map((c) => [c[0].coordinator, c[0].coordinatorDefault])).toEqual([[undefined, undefined], [undefined, true]]);
    } finally { start.mockRestore(); }
  });
});
