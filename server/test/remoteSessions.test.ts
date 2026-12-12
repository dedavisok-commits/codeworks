import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Health } from '../src/ctx.js';
import type { NewCwEvent } from '../src/lib/events.js';
import { resetFolderSafetyCache } from '../src/lib/folderSafety.js';
import type { SessionView } from '../src/lib/state.js';
import { HostUnreachable, RemoteCommandError } from '../src/services/remote/ssh.js';
import type { BoxTmuxes } from '../src/services/remote/tmux.js';
import { Sessions, TAKEN_OFF } from '../src/services/sessions.js';
import { freeName, type Tmux, type TmuxSession } from '../src/services/tmux.js';
import { testProject } from './testProject.js';
import { boxName } from '../src/lib/owner.js';

// A throwaway projects folder with its "test" project (never a real folder of this machine).
const TP = testProject();

// Sessions on other boxes: the name-to-box map, the box's tmux for its sessions,
// reconcile per box, and events that can only change sessions on their own box. Every tmux here is a stand-in: nothing
// reaches a machine, and no real tmux is started.

const B = 'bbbbbbbb-0000-4000-8000-000000000001'; // a session on box lamp2
const L = 'aaaaaaaa-0000-4000-8000-000000000001'; // a session on this server
const BOX_NAME = 'cw-lamp2-blog-1';
const LOCAL_NAME = 'cw-shop-1';

class FakeTmux {
  /** `tmuxId`: tmux's own id for the session ("$3"), listed when set. */
  sessions: Array<{ name: string; dead?: boolean; created?: number; tmuxId?: string }> = [];
  /** Runs right after a list is answered (another session starting under a freed name, before the next command). */
  afterList: () => void = () => undefined;
  /** Thrown by kill (the box's answer for a session that isn't there, or any other failure). */
  killError: Error | null = null;
  killedIds: string[] = [];
  /** Each pane's first process (what `display-message -p '#{pane_pid}'` prints), by name. */
  panePids: Record<string, number> = {};
  /** The pane pid reads (display-message) asked of this tmux. */
  pidReads: string[] = [];
  /** 'down': the box can't be reached; 'broken': it answers with an error that isn't "no server". */
  state: 'up' | 'down' | 'broken' = 'up';
  killed: string[] = [];
  screens = 0;
  constructor(readonly id: string) {}
  private check() {
    if (this.state === 'down') throw new HostUnreachable(this.id, 'timed out');
    if (this.state === 'broken') throw new RemoteCommandError(this.id, 1, 'tmux: something odd\n');
  }
  async list(): Promise<TmuxSession[]> {
    this.check();
    const out = this.sessions.map((s) => ({ name: s.name, created: s.created ?? 0, attached: 0, cwd: '/x', command: 'claude', dead: !!s.dead, ...(s.tmuxId ? { id: s.tmuxId } : {}) }));
    this.afterList();
    return out;
  }
  async tmux(args: string[]) {
    this.check();
    if (args[0] !== 'display-message') throw new Error(`unexpected tmux ${args.join(' ')}`);
    const name = args[args.indexOf('-t') + 1].replace(/^=|:$/g, '');
    this.pidReads.push(name);
    if (!(name in this.panePids)) throw new RemoteCommandError(this.id, 1, `can't find session: ${name}\n`);
    return `${this.panePids[name]}\t/x\n`;
  }
  async kill(name: string) {
    this.check();
    if (this.killError) throw this.killError;
    this.killed.push(name); this.sessions = this.sessions.filter((s) => s.name !== name);
  }
  async killId(id: string) {
    this.check();
    this.killedIds.push(id);
    if (!this.sessions.some((s) => s.tmuxId === id)) throw new Error(`can't find session: ${id}`);
    this.sessions = this.sessions.filter((s) => s.tmuxId !== id);
  }
  async screen() { this.check(); this.screens++; return `last words on ${this.id}\nPane is dead (status 1)`; }
  async nextName(project: string) { return freeName('cw-', project, new Set(this.sessions.map((s) => s.name))); }
  /** Nothing runs; the session is listed from now on. */
  async create(name: string) { this.sessions.push({ name }); }
}

function view(id: string, o: Partial<SessionView> = {}): SessionView {
  const now = Date.now();
  return { id, project: 'shop', cwd: `${TP.root}/shop`, status: 'working', since: now, activity: 'Working', subagents: [], tasks: [], startedAt: now, lastEventAt: now, source: 'codeworks', ...o };
}

interface Setup {
  s: Sessions;
  local: FakeTmux;
  box: FakeTmux;
  saved: NewCwEvent[];
  health: Health;
  kv: { get: (k: string, d: unknown) => unknown; set: (k: string, v: unknown) => void; store: Map<string, unknown> };
  listed: string[];
  /** Settings' box list (BoxTmuxes.listed); `listed` is the boxes with a connection. */
  onList: string[];
}

/**
 * Sessions as after a restart: one session on box lamp2 (BOX_NAME) and one here (LOCAL_NAME), both live. `listed` is the
 * box list (Connections' ids); `boxes: false` leaves the box dependency out altogether, as tests and older code do.
 */
function setup(o: { seed?: boolean; boxes?: false; stateBase?: string; settings?: Record<string, unknown>; enabled?: () => boolean } = {}): Setup {
  const local = new FakeTmux('local');
  const box = new FakeTmux('lamp2');
  const listed = ['lamp2'];
  const onList = ['lamp2'];
  const store = new Map<string, unknown>();
  const kv = { store, get: (k: string, d: unknown) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k: string, v: unknown) => { store.set(k, structuredClone(v)); } };
  if (o.seed !== false) {
    kv.set('tmuxMap', { [BOX_NAME]: B, [LOCAL_NAME]: L });
    kv.set('tmuxHost', { [BOX_NAME]: 'lamp2' });
    kv.set('sessionViews', [view(B, { tmux: BOX_NAME, host: 'lamp2', project: 'lamp2:blog', cwd: '/home/u/projects/blog' }), view(L, { tmux: LOCAL_NAME })]);
    local.sessions = [{ name: LOCAL_NAME }];
    box.sessions = [{ name: BOX_NAME }];
  }
  const saved: NewCwEvent[] = [];
  let n = 0;
  const events = { add: (e: NewCwEvent) => { saved.push(e); return { ...e, id: ++n }; } };
  const bus = { emitEvent() {}, emit() {}, broadcast() {} };
  const health: Health = { startedAt: 0, hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null };
  const boxes: BoxTmuxes = { ids: () => [...listed], listed: () => [...onList], tmux: (id) => (listed.includes(id) && id === 'lamp2' ? (box as unknown as Tmux) : undefined) };
  const settings = { allowBypass: false, projectRoots: [], ...o.settings };
  const s = new Sessions(events as never, kv as never, bus as never, local as never, { get: () => settings } as never, o.stateBase ?? os.tmpdir(), o.boxes === false ? {} : { boxes, health, ...(o.enabled ? { enabled: o.enabled } : {}) });
  s.trustWatch = { everyMs: 5, forMs: 0 };
  return { s, local, box, saved, health, kv, listed, onList };
}

