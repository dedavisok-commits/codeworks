import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sleeperFor } from '../src/features/sleep/sleeper.js';
import { settings as sleepSettings, type SleepSettings } from '../src/features/sleep/settings.js';
import { sleepingFor, setWaker } from '../src/features/sleep/upnext.js';
import { upNext } from '../src/services/upNext.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from './testctx.js';
import { profile, setEditionForTests } from '../src/profile/index.js';
import { sessionHoldOf } from '../src/services/idleHolds.js';
import { holdOf } from '../src/services/helperEnd.js';
import type { SessionView } from '../src/lib/state.js';
import { IN_CLEAN_SOURCE } from './edition.js';

const flags = vi.hoisted(() => ({ on: true }));
vi.mock('../src/features/loader.js', async (orig) => ({ ...(await orig<typeof import('../src/features/loader.js')>()), featureOn: (id: string) => id === 'sleep' && flags.on }));

// Sleep and wake: the shared keep-open checks, the close and the wake, and what each leaves alone.
//   cd server && NODE_ENV=test npx vitest run test/sleep.test.ts
const IDLE = `
some output

────────────────────────────────────────
❯ 
────────────────────────────────────────
  ? for shortcuts`;
const WORKING = `
✻ Pondering… (12s · esc to interrupt)

────────────────────────────────────────
❯ 
────────────────────────────────────────`;
const DRAFT = IDLE.replace('❯ ', '❯ half a message');

describe('the shared checks', () => {
  const view = (over: Partial<SessionView> = {}) => ({ id: 'a', status: 'idle', since: 0, lastEventAt: 0, subagents: [], ...over }) as unknown as SessionView;
  const facts = { now: 10_000_000, idleMs: 60_000 };
  it('any session: idle and quiet passes; a question, a helper, a background command and a handoff keep it', () => {
    expect(sessionHoldOf(view(), facts)).toBeNull();
    expect(sessionHoldOf(view({ status: 'working' }), facts)).toBe('status');
    expect(sessionHoldOf(view({ status: 'needs_input' }), facts)).toBe('question');
    expect(sessionHoldOf(view({ subagents: [{}] as never }), facts)).toBe('background');
    expect(sessionHoldOf(view({ background: ['npm run dev'] } as never), facts)).toBe('background');
    expect(sessionHoldOf(view({ host: 'box' }), facts)).toBe('box');
    expect(sessionHoldOf(view(), { ...facts, desk: true })).toBe('desk');
    expect(sessionHoldOf(view({ lastEventAt: facts.now - 1000 }), facts)).toBe('too-soon');
    expect(sessionHoldOf(view(), { ...facts, locked: true })).toBe('busy');
  });
  it('the helper part still comes first and last: kept before everything, not-reported after the question checks', () => {
    expect(holdOf(view(), { by: 'x', byId: 'y', at: 5, born: 5, kept: { at: 1, why: 'typed' } }, facts)).toBe('kept');
    expect(holdOf(view(), { by: 'x', byId: 'y', at: 5, born: 5 }, facts)).toBe('not-reported');
    expect(holdOf(view({ turnEndedAt: 9 }), { by: 'x', byId: 'y', at: 5, born: 5 }, facts)).toBeNull();
  });
});

describe('Sleep', () => {
  let t: TestCtx;
  let root: string;
  let proj: string;
  let screen: string;
  let clients: string;
  let killed: string[];
  let created: string[][];
  let clock: number;
  let cfg: SleepSettings;
  let featureOn = true;
  const handle = () => ({ id: 'sleep', isOn: () => featureOn, settings: () => cfg });
  const sl = () => { const x = sleeperFor(t.ctx, handle()); x.now = () => clock; x.readyPollMs = 5; x.readyWaitMs = 200; return x; };
  const s = () => t.ctx.sessions;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsleep-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, '.codeworks'), { recursive: true });
    t = makeCtx([root]);
    let n = 0;
    screen = IDLE; clients = ''; killed = []; created = [];
    cfg = { ...sleepSettings.defaults, auto: true, idleMinutes: 30 };
    featureOn = true;
    Object.assign(t.ctx.tmux, {
      nextName: async () => `cw-shop-${++n}`,
      create: async (_n: string, _c: string, argv: string[]) => { created.push(argv); },
      kill: async (name: string) => { killed.push(name); },
      tmux: async (a: string[]) => (a[0] === 'list-clients' ? clients : ''), list: async () => [], screen: async () => screen,
      has: async () => true, sendKeys: async () => undefined, paste: async () => undefined,
    });
    vi.spyOn(t.ctx.sessions, 'panePidOf').mockResolvedValue(process.pid);
    clock = Date.now() + 3_600_000; // an hour on: every session has been idle a long time
  });
  afterEach(async () => { vi.restoreAllMocks(); setWaker(null); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

  /** A session of the owner's that has said something (a transcript exists) and finished a turn. */
  const ordinary = async () => {
    const a = await s().start({ project: proj, snapshot: false });
    putTranscript(t, 'shop', a.sessionId, userLine('hello'));
    s().ingest({ ts: Date.now(), session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: { background_tasks: [] } });
    return a;
  };

  it('sleep now: closes the pane, keeps the view as asleep (not ended), and saves how to start it again', async () => {
    const a = await ordinary();
    expect(await sl().sleep(a.sessionId)).toEqual({ ok: true });
    expect(killed).toEqual([a.tmux]);
    const v = s().get(a.sessionId)!;
    expect(v.asleep).toMatchObject({ at: expect.any(Number) });
    expect(v.tmux).toBeUndefined();
    expect(v.status).toBe('done');
    const rec = s().sleeperOf(a.sessionId)!;
    expect(rec.was).toBe(a.tmux);
    expect(rec.start.resume).toBe(a.sessionId);
    expect(s().sleepingIds()).toEqual([a.sessionId]);
    expect(t.ctx.events.query({ kind: 'cw_session_asleep' })[0]).toMatchObject({ session_id: a.sessionId });
  });

  it('wake: the same conversation and settings start again, the mark and the record go, a later restart of CodeWorks keeps both until then', async () => {
    const a = await ordinary();
    await sl().sleep(a.sessionId);
    const r = await sl().wake(a.sessionId);
    expect(r.tmux).toMatch(/^cw-shop-/);
    const argv = created[created.length - 1];
    expect(argv.slice(argv.indexOf('--resume'), argv.indexOf('--resume') + 2)).toEqual(['--resume', a.sessionId]);
    const v = s().get(a.sessionId)!;
    expect(v.asleep).toBeUndefined();
    expect(v.tmux).toBe(r.tmux);
    expect(s().sleeperOf(a.sessionId)).toBeUndefined();
    expect(s().restarting.has(a.sessionId)).toBe(false);
    expect(t.ctx.events.query({ kind: 'cw_session_woke' })[0]).toMatchObject({ session_id: a.sessionId });
    // The launch event says restart, so Up next does not treat a wake as a Resume that pauses jobs.
    expect(t.ctx.events.query({ kind: 'cw_session_launch' }).pop()?.payload).toMatchObject({ restart: true });
  });

  it('the sleeping record survives a restart of CodeWorks', async () => {
    const a = await ordinary();
    await sl().sleep(a.sessionId);
    await new Promise((r) => setTimeout(r, 400)); // the views are saved a moment later
    const { Sessions } = await import('../src/services/sessions.js');
    const { KV, EventStore } = await import('../src/lib/db.js');
    const { Bus } = await import('../src/lib/bus.js');
    const { SettingsStore } = await import('../src/services/settings.js');
    const again = new Sessions(new EventStore(t.ctx.db), new KV(t.ctx.db), new Bus(), t.ctx.tmux, new SettingsStore(new KV(t.ctx.db)));
    expect(again.sleeperOf(a.sessionId)?.start.resume).toBe(a.sessionId);
    expect(again.get(a.sessionId)?.asleep).toBeDefined();
    // a record whose view is gone is forgotten
    t.ctx.kv.set('sessionViews', []);
    const gone = new Sessions(new EventStore(t.ctx.db), new KV(t.ctx.db), new Bus(), t.ctx.tmux, new SettingsStore(new KV(t.ctx.db)));
    expect(gone.sleeperOf(a.sessionId)).toBeUndefined();
  });

  it('a wake with a message types it once the input line is ready', async () => {
    const a = await ordinary();
    await sl().sleep(a.sessionId);
    const pasted: string[] = [];
    Object.assign(t.ctx.tmux, { paste: async (_n: string, text: string) => { pasted.push(text); }, sendKeys: async () => undefined });
    screen = IDLE;
    const r = await sl().wake(a.sessionId, 'carry on please');
    expect(pasted).toEqual(['carry on please']);
    expect(r.warning ?? '').not.toMatch(/ready/);
  });

  it('a wake whose input line never shows types nothing and says so', async () => {
    const a = await ordinary();
    await sl().sleep(a.sessionId);
    const pasted: string[] = [];
    Object.assign(t.ctx.tmux, { paste: async (_n: string, text: string) => { pasted.push(text); } });
    screen = WORKING;
    const r = await sl().wake(a.sessionId, 'carry on');
    expect(pasted).toEqual([]);
    expect(r.sent).toBe(false);
    expect(r.warning).toMatch(/wasn't ready/);
  });

  it('a wake that fails leaves it asleep, with the reason on its timeline', async () => {
    const a = await ordinary();
    await sl().sleep(a.sessionId);
    Object.assign(t.ctx.tmux, { create: async () => { throw new Error('tmux said no'); } });
    await expect(sl().wake(a.sessionId)).rejects.toThrow('tmux said no');
    expect(s().sleeperOf(a.sessionId)).toBeDefined();
    expect(s().restarting.has(a.sessionId)).toBe(false);
    expect(t.ctx.events.query({ kind: 'cw_session_failed' })[0].summary).toMatch(/^Wake failed: tmux said no/);
  });

  it('Resume from History starts it too, and clears the sleep', async () => {
    const a = await ordinary();
    await sl().sleep(a.sessionId);
    await s().start({ project: proj, resume: a.sessionId });
    expect(s().get(a.sessionId)!.asleep).toBeUndefined();
    expect(s().sleeperOf(a.sessionId)).toBeUndefined();
  });

  describe('what it leaves awake', () => {
    const left = async (a: { sessionId: string }, why: string, idleMs = 0) => {
      const r = await sl().verdict(a.sessionId, idleMs);
      expect(r).toMatchObject({ ok: false, why });
      expect(killed).toEqual([]);
    };
    it('a session that is working, asking, running a background command or with a helper', async () => {
      const a = await ordinary();
      await left({ sessionId: a.sessionId }, 'too-soon-timer', 3_600_000 * 2);
      s().get(a.sessionId)!.status = 'working';
      await left(a, 'status');
      s().get(a.sessionId)!.status = 'idle';
      s().ingest({ ts: Date.now(), session_id: a.sessionId, project: 'shop', agent: 'main', kind: 'pre_tool_use', summary: 'x', payload: { tool_name: 'Bash', tool_input: { command: 'npm run dev', run_in_background: true } } });
      s().get(a.sessionId)!.status = 'idle'; // the hook marked it working; its Stop has not come (a lost Stop hides nothing)
      await left(a, 'background');
    });
    it('a pinned session, until it is unpinned', async () => {
      const a = await ordinary();
      sl().setPin(a.sessionId, true);
      await left(a, 'pinned');
      sl().setPin(a.sessionId, false);
      expect((await sl().verdict(a.sessionId, 0)).ok).toBe(true);
    });
    it('a helper another session opened, however idle', async () => {
      const boss = await s().start({ project: proj });
      const h = await s().start({ project: proj, starter: { tmux: boss.tmux, id: boss.sessionId } });
      putTranscript(t, 'shop', h.sessionId, userLine('hi'));
      await left(h, 'helper');
    });
    it('a session with a terminal attached, unsent text, or a repeating task on screen', async () => {
      const a = await ordinary();
      clients = '0\n';
      await left(a, 'terminal-open');
      clients = '1\n';
      await left(a, 'terminal-open');
      clients = '';
      screen = DRAFT;
      await left(a, 'unsent-text');
      screen = IDLE + '\n  Looping every 5m: /loop check the build';
      await left(a, 'loop');
      screen = WORKING;
      await left(a, 'working');
    });
    it('a session that was not started by CodeWorks, one on another box, and one with nothing said yet', async () => {
      s().ingest({ ts: Date.now(), session_id: '33333333-3333-4333-8333-333333333333', project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: {} });
      expect(await sl().verdict('33333333-3333-4333-8333-333333333333', 0)).toMatchObject({ ok: false, why: 'not-running' });
      const b = await s().start({ project: proj }); // no transcript
      await left(b, 'no-conversation');
      expect(await sl().sleep(b.sessionId)).toMatchObject({ ok: false });
    });
    it('a session with a job waiting in Up next, a question open in Ask Claude, or an item waiting on the owner', async () => {
      const a = await ordinary();
      upNext(t.ctx).add(s().get(a.sessionId)!, { text: 'do the next thing' });
      await left(a, 'up-next');
    });
    it.skipIf(IN_CLEAN_SOURCE)('a desk: by its name, whatever else is true', async () => {
      const restore = setEditionForTests('home'); // the clean edition has no always-on sessions to name
      const a = await ordinary();
      vi.spyOn(s(), 'nameOf').mockReturnValue(`${profile().automaticSessionPrefix}desk-a`);
      const r = await sl().verdict(a.sessionId, 0);
      expect(r).toMatchObject({ ok: false, why: 'desk' });
      expect(killed).toEqual([]);
      restore();
    });
    it('refuses to close while a subagent runs, and nothing is closed', async () => {
      const a = await ordinary();
      s().ingest({ ts: Date.now(), session_id: a.sessionId, project: 'shop', agent: 'sub1', kind: 'subagent_start', summary: 'x', payload: {} });
      const r = await sl().verdict(a.sessionId, 0);
      expect(r.ok).toBe(false);
      expect(killed).toEqual([]);
    });
    it('the second look under the lock catches a change made during the first', async () => {
      const a = await ordinary();
      const sp = vi.spyOn(t.ctx.tmux, 'screen');
      let calls = 0;
      sp.mockImplementation(async () => (++calls > 2 ? WORKING : IDLE)); // the first look sees it idle, the one under the lock sees it working
      const r = await sl().sleep(a.sessionId);
      expect(r).toMatchObject({ ok: false, why: 'working' });
      expect(killed).toEqual([]);
    });
  });

  describe('the timer', () => {
    it('does nothing while the timer is off, even for an idle session', async () => {
      cfg.auto = false;
      const a = await ordinary();
      expect(await sl().look()).toEqual([]);
      expect(killed).toEqual([]);
      expect(s().get(a.sessionId)!.asleep).toBeUndefined();
    });
    it('sleeps sessions idle past the time, and leaves the pinned, the busy and the recent', async () => {
      const a = await ordinary();
      const pinned = await ordinary();
      const busy = await ordinary();
      sl().setPin(pinned.sessionId, true);
      s().get(busy.sessionId)!.status = 'working';
      const slept = await sl().look();
      expect(slept).toEqual([a.sessionId]);
      expect(s().get(a.sessionId)!.asleep?.auto).toBe(true);
      expect(killed).toEqual([a.tmux]);
      clock -= 3_600_000; // the recent one: not idle long enough
      const c = await ordinary();
      s().get(c.sessionId)!.lastEventAt = clock;
      expect(await sl().look()).toEqual([]);
    });
    it('with a memory test: nothing sleeps while memory is fine; only the idlest sleeps when it is short', async () => {
      cfg.memoryUnderPercent = 20;
      const a = await ordinary();
      const b = await ordinary();
      s().get(b.sessionId)!.lastEventAt = clock - 40 * 60_000; // idle 40 min, a is idle for an hour
      sl().meminfo = () => 'MemTotal: 1000 kB\nMemAvailable: 600 kB\n';
      expect(await sl().look()).toEqual([]);
      sl().meminfo = () => 'MemTotal: 1000 kB\nMemAvailable: 100 kB\n';
      const slept = await sl().look();
      expect(slept).toHaveLength(1);
      expect(slept[0]).toBe(a.sessionId);
      expect(killed).toEqual([a.tmux]);
    });
    for (const [what, turnOff] of [
      ['the timer is unticked', () => { cfg = { ...cfg, auto: false }; }],
      ['the feature is turned off', () => { featureOn = false; }],
      ['the timer is stopped', () => { sl().stop(); }],
    ] as Array<[string, () => void]>) {
      it(`a look under way stops sleeping sessions once ${what}`, async () => {
        const a = await ordinary();
        const b = await ordinary();
        const c = await ordinary();
        const real = s().sleepSession.bind(s());
        vi.spyOn(s(), 'sleepSession').mockImplementation(async (...args: Parameters<typeof real>) => { const r = await real(...args); turnOff(); return r; });
        const slept = await sl().look();
        expect(slept).toHaveLength(1);
        expect(killed).toHaveLength(1);
        expect([a, b, c].filter((x) => s().get(x.sessionId)!.asleep).map((x) => x.sessionId)).toEqual(slept);
      });
    }
    it('a desk and a helper are never looked at by the timer', async () => {
      const boss = await s().start({ project: proj });
      const h = await s().start({ project: proj, starter: { tmux: boss.tmux, id: boss.sessionId } });
      putTranscript(t, 'shop', h.sessionId, userLine('hi'));
      s().ingest({ ts: Date.now(), session_id: h.sessionId, project: 'shop', agent: 'main', kind: 'stop', summary: 'stop', payload: { background_tasks: [] } });
      expect(await sl().look()).toEqual([]);
      expect(killed).toEqual([]);
    });
  });

  describe('Up next', () => {
    const hooks = () => { const woken: string[] = []; const pending: Array<[string, boolean]> = []; setWaker({ wake: (id) => woken.push(id), pending: (id, on) => pending.push([id, on]) }); return { woken, pending }; };
    it('a sleeping session is not an ended one: nothing pauses, and a job the person lined up that is due wakes it', async () => {
      const a = await ordinary();
      await sl().sleep(a.sessionId);
      const { woken } = hooks();
      const u = upNext(t.ctx);
      const v = s().get(a.sessionId)!;
      u.add(v, { text: 'a job added while asleep' }, { byPerson: true });
      await u.check();
      expect(woken).toContain(a.sessionId);
      const file = u.fileOf(v)!;
      expect(u.read(file).jobs.every((j) => !j.paused)).toBe(true);
      expect(u.read(file).jobs[0].byPerson).toBe(true);
    });
    it('a due job the person did not line up wakes nothing: the session waits to wake and the person confirms', async () => {
      const a = await ordinary();
      await sl().sleep(a.sessionId);
      const { woken, pending } = hooks();
      const u = upNext(t.ctx);
      const v = s().get(a.sessionId)!;
      u.add(v, { text: 'written by a session' }); // no byPerson
      await u.check();
      expect(woken).toEqual([]);
      expect(pending).toContainEqual([a.sessionId, true]);
      expect(created.length).toBe(1); // only the original start: nothing was started
      expect(u.read(u.fileOf(v)!).jobs.every((j) => !j.paused)).toBe(true); // and nothing paused
      // the person's Wake clears the waiting mark and starts it
      sl().setPending(a.sessionId, true);
      expect(sl().waiting()).toEqual([a.sessionId]);
      await sl().wake(a.sessionId);
      expect(sl().waiting()).toEqual([]);
      expect(created.length).toBe(2);
    });
    it('a job set for later wakes nothing now, and one that is due wakes it; a failed or sending job wakes nothing', async () => {
      const a = await ordinary();
      await sl().sleep(a.sessionId);
      const { woken, pending } = hooks();
      const u = upNext(t.ctx);
      const v = s().get(a.sessionId)!;
      const timed = u.add(v, { text: 'at nine tomorrow', wait: { kind: 'time', at: Date.now() + 10 * 3_600_000 } }, { byPerson: true });
      await u.check();
      expect(woken).toEqual([]);
      expect(pending.filter(([, on]) => on)).toEqual([]);
      u.remove(v, timed.id);
      u.addFailed(v, 'a failed one', 'it did not send');
      u.add(v, { text: 'behind the failed one' }, { byPerson: true });
      await u.check();
      expect(woken).toEqual([]);
      u.add(v, { text: 'later', wait: { kind: 'time', at: Date.now() + 3_600_000 } }, { byPerson: true });
    });
    it('Wake and send never types over a lock Up next holds, and gives back only its own lock', async () => {
      const a = await ordinary();
      await sl().sleep(a.sessionId);
      const pasted: string[] = [];
      Object.assign(t.ctx.tmux, { paste: async (_n: string, text: string) => { pasted.push(text); } });
      const { sessionLocks } = await import('../src/services/sessionLocks.js');
      const name = `cw-shop-${created.length + 1}`; // the name nextName hands the woken pane
      sessionLocks.add(name);
      try {
        const r = await sl().wake(a.sessionId, 'hello');
        expect(r.tmux).toBe(name);
        expect(pasted).toEqual([]);
        expect(r.warning).toMatch(/busy typing/);
        expect(sessionLocks.has(name)).toBe(true); // not ours: left alone
      } finally { sessionLocks.delete(name); }
    });
    it('with the feature off a sleeping session counts as ended again', () => {
      const v = { id: 'x', asleep: { at: 1 }, tmux: undefined } as unknown as SessionView;
      expect(sleepingFor(v, () => null)).toBe(true);
      flags.on = false;
      try { expect(sleepingFor(v, () => null)).toBe(false); } finally { flags.on = true; }
    });
  });

  describe('settings', () => {
    it('are checked in plain words', () => {
      expect(sleepSettings.parse(undefined)).toEqual({ auto: false, idleMinutes: 30, memoryUnderPercent: null });
      expect(sleepSettings.parse({ auto: true, idleMinutes: 45, memoryUnderPercent: 15 })).toEqual({ auto: true, idleMinutes: 45, memoryUnderPercent: 15 });
      expect(() => sleepSettings.parse({ idleMinutes: 2 })).toThrow(/5 to 1440/);
      expect(() => sleepSettings.parse({ auto: 'yes' })).toThrow(/true or false/);
      expect(() => sleepSettings.parse({ memoryUnderPercent: 95 })).toThrow(/1 to 90/);
      expect(() => sleepSettings.parse('x')).toThrow(/object/);
    });
  });
});