const hook = (s: Sessions, id: string, kind: string, extra: Partial<NewCwEvent> = {}, payload: Record<string, unknown> = {}) =>
  s.ingest({ ts: Date.now(), session_id: id, project: '', agent: 'main', kind, summary: kind, payload: { hook_event_name: kind, ...payload }, ...extra });

describe('reconcile with a box', () => {
  it('a box that drops mid-session keeps its session: not ended, not unmapped, only marked unreachable', async () => {
    const { s, box, kv } = setup();
    box.state = 'down';
    await s.reconcile();
    await s.reconcile();
    const v = s.get(B)!;
    expect(v.status).toBe('working');
    expect(v.tmux).toBe(BOX_NAME);
    expect(v.hostDown).toBe(true);
    expect(s.hostOf(BOX_NAME)).toBe('lamp2');
    expect(s.claudeIdFor(BOX_NAME)).toBe(B);
    expect((kv.get('tmuxHost', {}) as Record<string, string>)[BOX_NAME]).toBe('lamp2');
    // This server's own session is checked as always.
    expect(s.get(L)!.status).toBe('working');
    expect(s.get(L)!.hostDown).toBeUndefined();
  });

  it('this box\'s tmux list never ends a box session (its name is not on this box)', async () => {
    const { s, local, box } = setup();
    box.state = 'down';
    local.sessions = [{ name: LOCAL_NAME }]; // no BOX_NAME here, as on the real box
    await s.reconcile();
    expect(s.get(B)!.tmux).toBe(BOX_NAME);
    expect(s.get(B)!.status).toBe('working');
  });

  it('when the box answers again, hostDown clears; a session gone from the box then ends as on this box', async () => {
    const { s, box, kv } = setup();
    box.state = 'down';
    await s.reconcile();
    box.state = 'up';
    await s.reconcile();
    expect(s.get(B)!.hostDown).toBeUndefined();
    expect(s.get(B)!.status).toBe('working');
    box.sessions = [];
    // Missing at one check only: not ended yet (it may have been one check gone wrong).
    await s.reconcile();
    expect(s.get(B)!.status).toBe('working');
    expect(s.hostOf(BOX_NAME)).toBe('lamp2');
    await s.reconcile();
    expect(s.get(B)!.status).toBe('done');
    expect(s.get(B)!.tmux).toBeUndefined();
    expect(s.hostOf(BOX_NAME)).toBeUndefined();
    expect(kv.get('tmuxHost', null)).toEqual({});
    expect(s.get(L)!.status).toBe('working');
  });

  it('a box taken off the list: its sessions end and their names go, without contacting anything', async () => {
    const { s, local, box, listed, onList, kv } = setup();
    let lists = 0;
    const realList = box.list.bind(box);
    box.list = async () => { lists++; return await realList(); };
    listed.length = 0; // its connection was ended
    onList.length = 0; // and it is no longer in Settings
    await s.reconcile();
    const v = s.get(B)!;
    expect(v.status).toBe('done');
    expect(v.activity).toBe(TAKEN_OFF);
    expect(v.tmux).toBeUndefined();
    expect(v.hostDown).toBeUndefined();
    expect(s.hostOf(BOX_NAME)).toBeUndefined();
    expect(s.claudeIdFor(BOX_NAME)).toBeUndefined();
    expect(kv.get('tmuxHost', null)).toEqual({});
    expect(kv.get('tmuxMap', null)).toEqual({ [LOCAL_NAME]: L });
    expect(lists).toBe(0);
    expect(box.killed).toEqual([]);
    expect(local.killed).toEqual([]);
    expect(s.get(L)!.status).toBe('working');
  });

  // clean-optional-features review: turning Other boxes off ended every box session (the box list Sessions read was the
  // switch's, empty while off) and turning it on again didn't bring them back.
  it('Other boxes switched off: box sessions are only marked not reachable, never ended, and come back when it is on', async () => {
    let on = true;
    const { s, box, listed, kv } = setup({ enabled: () => on });
    let lists = 0;
    const realList = box.list.bind(box);
    box.list = async () => { lists++; return await realList(); };
    on = false; // the connection may still be there for a moment: nothing is asked of the box anyway
    await s.reconcile();
    listed.length = 0; // then the box manager lets go of it
    await s.reconcile();
    await s.reconcile();
    expect(lists).toBe(0);
    expect(s.get(B)!.status).toBe('working');
    expect(s.get(B)!.activity).not.toBe(TAKEN_OFF);
    expect(s.get(B)!.hostDown).toBe(true);
    expect(s.hostOf(BOX_NAME)).toBe('lamp2');
    expect(s.claudeIdFor(BOX_NAME)).toBe(B);
    expect(kv.get('tmuxHost', null)).toEqual({ [BOX_NAME]: 'lamp2' });
    on = true;
    listed.push('lamp2');
    await s.reconcile();
    expect(lists).toBe(1);
    expect(s.get(B)!.hostDown).toBeUndefined();
    expect(s.get(B)!.status).toBe('working');
    expect(s.hostOf(BOX_NAME)).toBe('lamp2');
  });

  it("closing a box session while Other boxes is off says the switch is off (not that the box isn't listed), and keeps it", async () => {
    let on = true;
    const { s, box, listed, kv } = setup({ enabled: () => on });
    let kills = 0;
    box.kill = async () => { kills++; };
    on = false;
    listed.length = 0; // the box manager lets go of it while the switch is off
    const err = await s.kill(BOX_NAME).then(() => null, (e: Error & { statusCode?: number }) => e);
    expect(err?.statusCode).toBe(409);
    expect(err?.message).toMatch(/^Other boxes is turned off \(Settings › Features\), so CodeWorks doesn't reach .* \(lamp2\) and nothing was closed there\./);
    expect(err?.message).not.toMatch(/not on the box list/);
    expect(kills).toBe(0);
    expect(s.hostOf(BOX_NAME)).toBe('lamp2');
    expect(s.claudeIdFor(BOX_NAME)).toBe(B);
    expect(kv.get('tmuxHost', null)).toEqual({ [BOX_NAME]: 'lamp2' });
    expect(() => s.tmuxFor(BOX_NAME)).toThrow(/Other boxes is turned off/);
  });

  it('the box lists index.ts wires: off, nothing is reached, and Settings\' list still says which boxes are listed', async () => {
    const { boxLists } = await import('../src/services/remote/boxLists.js');
    let on = false;
    const saved = [{ id: 'lamp2' }, { id: 'lamp3' }] as never[];
    const l = boxLists(() => saved, () => on);
    expect(l.active()).toEqual([]);
    expect(l.listed()).toEqual(['lamp2', 'lamp3']);
    on = true;
    expect(l.active()).toEqual(saved);
    expect(l.listed()).toEqual(['lamp2', 'lamp3']);
  });

  it('kill of a session on a box taken off the list ends it here without contacting anything', async () => {
    const { s, local, box, listed, onList, kv } = setup();
    listed.length = 0;
    onList.length = 0;
    await s.kill(BOX_NAME);
    expect(s.get(B)!.status).toBe('done');
    expect(s.get(B)!.activity).toBe(TAKEN_OFF);
    expect(s.hostOf(BOX_NAME)).toBeUndefined();
    expect(kv.get('tmuxHost', null)).toEqual({});
    expect(box.killed).toEqual([]);
    expect(local.killed).toEqual([]);
  });

  it('a box still on the list whose connection couldn\'t be made is down, not taken off: its sessions stay', async () => {
    const { s, local, listed } = setup();
    listed.length = 0; // no connection for it, but Settings still lists it
    await s.reconcile();
    expect(s.get(B)!.hostDown).toBe(true);
    expect(s.get(B)!.status).toBe('working');
    expect(s.hostOf(BOX_NAME)).toBe('lamp2');
    await expect(s.kill(BOX_NAME)).rejects.toMatchObject({ statusCode: 503, message: expect.stringMatching(/^lamp2 \(lamp2\) can't be reached right now \(.*nothing was closed there\)/) });
    expect(local.killed).toEqual([]);
    expect(s.get(B)!.status).toBe('working');
  });

  it('any other failure listing the box changes nothing and is noted in health', async () => {
    const { s, box, health } = setup();
    box.state = 'broken';
    await s.reconcile();
    expect(s.get(B)!.status).toBe('working');
    expect(s.get(B)!.hostDown).toBeUndefined();
    expect(health.lastError?.message).toMatch(/Box lamp2: couldn't list its tmux sessions/);
  });

  it('a dead pane on the box is read and removed through the box\'s tmux, its event stamped with the box', async () => {
    const { s, local, box, saved } = setup();
    box.sessions = [{ name: BOX_NAME, dead: true }];
    await s.reconcile();
    expect(s.get(B)!.status).toBe('failed');
    expect(s.get(B)!.activity).toMatch(/last words on lamp2/);
    expect(box.screens).toBe(1);
    expect(local.screens).toBe(0);
    const failed = saved.find((e) => e.kind === 'cw_session_failed');
    expect(failed).toMatchObject({ session_id: B, host: 'lamp2' });
  });

  it('a session mapped to the box while its list was on the way is kept (only names mapped before the list can end)', async () => {
    const { s, box } = setup();
    const NEW = 'cw-lamp2-blog-2';
    const N = 'bbbbbbbb-0000-4000-8000-000000000002';
    let release!: () => void;
    let calls = 0;
    box.list = async () => { calls++; await new Promise<void>((r) => { release = r; }); return [{ name: BOX_NAME, created: 0, attached: 0, cwd: '', command: '', dead: false }]; };
    const pass = s.reconcile();
    await vi.waitFor(() => expect(calls).toBe(1));
    // A start on the box lands now (start on a box is step 8; this is the mapping it makes).
    hook(s, N, 'session_start', { host: 'lamp2', project: 'lamp2:blog' });
    (s as unknown as { tmuxMap: Record<string, string> }).tmuxMap[NEW] = N;
    s.noteHost(NEW, 'lamp2');
    release();
    await pass;
    expect(s.claudeIdFor(NEW)).toBe(N);
    expect(s.hostOf(NEW)).toBe('lamp2');
    expect(s.get(N)!.status).not.toBe('done');
    expect(s.get(B)!.tmux).toBe(BOX_NAME);
  });

  it('a dead pane whose kill failed is tried again on the next pass, not taken for a pane that just died', async () => {
    const { s, box, saved } = setup();
    const internals = s as unknown as { tmuxMap: Record<string, string> };
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      box.sessions = [{ name: BOX_NAME, dead: true }];
      await s.reconcile();
      expect(s.get(B)!.status).toBe('failed');
      // The pane's name mapped again (as a /clear rebind would), so later passes look at it again.
      const remap = () => { internals.tmuxMap[BOX_NAME] = B; s.noteHost(BOX_NAME, 'lamp2'); };
      remap();
      now += 61_000;
      let kills = 0;
      box.kill = async () => { kills++; throw new HostUnreachable('lamp2', 'timed out'); };
      await s.reconcile();
      expect(kills).toBe(1);
      remap();
      await s.reconcile(); // still past its minute: removed now, not started over
      expect(kills).toBe(2);
      expect(saved.filter((e) => e.kind === 'cw_session_failed')).toHaveLength(1);
    } finally { clock.mockRestore(); }
  });

  it('a session that failed for another reason and then crashes is reported, on this server and on a box', async () => {
    const { s, local, box, saved } = setup();
    // An API error ended a turn (stop_failure): the session is 'failed', its Claude still running. Then Claude crashes.
    hook(s, L, 'stop_failure');
    hook(s, B, 'stop_failure', { host: 'lamp2' });
    expect(s.get(L)!.status).toBe('failed');
    expect(s.get(B)!.status).toBe('failed');
    local.sessions = [{ name: LOCAL_NAME, dead: true }];
    box.sessions = [{ name: BOX_NAME, dead: true }];
    await s.reconcile();
    const failed = saved.filter((e) => e.kind === 'cw_session_failed');
    expect(failed.map((e) => e.session_id).sort()).toEqual([L, B].sort());
    expect(s.get(L)!.activity).toMatch(/^Claude exited unexpectedly: last words on local/);
    expect(s.get(B)!.activity).toMatch(/^Claude exited unexpectedly: last words on lamp2/);
  });

  it('the same pane is reported once: mapped again, or after a restart, it is not a second failure', async () => {
    const { s, local, box, saved, kv } = setup();
    const internals = s as unknown as { tmuxMap: Record<string, string> };
    local.sessions = [{ name: LOCAL_NAME, dead: true }];
    box.sessions = [{ name: BOX_NAME, dead: true }];
    await s.reconcile();
    expect(saved.filter((e) => e.kind === 'cw_session_failed')).toHaveLength(2);
    // Both names mapped again (as a /clear rebind would) within the minute: seen again, not reported again.
    internals.tmuxMap[LOCAL_NAME] = L;
    internals.tmuxMap[BOX_NAME] = B; s.noteHost(BOX_NAME, 'lamp2');
    await s.reconcile();
    expect(saved.filter((e) => e.kind === 'cw_session_failed')).toHaveLength(2);
    // CodeWorks restarts with the names still mapped: the panes it reported are remembered, not reported again.
    kv.set('tmuxMap', { [LOCAL_NAME]: L, [BOX_NAME]: B });
    kv.set('tmuxHost', { [BOX_NAME]: 'lamp2' });
    kv.set('sessionViews', [view(B, { tmux: BOX_NAME, host: 'lamp2', project: 'lamp2:blog' }), view(L, { tmux: LOCAL_NAME })]);
    const again = new Sessions({ add: (e: NewCwEvent) => { saved.push(e); return { ...e, id: 1 }; } } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, local as never, { get: () => ({}) } as never, os.tmpdir(), { boxes: { ids: () => ['lamp2'], tmux: () => box as unknown as Tmux } });
    const screens = local.screens + box.screens;
    await again.reconcile();
    expect(saved.filter((e) => e.kind === 'cw_session_failed')).toHaveLength(2);
    expect(local.screens + box.screens).toBe(screens);
  });
  it('a slow box is skipped while its last list is still running', async () => {
    const { s, box } = setup();
    let release!: () => void;
    let calls = 0;
    box.list = async () => { calls++; await new Promise<void>((r) => { release = r; }); return [{ name: BOX_NAME, created: 0, attached: 0, cwd: '', command: '', dead: false }]; };
    const first = s.reconcile();
    await vi.waitFor(() => expect(calls).toBe(1));
    await s.reconcile(); // returns without waiting on the box
    expect(calls).toBe(1);
    release();
    await first;
    expect(s.get(B)!.tmux).toBe(BOX_NAME);
  });
});

describe('dead panes are removed', () => {
  /** Runs fn with Date.now under the test's control; returns the setter. */
  async function withClock(fn: (advance: (ms: number) => void) => Promise<void>) {
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try { await fn((ms) => { now += ms; }); } finally { clock.mockRestore(); }
  }

  it('on this server: a crashed session\'s pane is reported, kept a minute, then removed', async () => {
    const { s, local, saved, kv } = setup({ boxes: false });
    await withClock(async (advance) => {
      local.sessions = [{ name: LOCAL_NAME, dead: true }];
      await s.reconcile();
      expect(s.get(L)!.status).toBe('failed');
      expect(s.claudeIdFor(LOCAL_NAME)).toBeUndefined(); // its name leaves the map on the first pass, as before
      advance(30_000);
      await s.reconcile();
      expect(local.killed).toEqual([]);
      advance(31_000);
      await s.reconcile();
      expect(local.killed).toEqual([LOCAL_NAME]);
      expect(local.sessions).toEqual([]);
      expect(kv.get('deadPanes', null)).toEqual([]);
      await s.reconcile();
      expect(local.killed).toEqual([LOCAL_NAME]);
    });
    expect(s.get(L)!.status).toBe('failed'); // removing the pane changes nothing about the session
    expect(saved.filter((e) => e.kind === 'cw_session_failed')).toHaveLength(1);
  });

  it('on this server: a session that ended normally has its dead pane removed on the next pass', async () => {
    const { s, local } = setup({ boxes: false });
    hook(s, L, 'session_end');
    local.sessions = [{ name: LOCAL_NAME, dead: true }];
    await s.reconcile();
    expect(s.get(L)!.status).toBe('done');
    expect(local.killed).toEqual([]);
    await s.reconcile();
    expect(local.killed).toEqual([LOCAL_NAME]);
  });

  it('a restart within the minute still removes the pane once the minute has passed', async () => {
    const { s, local, kv } = setup({ boxes: false });
    await withClock(async (advance) => {
      local.sessions = [{ name: LOCAL_NAME, dead: true }];
      await s.reconcile();
      const again = new Sessions({ add: (e: NewCwEvent) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, local as never, { get: () => ({}) } as never, os.tmpdir());
      advance(61_000);
      await again.reconcile();
      expect(local.killed).toEqual([LOCAL_NAME]);
    });
  });

  it('a pane closed by hand before its minute is forgotten without a kill', async () => {
    const { s, local, kv } = setup({ boxes: false });
    await withClock(async (advance) => {
      local.sessions = [{ name: LOCAL_NAME, dead: true }];
      await s.reconcile();
      local.sessions = [];
      await s.reconcile();
      expect(kv.get('deadPanes', null)).toEqual([]);
      // A new session taking the name later is never killed for the old pane.
      local.sessions = [{ name: LOCAL_NAME }];
      advance(61_000);
      await s.reconcile();
      expect(local.killed).toEqual([]);
    });
  });

  it('on a box: removed through the box\'s tmux a minute later; a box that can\'t be reached keeps it for later', async () => {
    const { s, local, box, kv } = setup();
    await withClock(async (advance) => {
      box.sessions = [{ name: BOX_NAME, dead: true }];
      await s.reconcile();
      expect(s.get(B)!.status).toBe('failed');
      expect(s.hostOf(BOX_NAME)).toBeUndefined(); // the box has no session mapped now, only the dead pane to remove
      advance(61_000);
      box.state = 'down';
      await s.reconcile();
      expect(box.killed).toEqual([]);
      expect(kv.get('deadPanes', [])).toEqual([expect.objectContaining({ name: BOX_NAME, host: 'lamp2' })]);
      box.state = 'up';
      let killFails = true;
      const kill = box.kill.bind(box);
      box.kill = async (name: string) => { if (killFails) throw new HostUnreachable('lamp2', 'timed out'); return kill(name); };
      await s.reconcile(); // dropped mid-kill: kept
      expect(kv.get('deadPanes', [])).toHaveLength(1);
      killFails = false;
      await s.reconcile();
      expect(box.killed).toEqual([BOX_NAME]);
      expect(kv.get('deadPanes', null)).toEqual([]);
    });
    expect(local.killed).toEqual([]); // nothing of the box's is ever sent to this server's tmux
  });

  it('a box taken off the list: its dead pane is forgotten without contacting it', async () => {
    const { s, box, listed, onList, kv } = setup();
    await withClock(async (advance) => {
      box.sessions = [{ name: BOX_NAME, dead: true }];
      await s.reconcile();
      listed.length = 0; onList.length = 0;
      let lists = 0;
      box.list = async () => { lists++; return []; };
      advance(61_000);
      await s.reconcile();
      expect(lists).toBe(0);
      expect(box.killed).toEqual([]);
      expect(kv.get('deadPanes', null)).toEqual([]);
    });
  });

  it('on this server: a kill that keeps failing is tried on every pass and noted in health once', async () => {
    const { s, local, health, kv } = setup();
    await withClock(async (advance) => {
      local.sessions = [{ name: LOCAL_NAME, dead: true }];
      await s.reconcile();
      advance(61_000);
      let kills = 0;
      let fail = true;
      const kill = local.kill.bind(local);
      local.kill = async (name: string) => { kills++; if (fail) throw new Error('tmux: lost server\nmore'); return kill(name); };
      health.lastError = null;
      await s.reconcile();
      expect(kills).toBe(1);
      expect(health.lastError?.message).toBe(`Couldn't remove the dead tmux session ${LOCAL_NAME}: tmux: lost server`);
      health.lastError = null;
      await s.reconcile();
      await s.reconcile();
      expect(kills).toBe(3);
      expect(health.lastError).toBeNull();
      expect(kv.get('deadPanes', [])).toEqual([expect.objectContaining({ name: LOCAL_NAME, killNoted: true })]);
      fail = false;
      await s.reconcile();
      expect(local.killed).toEqual([LOCAL_NAME]);
      expect(kv.get('deadPanes', null)).toEqual([]);
    });
  });

  it('on a box: a kill that fails is tried again without a note in health (the box\'s status tells)', async () => {
    const { s, box, health } = setup();
    await withClock(async (advance) => {
      box.sessions = [{ name: BOX_NAME, dead: true }];
      await s.reconcile();
      advance(61_000);
      let kills = 0;
      box.kill = async () => { kills++; throw new RemoteCommandError('lamp2', 1, 'tmux: lost server\n'); };
      health.lastError = null;
      await s.reconcile();
      await s.reconcile();
      expect(kills).toBe(2);
      expect(health.lastError).toBeNull();
    });
  });

  it('a pane under the same name with another created time is another pane: its crash is reported too', async () => {
    const { s, box, saved } = setup();
    const internals = s as unknown as { tmuxMap: Record<string, string> };
    const failures = () => saved.filter((e) => e.kind === 'cw_session_failed').length;
    box.sessions = [{ name: BOX_NAME, dead: true, created: 1_000 }];
    await s.reconcile();
    expect(failures()).toBe(1);
    // The box drops before its dead pane is removed; meanwhile its tmux restarts and the session is resumed under the same
    // name, works, and crashes again.
    box.state = 'down';
    await s.reconcile();
    box.state = 'up';
    box.sessions = [{ name: BOX_NAME, dead: true, created: 2_000 }];
    internals.tmuxMap[BOX_NAME] = B;
    s.noteHost(BOX_NAME, 'lamp2');
    hook(s, B, 'prompt', { host: 'lamp2' });
    await s.reconcile();
    expect(failures()).toBe(2);
    expect(s.get(B)!.status).toBe('failed');
    expect(box.killed).toEqual([]); // reported first, removed a minute later as any crashed pane
    await s.reconcile(); // the same pane again: not a third failure
    expect(failures()).toBe(2);
  });

});

describe('events only change sessions on their own box', () => {
  it('a box event can\'t touch a this server session: dropped, counted, never recorded', () => {
    const { s, saved, health } = setup();
    const r = hook(s, L, 'session_end', { host: 'lamp2' });
    expect(r.id).toBe(0);
    expect(s.get(L)!.status).toBe('working');
    expect(s.droppedCrossHost).toBe(1);
    expect(health.lastError?.message).toMatch(/Dropped a session_end event from box lamp2 for a session on this box/);
    expect(saved).toEqual([]);
  });

  it('this box\'s hooks can\'t touch a box session, nor can another box\'s', () => {
    const { s, saved } = setup();
    hook(s, B, 'session_end');
    hook(s, B, 'session_end', { host: 'lamp3' });
    expect(s.get(B)!.status).toBe('working');
    expect(s.droppedCrossHost).toBe(2);
    expect(saved).toEqual([]);
  });

  it('its own box\'s events apply; CodeWorks\' own events for it are stamped with its box', () => {
    const { s, saved } = setup();
    hook(s, B, 'stop', { host: 'lamp2' });
    expect(s.get(B)!.status).toBe('idle');
    s.ingest({ ts: Date.now(), session_id: B, project: 'lamp2:blog', agent: 'main', kind: 'note', summary: 'Note: hi', payload: { text: 'hi' } });
    expect(saved.map((e) => [e.kind, e.host])).toEqual([['stop', 'lamp2'], ['note', 'lamp2']]);
    expect(s.droppedCrossHost).toBe(0);
  });

  it('a box event for a session not seen yet makes a view on that box', () => {
    const { s } = setup();
    const id = 'cccccccc-0000-4000-8000-000000000001';
    hook(s, id, 'session_start', { host: 'lamp2', project: 'lamp2:wiki' });
    expect(s.get(id)).toMatchObject({ host: 'lamp2', project: 'lamp2:wiki' });
    hook(s, id, 'stop'); // and now this box can't touch it
    expect(s.droppedCrossHost).toBe(1);
  });

  it('/clear rebinds a pane only on the same box', () => {
    const { s } = setup();
    const cwd = '/home/u/projects/blog';
    hook(s, B, 'session_end', { host: 'lamp2' }, { reason: 'clear', cwd });
    // A conversation on this box in a folder with the same path is not the box's pane.
    const here = 'dddddddd-0000-4000-8000-000000000001';
    hook(s, here, 'session_start', {}, { source: 'clear', cwd });
    expect(s.get(here)!.tmux).toBeUndefined();
    expect(s.claudeIdFor(BOX_NAME)).toBe(B);
    // The box's own new conversation takes the pane.
    const next = 'eeeeeeee-0000-4000-8000-000000000001';
    hook(s, next, 'session_start', { host: 'lamp2' }, { source: 'clear', cwd });
    expect(s.claudeIdFor(BOX_NAME)).toBe(next);
    expect(s.get(next)).toMatchObject({ tmux: BOX_NAME, host: 'lamp2' });
  });

  it('a /clear on this box is never taken over by a box\'s new conversation', () => {
    const { s } = setup();
    const cwd = `${TP.root}/shop`;
    hook(s, L, 'session_end', {}, { reason: 'clear', cwd });
    const fromBox = 'ffffffff-0000-4000-8000-000000000001';
    hook(s, fromBox, 'session_start', { host: 'lamp2' }, { source: 'clear', cwd });
    expect(s.claudeIdFor(LOCAL_NAME)).toBe(L);
    expect(s.get(fromBox)!.tmux).toBeUndefined();
  });
});

describe('claude agents records', () => {
  it('apply only to sessions on the box that listed them', () => {
    const { s } = setup();
    s.applyAgent({ sessionId: B, state: 'blocked', waitingFor: 'x' }); // this box's poll
    s.applyAgent({ sessionId: B, state: 'blocked', waitingFor: 'x' }, 'lamp3');
    s.applyAgent({ sessionId: L, state: 'blocked', waitingFor: 'x' }, 'lamp2');
    expect(s.get(B)!.status).toBe('working');
    expect(s.get(L)!.status).toBe('working');
    s.applyAgent({ sessionId: B, state: 'blocked', waitingFor: 'x' }, 'lamp2');
    expect(s.get(B)!.status).toBe('needs_input');
    s.applyAgent({ sessionId: L, state: 'blocked', waitingFor: 'x' });
    expect(s.get(L)!.status).toBe('needs_input');
  });

  it('a change in what a box session needs the owner for is pushed, even while its status stays the same', () => {
    const { s } = setup();
    const push = vi.spyOn(s, 'schedulePush');
    s.applyAgent({ sessionId: B, status: 'waiting', waitingFor: 'permission prompt' }, 'lamp2');
    expect(push).toHaveBeenCalledTimes(1);
    s.applyAgent({ sessionId: B, status: 'waiting', waitingFor: 'permission prompt' }, 'lamp2');
    expect(push).toHaveBeenCalledTimes(1); // nothing changed
    s.applyAgent({ sessionId: B, status: 'waiting', waitingFor: 'dialog open' }, 'lamp2');
    expect(s.get(B)).toMatchObject({ status: 'needs_input', needs: { message: 'A question is open in the terminal' } });
    expect(push).toHaveBeenCalledTimes(2);
  });

  it('reapMissing (this box\'s list) never ends a session on a box', () => {
    const { s } = setup({ seed: false });
    const old = Date.now() - 10 * 60_000;
    hook(s, B, 'prompt', { host: 'lamp2', ts: old });
    hook(s, L, 'prompt', { ts: old });
    s.reapMissing(new Set());
    expect(s.get(B)!.status).toBe('working');
    expect(s.get(L)!.status).toBe('done');
  });
});

describe('/clear in a box session, followed from the box\'s claude agents list', () => {
  const NEXT = 'eeeeeeee-0000-4000-8000-000000000002';
  const THIRD = 'eeeeeeee-0000-4000-8000-000000000003';

  it('a record under a new id whose pid is a box pane\'s moves the pane, its name and its box to the new conversation', async () => {
    const { s, box, local, kv } = setup();
    box.panePids[BOX_NAME] = 4242;
    s.setName(B, 'Blog work');
    const push = vi.spyOn(s, 'schedulePush');
    await s.followBoxClear('lamp2', [{ sessionId: NEXT, pid: 4242 }]);
    expect(s.claudeIdFor(BOX_NAME)).toBe(NEXT);
    expect(s.hostOf(BOX_NAME)).toBe('lamp2');
    expect((kv.get('tmuxMap', {}) as Record<string, string>)[BOX_NAME]).toBe(NEXT);
    expect(s.get(NEXT)).toMatchObject({ tmux: BOX_NAME, host: 'lamp2', project: 'lamp2:blog', cwd: '/home/u/projects/blog', name: 'Blog work', source: 'codeworks' });
    expect(s.get(B)).toMatchObject({ status: 'done', tmux: undefined });
    expect(push).toHaveBeenCalled();
    expect(local.pidReads).toEqual([]);
    // The box's records now land on the new conversation.
    s.applyAgent({ sessionId: NEXT, status: 'busy' }, 'lamp2');
    expect(s.get(NEXT)!.status).toBe('working');
    // A second /clear: the pane's pid is known, so the box isn't asked again.
    await s.followBoxClear('lamp2', [{ sessionId: THIRD, pid: 4242 }]);
    expect(box.pidReads).toEqual([BOX_NAME]);
    expect(s.claudeIdFor(BOX_NAME)).toBe(THIRD);
    expect(s.get(NEXT)).toMatchObject({ status: 'done', tmux: undefined });
  });

  it('the pane pid is read only for a conversation without a pane, once while the pane stays mapped to one session', async () => {
    const { s, box } = setup();
    box.panePids[BOX_NAME] = 4242;
    await s.followBoxClear('lamp2', [{ sessionId: B, pid: 4242 }]); // the pane's own conversation: nothing to ask
    expect(box.pidReads).toEqual([]);
    await s.followBoxClear('lamp2', [{ sessionId: NEXT, pid: 999 }]); // another Claude on the box, not in a CodeWorks pane
    await s.followBoxClear('lamp2', [{ sessionId: NEXT, pid: 999 }]);
    expect(box.pidReads).toEqual([BOX_NAME]);
    expect(s.claudeIdFor(BOX_NAME)).toBe(B);
    expect(s.get(NEXT)).toBeUndefined();
    // The name taken by another session since (closed and started again): its pane's pid is read again.
    const OTHER = 'bbbbbbbb-0000-4000-8000-000000000009';
    (s as unknown as { tmuxMap: Record<string, string> }).tmuxMap[BOX_NAME] = OTHER;
    box.panePids[BOX_NAME] = 5555;
    await s.followBoxClear('lamp2', [{ sessionId: NEXT, pid: 5555 }]);
    expect(box.pidReads).toEqual([BOX_NAME, BOX_NAME]);
    expect(s.claudeIdFor(BOX_NAME)).toBe(NEXT);
  });

  it('a pane whose pid couldn\'t be read is asked again next time', async () => {
    const { s, box } = setup();
    await s.followBoxClear('lamp2', [{ sessionId: NEXT, pid: 4242 }]);
    expect(s.claudeIdFor(BOX_NAME)).toBe(B);
    box.panePids[BOX_NAME] = 4242;
    await s.followBoxClear('lamp2', [{ sessionId: NEXT, pid: 4242 }]);
    expect(box.pidReads).toEqual([BOX_NAME, BOX_NAME]);
    expect(s.claudeIdFor(BOX_NAME)).toBe(NEXT);
  });

  it('never across boxes: another box\'s list moves nothing, nor is a conversation seen elsewhere moved into a box pane', async () => {
    const { s, box, local } = setup();
    box.panePids[BOX_NAME] = 4242;
    local.panePids[LOCAL_NAME] = 4242;
    await s.followBoxClear('lamp3', [{ sessionId: NEXT, pid: 4242 }]);
    expect(s.claudeIdFor(BOX_NAME)).toBe(B);
    expect(s.claudeIdFor(LOCAL_NAME)).toBe(L);
    expect(box.pidReads).toEqual([]);
    expect(local.pidReads).toEqual([]);
    hook(s, NEXT, 'session_start'); // a conversation on this server under that id
    await s.followBoxClear('lamp2', [{ sessionId: NEXT, pid: 4242 }]);
    expect(s.claudeIdFor(BOX_NAME)).toBe(B);
    expect(s.get(NEXT)!.host).toBeUndefined();
    expect(s.get(B)!.status).toBe('working');
    // Two conversations under one pid can't be told apart: nothing moves.
    await s.followBoxClear('lamp2', [{ sessionId: THIRD, pid: 4242 }, { sessionId: 'eeeeeeee-0000-4000-8000-000000000004', pid: 4242 }]);
    expect(s.claudeIdFor(BOX_NAME)).toBe(B);
  });
});

describe('review fixes: late log lines, Resume after /exit, dead panes by id, closing a box session', () => {
  /** An event as the box's log copy hands it in: it names its box. */
  const fromLog = (s: Sessions, kind: string, payload: Record<string, unknown> = {}, summary = kind) =>
    s.ingest({ ts: Date.now(), session_id: B, project: 'lamp2:blog', agent: 'main', kind, summary, payload, host: 'lamp2' });

  it("late lines from a box's log copy never bring a closed session back: recorded on the timeline, not applied", async () => {
    const { s, saved } = setup();
    fromLog(s, 'pre_tool_use', { tool_use_id: 't1', tool_name: 'Bash' }, 'Bash: npm test');
    expect(s.get(B)!.pendingTools?.map((t) => t.id)).toEqual(['t1']);
    await s.kill(BOX_NAME); // The owner closes it while its last lines are still to be copied
    const v = s.get(B)!;
    expect(v.status).toBe('done');
    const before = JSON.stringify(v);
    const n = saved.length;
    // The copy catches up: the lines Claude wrote before it was closed.
    fromLog(s, 'prompt', {}, 'Prompt: carry on');
    fromLog(s, 'pre_tool_use', { tool_use_id: 't2', tool_name: 'Bash' }, 'Bash: npm run build');
    fromLog(s, 'notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    fromLog(s, 'stop_failure', {}, 'API error');
    expect(saved.length).toBe(n + 4); // on the timeline
    expect(saved.slice(n).every((e) => e.host === 'lamp2')).toBe(true);
    expect(JSON.stringify(s.get(B))).toBe(before); // status, needs, activity, pending tools: all as they were
    expect(s.get(B)!.status).toBe('done');
    expect(s.get(B)!.needs).toBeUndefined();
    expect(s.get(B)!.activity).toBe('Closed from CodeWorks');
    expect(s.get(B)!.pendingTools?.map((t) => t.id)).toEqual(['t1']);
  });

  it('…the same for a box session reconcile found gone (failed, no pane); a live box session still takes its lines', async () => {
    const { s, box } = setup();
    box.sessions = [{ name: BOX_NAME, dead: true }];
    await s.reconcile(); // marked failed with its last words
    box.sessions = [];
    await s.reconcile(); // gone: no pane
    expect(s.get(B)!.status).toBe('failed');
    expect(s.get(B)!.tmux).toBeUndefined();
    fromLog(s, 'prompt', {}, 'Prompt: carry on');
    expect(s.get(B)!.status).toBe('failed');
    // A box session that runs is unchanged: its log lines are its status.
    const x = setup();
    x.s.ingest({ ts: Date.now(), session_id: B, project: 'lamp2:blog', agent: 'main', kind: 'stop', summary: 'stop', payload: {}, host: 'lamp2' });
    expect(x.s.get(B)!.status).toBe('idle');
  });

  it('/exit then Resume within 10 s on this server: not refused, and reconcile then removes only the old pane', async () => {
    const { s, local, saved } = setup({ settings: { projectRoots: [`${TP.root}`] } });
    // /exit: SessionEnd arrives and the pane is dead (remain-on-exit), but reconcile hasn't passed yet: the view still
    // carries the pane's name.
    hook(s, L, 'session_end', {}, { reason: 'prompt_input_exit' });
    local.sessions = [{ name: LOCAL_NAME, dead: true }];
    expect(s.get(L)!).toMatchObject({ status: 'done', tmux: LOCAL_NAME });
    const r = await s.start({ project: `${TP.project}`, resume: L, snapshot: false });
    expect(r.sessionId).toBe(L);
    expect(r.tmux).not.toBe(LOCAL_NAME);
    expect(s.get(L)!).toMatchObject({ status: 'idle', tmux: r.tmux });
    await s.reconcile();
    await s.reconcile();
    expect(local.killed).toEqual([LOCAL_NAME]); // the old pane is removed
    expect(s.get(L)!).toMatchObject({ status: 'idle', tmux: r.tmux }); // the resumed one goes on, not taken for a crash
    expect(saved.some((e) => e.kind === 'cw_session_failed')).toBe(false);
    expect(s.claudeIdFor(r.tmux)).toBe(L);
    // Now it really runs: a second Resume is refused.
    await expect(s.start({ project: `${TP.project}`, resume: L, snapshot: false })).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining(`on ${boxName()}, ${r.tmux}`) });
  });

  it('a dead pane is removed by its tmux id: a session started under the freed name meanwhile is never killed', async () => {
    const { s, local } = setup();
    hook(s, L, 'session_end', {}, { reason: 'prompt_input_exit' });
    local.sessions = [{ name: LOCAL_NAME, dead: true, tmuxId: '$1' }];
    await s.reconcile(); // seen
    // Right after the next list, the dead one is gone and a new session takes its name (as a start here would).
    local.afterList = () => { local.afterList = () => undefined; local.sessions = [{ name: LOCAL_NAME, tmuxId: '$2' }]; };
    await s.reconcile();
    expect(local.killedIds).toEqual(['$1']);
    expect(local.killed).toEqual([]); // never by name
    expect(local.sessions).toEqual([{ name: LOCAL_NAME, tmuxId: '$2' }]);
  });

  it('closing a box session the box says is already gone closes it here: done, its name forgotten', async () => {
    const { s, box, kv } = setup();
    box.killError = new RemoteCommandError('lamp2', 1, `can't find session: ${BOX_NAME}\n`);
    await s.kill(BOX_NAME);
    expect(s.get(B)!).toMatchObject({ status: 'done', activity: 'Closed from CodeWorks' });
    expect(s.get(B)!.tmux).toBeUndefined();
    expect(s.hostOf(BOX_NAME)).toBeUndefined();
    expect(s.claudeIdFor(BOX_NAME)).toBeUndefined();
    expect((kv.get('tmuxMap', {}) as Record<string, string>)[BOX_NAME]).toBeUndefined();
    // No tmux server running there at all: the same.
    const x = setup();
    x.box.killError = new RemoteCommandError('lamp2', 1, 'no server running on /tmp/tmux-1000/codeworks\n');
    await x.s.kill(BOX_NAME);
    expect(x.s.get(B)!.status).toBe('done');
  });

  it('any other failure closing a box session leaves it as it is and is thrown on; this server\'s failures too', async () => {
    const { s, box, local } = setup();
    box.killError = new RemoteCommandError('lamp2', 1, 'tmux: permission denied\n');
    await expect(s.kill(BOX_NAME)).rejects.toBeInstanceOf(RemoteCommandError);
    expect(s.get(B)!).toMatchObject({ status: 'working', tmux: BOX_NAME });
    expect(s.hostOf(BOX_NAME)).toBe('lamp2');
    local.killError = new RemoteCommandError('local', 1, `can't find session: ${LOCAL_NAME}\n`);
    await expect(s.kill(LOCAL_NAME)).rejects.toBeInstanceOf(RemoteCommandError);
    expect(s.get(L)!).toMatchObject({ status: 'working', tmux: LOCAL_NAME });
  });

  it("an unreachable box is named by its label from Settings in the 503", async () => {
    const { s, box } = setup({ settings: { boxes: [{ id: 'lamp2', label: 'Lamp 2', address: '192.168.200.102', user: 'cwbox', sshPort: 22, projectRoots: ['/srv/www'], hasSnap: false }] } });
    box.state = 'down';
    await expect(s.kill(BOX_NAME)).rejects.toMatchObject({ statusCode: 503, message: expect.stringMatching(/^Lamp 2 \(lamp2\) can't be reached right now \(timed out; nothing was closed there\)/) });
    expect(s.get(B)!.status).toBe('working');
  });
});

describe('kill and restart of a box session', () => {
  it('kill closes the pane on the box and forgets its box', async () => {
    const { s, local, box, kv } = setup();
    await s.kill(BOX_NAME);
    expect(box.killed).toEqual([BOX_NAME]);
    expect(local.killed).toEqual([]);
    expect(s.get(B)!.status).toBe('done');
    expect(s.hostOf(BOX_NAME)).toBeUndefined();
    expect(kv.get('tmuxHost', null)).toEqual({});
  });

  it('kill on a box that can\'t be reached closes nothing and says so', async () => {
    const { s, box } = setup();
    box.state = 'down';
    // In the words every unreachable box uses, as a 503 (not a bare HostUnreachable, which the route would send as a 500).
    await expect(s.kill(BOX_NAME)).rejects.toMatchObject({
      statusCode: 503,
      message: "lamp2 (lamp2) can't be reached right now (timed out; nothing was closed there). CodeWorks tries again every 30 seconds; Settings › Other boxes shows its state.",
    });
    expect(box.killed).toEqual([]);
    expect(s.get(B)!.status).toBe('working');
    expect(s.hostOf(BOX_NAME)).toBe('lamp2');
  });

  it('Restart with Bypass refuses a box session for now, before touching anything', async () => {
    const { s, box } = setup();
    await expect(s.restartWithBypass(BOX_NAME)).rejects.toThrow(/isn't available yet for sessions on another box \(this one runs on lamp2\); nothing was restarted/);
    expect(box.killed).toEqual([]);
    expect(s.get(B)!.tmux).toBe(BOX_NAME);
  });

  it('the name-to-box map is kept across a restart of CodeWorks', () => {
    const { s, kv } = setup({ seed: false });
    s.noteHost('cw-lamp2-wiki-1', 'lamp2');
    expect(kv.get('tmuxHost', null)).toEqual({ 'cw-lamp2-wiki-1': 'lamp2' });
    const again = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, new FakeTmux('local') as never, { get: () => ({}) } as never);
    expect(again.hostOf('cw-lamp2-wiki-1')).toBe('lamp2');
  });
});

describe('session names never collide across boxes', () => {
  it('a local project named like <box>-<x> skips a name a box session has', async () => {
    const { s, local } = setup();
    expect(await s.nextName('lamp2-blog')).toBe('cw-lamp2-blog-2');
    expect(local.sessions.map((x) => x.name)).not.toContain(BOX_NAME);
  });

  it('a box session skips a name in use on this box', async () => {
    const { s, local } = setup({ seed: false });
    local.sessions = [{ name: 'cw-lamp2-blog-1' }]; // a this server project called lamp2-blog
    expect(await s.nextName('lamp2:blog', 'lamp2')).toBe('cw-lamp2-blog-2');
    expect(await s.nextName('blog', 'lamp2')).toBe('cw-lamp2-blog-2');
  });

  it('a box that can\'t be reached still has its remembered names kept free; it can\'t be given a new one itself', async () => {
    const { s, box } = setup();
    box.state = 'down';
    expect(await s.nextName('lamp2-blog')).toBe('cw-lamp2-blog-2');
    await expect(s.nextName('blog', 'lamp2')).rejects.toBeInstanceOf(HostUnreachable);
  });

  it('boxes are asked at once, each with a short limit: one that doesn\'t answer counts with its remembered names', async () => {
    const { s, box } = setup();
    s.nextNameBoxMs = 50;
    const asked: unknown[] = [];
    box.list = (opts?: unknown) => { asked.push(opts); return new Promise<TmuxSession[]>(() => { /* never answers */ }); };
    const t0 = Date.now();
    expect(await s.nextName('lamp2-blog')).toBe('cw-lamp2-blog-2');
    // The box never answers and the limit is 50 ms: waiting for it would never come back, so 8 s only tells "gave up" from
    // "stalled by a busy box at load 20 to 50".
    expect(Date.now() - t0).toBeLessThan(8000);
    expect(asked).toEqual([{ timeoutMs: 50 }]);
    // A start on that box itself is not held to the naming limit: its list runs with SshBox.run's own time limit (no
    // timeoutMs), so a box that answers slower than the limit can still be started on.
    asked.length = 0;
    box.list = (opts?: unknown) => { asked.push(opts); return new Promise<TmuxSession[]>((r) => setTimeout(() => r([]), 150)); };
    expect(await s.nextName('blog', 'lamp2')).toBe('cw-lamp2-blog-2');
    expect(asked).toEqual([undefined]);
  });

  it('with no boxes and no box sessions it is exactly Tmux.nextName', async () => {
    const { s, local } = setup({ seed: false, boxes: false });
    const spy = vi.spyOn(local, 'nextName');
    expect(await s.nextName('lamp2-blog')).toBe('cw-lamp2-blog-1');
    expect(spy).toHaveBeenCalledWith('lamp2-blog');
  });

  describe('start() on this box', () => {
    let tmp: string;
    beforeAll(() => {
      tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwboxnames-')));
      fs.mkdirSync(path.join(tmp, 'projects', 'lamp2-blog'), { recursive: true });
      resetFolderSafetyCache();
    });
    afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

    it('a session started while reconcile\'s list of this box was on the way is kept', async () => {
      const { s, local } = setup({ seed: false, stateBase: path.join(tmp, 'state'), settings: { projectRoots: [path.join(tmp, 'projects')] } });
      let release!: () => void;
      let calls = 0;
      const realList = local.list.bind(local);
      local.list = async () => { if (++calls === 1) await new Promise<void>((r) => { release = r; }); return await realList(); };
      const before = await realList(); // what the pending list will answer: nothing yet
      const pass = s.reconcile();
      await vi.waitFor(() => expect(calls).toBe(1));
      const r = await s.start({ project: path.join(tmp, 'projects', 'lamp2-blog') });
      local.list = async () => before;
      release();
      await pass;
      expect(s.claudeIdFor(r.tmux)).toBe(r.sessionId);
      expect(s.get(r.sessionId)!.status).not.toBe('done');
    });

    it('names a local session around a box session\'s name', async () => {
      const { s } = setup({ stateBase: path.join(tmp, 'state'), settings: { projectRoots: [path.join(tmp, 'projects')] } });
      const r = await s.start({ project: path.join(tmp, 'projects', 'lamp2-blog') });
      expect(r.tmux).toBe('cw-lamp2-blog-2');
      expect(s.hostOf(r.tmux)).toBeUndefined();
      expect(s.get(r.sessionId)!.host).toBeUndefined();
    });
  });
});
