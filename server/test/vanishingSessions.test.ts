import { afterEach, describe, expect, it } from 'vitest';
import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import type { Health } from '../src/ctx.js';
import type { SessionView } from '../src/lib/state.js';
import { HostUnreachable } from '../src/services/remote/ssh.js';
import type { BoxTmuxes } from '../src/services/remote/tmux.js';
import { Sessions } from '../src/services/sessions.js';
import { freeName, type Tmux, type TmuxSession } from '../src/services/tmux.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Sessions can't vanish after one failed tmux check: a failed check tells nothing, a session
// tmux stops listing ends only at the second check in a row that misses it, the same tmux session showing up again is
// linked back, and every session one check ends this way carries that check's time for the title bar's alert. Every
// tmux here is a stand-in: no real tmux is started or asked.

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'aaaaaaaa-0000-4000-8000-000000000002';
const C = 'aaaaaaaa-0000-4000-8000-000000000003';
const BOXED = 'bbbbbbbb-0000-4000-8000-000000000001';

interface Pane { name: string; dead?: boolean; created?: number; tmuxId?: string }

class FakeTmux {
  sessions: Pane[] = [];
  /** Thrown by list instead of answering (a check that failed). */
  listError: Error | null = null;
  lists = 0;
  constructor(readonly id: string) {}
  async list(): Promise<TmuxSession[]> {
    this.lists++;
    if (this.listError) throw this.listError;
    return this.sessions.map((s) => ({ name: s.name, created: s.created ?? 1_000, attached: 0, cwd: '/x', command: 'claude', dead: !!s.dead, ...(s.tmuxId ? { id: s.tmuxId } : {}) }));
  }
  async kill(name: string) { this.sessions = this.sessions.filter((s) => s.name !== name); }
  async killId(id: string) { this.sessions = this.sessions.filter((s) => s.tmuxId !== id); }
  async screen() { return 'last words\nPane is dead (status 1)'; }
  async nextName(project: string) { return freeName('cw-', project, new Set(this.sessions.map((s) => s.name))); }
}

function view(id: string, o: Partial<SessionView> = {}): SessionView {
  const now = Date.now();
  return { id, project: 'shop', cwd: '/srv/www/shop', status: 'working', since: now, activity: 'Working', subagents: [], tasks: [], startedAt: now, lastEventAt: now, source: 'codeworks', ...o };
}

type Kv = { get: (k: string, d: unknown) => unknown; set: (k: string, v: unknown) => void; store: Map<string, unknown> };

function makeKv(store = new Map<string, unknown>()): Kv {
  return { store, get: (k, d) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k, v) => { store.set(k, structuredClone(v)); } };
}

/**
 * Three sessions here (cw-shop-1..3 → A, B, C), all running, with tmux ids $1..$3; with `box`, also one on box lamp2.
 * `kv`: start from this store (as after a restart).
 */
function setup(o: { box?: boolean; kv?: Kv; seed?: boolean } = {}) {
  const local = new FakeTmux('local');
  const box = new FakeTmux('lamp2');
  const kv = o.kv ?? makeKv();
  if (!o.kv && o.seed !== false) {
    kv.set('tmuxMap', { 'cw-shop-1': A, 'cw-shop-2': B, 'cw-shop-3': C, ...(o.box ? { 'cw-lamp2-blog-1': BOXED } : {}) });
    if (o.box) kv.set('tmuxHost', { 'cw-lamp2-blog-1': 'lamp2' });
    kv.set('sessionViews', [view(A, { tmux: 'cw-shop-1' }), view(B, { tmux: 'cw-shop-2', status: 'needs_input' }), view(C, { tmux: 'cw-shop-3', status: 'idle' }),
      ...(o.box ? [view(BOXED, { tmux: 'cw-lamp2-blog-1', host: 'lamp2', project: 'lamp2:blog' })] : [])]);
  }
  if (o.seed !== false) {
    local.sessions = [{ name: 'cw-shop-1', tmuxId: '$1', created: 1_000 }, { name: 'cw-shop-2', tmuxId: '$2', created: 2_000 }, { name: 'cw-shop-3', tmuxId: '$3', created: 3_000 }];
    box.sessions = [{ name: 'cw-lamp2-blog-1', tmuxId: '$9', created: 9_000 }];
  }
  const health: Health = { startedAt: 0, hookEvents: 0, lastHookAt: 0, wsClients: 0, termClients: 0, lastError: null };
  const boxes: BoxTmuxes = { ids: () => ['lamp2'], tmux: (id) => (id === 'lamp2' ? (box as unknown as Tmux) : undefined) };
  const events = { add: (e: unknown) => ({ ...(e as object), id: 1 }) };
  const bus = { emitEvent() {}, emit() {}, broadcast() {} };
  const settings = { allowBypass: false, projectRoots: [] };
  const s = new Sessions(events as never, kv as never, bus as never, local as never, { get: () => settings } as never, os.tmpdir(), o.box ? { boxes, health } : { health });
  return { s, local, box, kv, health };
}

const gone = (t: FakeTmux, ...names: string[]) => { t.sessions = t.sessions.filter((x) => !names.includes(x.name)); };

describe('a failed tmux check on this server', () => {
  it('ends nothing, says so in health, and the next good check carries on as before', async () => {
    const { s, local, health } = setup();
    local.listError = Object.assign(new Error('Command failed: tmux list-sessions\nserver exited unexpectedly'), { code: 1, stderr: 'server exited unexpectedly\n' });
    await s.reconcile();
    await s.reconcile();
    await s.reconcile();
    for (const id of [A, B, C]) expect(s.get(id)!.tmux, id).toBeDefined();
    expect(s.get(A)!.status).toBe('working');
    expect(s.get(B)!.status).toBe('needs_input');
    expect(health.lastError?.message).toMatch(/^Couldn't list this server's tmux sessions, so none was marked ended: Command failed: tmux list-sessions$/);
    local.listError = null;
    await s.reconcile();
    expect(s.get('cw-shop-1')?.id).toBe(A);
    expect(s.get(A)!.vanishedAt).toBeUndefined();
  });

  it('never throws out of reconcile (the first one runs as CodeWorks starts), and the boxes are still checked', async () => {
    const { s, local, box } = setup({ box: true });
    local.listError = new Error('spawn tmux EAGAIN');
    gone(box, 'cw-lamp2-blog-1');
    await expect(s.reconcile()).resolves.toBeUndefined();
    await expect(s.reconcile()).resolves.toBeUndefined();
    expect(box.lists).toBe(2);
    expect(s.get(BOXED)!.status).toBe('done');
    expect(s.get(A)!.status).toBe('working');
  });

  it('checks in between that fail don\'t count as misses', async () => {
    const { s, local } = setup();
    gone(local, 'cw-shop-1');
    await s.reconcile(); // missed once
    local.listError = new Error('timed out');
    await s.reconcile();
    local.listError = null;
    local.sessions.push({ name: 'cw-shop-1', tmuxId: '$1', created: 1_000 });
    await s.reconcile(); // there again: the miss is forgotten
    gone(local, 'cw-shop-1');
    await s.reconcile();
    expect(s.get(A)!.tmux).toBe('cw-shop-1');
    expect(s.get(A)!.status).toBe('working');
  });

  it('a failed check between two misses starts the count again: missed, failed, missed is still one miss', async () => {
    const { s, local } = setup();
    gone(local, 'cw-shop-1');
    await s.reconcile(); // missed once
    local.listError = new Error('timed out');
    await s.reconcile(); // tells nothing, and the miss before it no longer counts
    local.listError = null;
    await s.reconcile(); // missed once again, not twice
    expect(s.get(A)!.tmux).toBe('cw-shop-1');
    expect(s.get(A)!.status).toBe('working');
    await s.reconcile(); // two good checks in a row have missed it now
    expect(s.get(A)!.tmux).toBeUndefined();
    expect(s.get(A)!.status).toBe('done');
  });
});

describe('a session tmux stops listing', () => {
  it('ends only at the second check in a row that misses it', async () => {
    const { s, local, kv } = setup();
    gone(local, 'cw-shop-1');
    await s.reconcile();
    expect(s.get(A)!.tmux).toBe('cw-shop-1');
    expect(s.get(A)!.status).toBe('working');
    expect((kv.get('tmuxMap', {}) as Record<string, string>)['cw-shop-1']).toBe(A);
    await s.reconcile();
    expect(s.get(A)!.tmux).toBeUndefined();
    expect(s.get(A)!.status).toBe('done');
    expect((kv.get('tmuxMap', {}) as Record<string, string>)['cw-shop-1']).toBeUndefined();
    expect(s.get(B)!.tmux).toBe('cw-shop-2');
  });

  it('missing, then listed, then missing again is one miss, not two', async () => {
    const { s, local } = setup();
    const pane = local.sessions[0];
    gone(local, 'cw-shop-1');
    await s.reconcile();
    local.sessions.push(pane);
    await s.reconcile();
    gone(local, 'cw-shop-1');
    await s.reconcile();
    expect(s.get(A)!.status).toBe('working');
    await s.reconcile();
    expect(s.get(A)!.status).toBe('done');
  });

  it('a dead pane (Claude exited) still ends its session at the first check, with no vanished time', async () => {
    const { s, local } = setup();
    local.sessions[0].dead = true;
    await s.reconcile();
    expect(s.get(A)!.tmux).toBeUndefined();
    expect(s.get(A)!.status).toBe('failed'); // no SessionEnd: it crashed
    expect(s.get(A)!.vanishedAt).toBeUndefined();
  });

  it('a session closed from CodeWorks ends at once, as before, with no vanished time and nothing left to confirm', async () => {
    const { s, local } = setup();
    gone(local, 'cw-shop-1');
    await s.reconcile(); // missed once
    await s.kill('cw-shop-1');
    expect(s.get(A)!.status).toBe('done');
    await s.reconcile();
    await s.reconcile();
    expect(s.get(A)!.vanishedAt).toBeUndefined();
  });

  it('every session one check ends this way carries that check\'s time; another check, another time', async () => {
    const { s, local, kv } = setup();
    gone(local, 'cw-shop-1', 'cw-shop-2');
    await s.reconcile();
    await s.reconcile();
    const at = s.get(A)!.vanishedAt;
    expect(typeof at).toBe('number');
    expect(s.get(B)!.vanishedAt).toBe(at);
    expect(s.get(C)!.vanishedAt).toBeUndefined();
    await new Promise((r) => setTimeout(r, 5));
    gone(local, 'cw-shop-3');
    await s.reconcile();
    await s.reconcile();
    expect(s.get(C)!.vanishedAt).toBeGreaterThan(at!);
    // Kept with the sessions (sessionViews), so a restart keeps the alert.
    await new Promise((r) => setTimeout(r, 200));
    expect((kv.get('sessionViews', []) as SessionView[]).find((v) => v.id === A)?.vanishedAt).toBe(at);
  });

  it('box sessions follow the same rule, and those vanishing with this box\'s in one check share its time', async () => {
    const { s, local, box } = setup({ box: true });
    gone(local, 'cw-shop-1');
    gone(box, 'cw-lamp2-blog-1');
    await s.reconcile();
    expect(s.get(BOXED)!.status).toBe('working');
    await s.reconcile();
    expect(s.get(BOXED)!.status).toBe('done');
    expect(s.get(BOXED)!.vanishedAt).toBe(s.get(A)!.vanishedAt);
  });

  it('a box that can\'t be reached is still left as it was (hostDown), not counted as a miss', async () => {
    const { s, box } = setup({ box: true });
    box.listError = new HostUnreachable('lamp2', 'timed out');
    await s.reconcile();
    await s.reconcile();
    expect(s.get(BOXED)!.hostDown).toBe(true);
    expect(s.get(BOXED)!.tmux).toBe('cw-lamp2-blog-1');
  });

  it('on a box too, a check that fails between two misses starts the count again', async () => {
    const { s, box } = setup({ box: true });
    gone(box, 'cw-lamp2-blog-1');
    await s.reconcile(); // missed once
    box.listError = new HostUnreachable('lamp2', 'timed out');
    await s.reconcile();
    box.listError = null;
    await s.reconcile(); // missed once again, not twice
    expect(s.get(BOXED)!.tmux).toBe('cw-lamp2-blog-1');
    expect(s.get(BOXED)!.status).toBe('working');
    await s.reconcile();
    expect(s.get(BOXED)!.status).toBe('done');
  });

  it('a new session never takes a name that is waiting for its second check', async () => {
    const { s, local } = setup();
    gone(local, 'cw-shop-1');
    await s.reconcile();
    expect(await s.nextName('shop')).toBe('cw-shop-4');
    await s.reconcile(); // now it has ended, and the name is free again
    expect(await s.nextName('shop')).toBe('cw-shop-1');
  });
});

describe('linking a vanished session back', () => {
  /** A check that lists them (as CodeWorks makes every 10 s), then two that don't. */
  async function vanish(x: ReturnType<typeof setup>, ...names: string[]) {
    await x.s.reconcile();
    const panes = x.local.sessions.filter((p) => names.includes(p.name));
    gone(x.local, ...names);
    await x.s.reconcile();
    await x.s.reconcile();
    return panes;
  }

  it('the same tmux session listed again is linked back, as idle (never a stale needs-you), and leaves the alert', async () => {
    const x = setup();
    x.s.get(B)!.needs = { kind: 'permission_request', message: 'Allow: Bash command', at: 1 };
    const panes = await vanish(x, 'cw-shop-1', 'cw-shop-2');
    expect(x.s.get(B)!.status).toBe('done');
    x.local.sessions.push(...panes);
    await x.s.reconcile();
    expect(x.s.get('cw-shop-1')?.id).toBe(A);
    expect(x.s.get(A)!.tmux).toBe('cw-shop-1');
    // What each was doing when it vanished may be long over (B's question answered in its terminal meanwhile): its next
    // event or check says what it is doing now.
    expect(x.s.get(A)!.status).toBe('idle');
    expect(x.s.get(B)!.tmux).toBe('cw-shop-2');
    expect(x.s.get(B)!.status).toBe('idle');
    expect(x.s.get(B)!.needs).toBeUndefined();
    expect(x.s.get(A)!.vanishedAt).toBeUndefined();
    expect((x.kv.get('tmuxMap', {}) as Record<string, string>)['cw-shop-2']).toBe(B);
    expect(x.kv.get('vanishedPanes', null)).toEqual([]);
    // And it is followed as any other from then on.
    gone(x.local, 'cw-shop-1');
    await x.s.reconcile();
    expect(x.s.get(A)!.status).toBe('idle'); // one miss: still its session
    expect(x.s.get(A)!.tmux).toBe('cw-shop-1');
  });

  it('after a restart too (what it needs is kept)', async () => {
    const x = setup();
    const panes = await vanish(x, 'cw-shop-1');
    await new Promise((r) => setTimeout(r, 200)); // sessionViews is saved a moment after a change
    const y = setup({ kv: makeKv(x.kv.store) });
    y.local.sessions = [...x.local.sessions, ...panes];
    await y.s.reconcile();
    expect(y.s.get(A)!.tmux).toBe('cw-shop-1');
    expect(y.s.get(A)!.status).toBe('idle');
  });

  it('another tmux session under the same name (another id or created time) is never linked to it', async () => {
    for (const other of [{ tmuxId: '$40', created: 1_000 }, { tmuxId: '$1', created: 5_000 }]) {
      const x = setup();
      await vanish(x, 'cw-shop-1');
      x.local.sessions.push({ name: 'cw-shop-1', ...other });
      await x.s.reconcile();
      expect(x.s.get(A)!.tmux, JSON.stringify(other)).toBeUndefined();
      expect(x.s.get('cw-shop-1'), JSON.stringify(other)).toBeUndefined();
      expect(x.kv.get('vanishedPanes', null)).toEqual([]);
    }
  });

  it('not when CodeWorks never saw which tmux session it was (it went missing at its first checks after a restart)', async () => {
    const x = setup();
    const panes = x.local.sessions.filter((p) => p.name === 'cw-shop-1');
    gone(x.local, 'cw-shop-1');
    await x.s.reconcile();
    await x.s.reconcile();
    expect(x.s.get(A)!.status).toBe('done');
    x.local.sessions.push(...panes);
    await x.s.reconcile();
    expect(x.s.get(A)!.tmux).toBeUndefined();
  });

  it('a dead pane under its name isn\'t linked back', async () => {
    const x = setup();
    const [pane] = await vanish(x, 'cw-shop-1');
    x.local.sessions.push({ ...pane, dead: true });
    await x.s.reconcile();
    expect(x.s.get(A)!.tmux).toBeUndefined();
  });

  it('not when the name was given to another session since', async () => {
    const x = setup();
    const [pane] = await vanish(x, 'cw-shop-1');
    // Another session took the free name (start maps it before the next check).
    (x.s as unknown as { tmuxMap: Record<string, string> }).tmuxMap['cw-shop-1'] = 'aaaaaaaa-0000-4000-8000-000000000099';
    x.local.sessions.push(pane);
    await x.s.reconcile();
    expect(x.s.get(A)!.tmux).toBeUndefined();
    expect(x.s.get('cw-shop-1')?.id).not.toBe(A);
  });

  it('not when its conversation was brought back in another pane since: health says two Claudes may be on it', async () => {
    const x = setup();
    const [pane] = await vanish(x, 'cw-shop-1');
    const map = (x.s as unknown as { tmuxMap: Record<string, string> }).tmuxMap;
    map['cw-shop-4'] = A;
    x.s.get(A)!.tmux = 'cw-shop-4';
    x.local.sessions.push(pane, { name: 'cw-shop-4', tmuxId: '$4', created: 4_000 });
    await x.s.reconcile();
    expect(x.s.get(A)!.tmux).toBe('cw-shop-4');
    expect(map['cw-shop-1']).toBeUndefined();
    expect(x.health.lastError?.message).toMatch(/^The tmux session cw-shop-1 showed up again, but its conversation already runs in cw-shop-4; it wasn't linked back\./);
  });

  it('only for a day', async () => {
    const x = setup();
    const [pane] = await vanish(x, 'cw-shop-1');
    const kept = (x.s as unknown as { vanished: Map<string, { at: number }> }).vanished;
    for (const p of kept.values()) p.at -= 24 * 3600_000 + 1;
    await x.s.reconcile();
    x.local.sessions.push(pane);
    await x.s.reconcile();
    expect(x.s.get(A)!.tmux).toBeUndefined();
  });
});

describe('dismissing the vanished alert', () => {
  it('clears that check\'s time from its sessions only', async () => {
    const { s, local } = setup();
    gone(local, 'cw-shop-1', 'cw-shop-2');
    await s.reconcile();
    await s.reconcile();
    const at = s.get(A)!.vanishedAt!;
    expect(s.dismissVanished(at + 1)).toBe(false);
    expect(s.dismissVanished(at)).toBe(true);
    expect(s.get(A)!.vanishedAt).toBeUndefined();
    expect(s.get(B)!.vanishedAt).toBeUndefined();
    expect(s.get(A)!.status).toBe('done');
  });

  describe('POST /api/vanished-sessions/dismiss', () => {
    let t: TestCtx;
    let app: FastifyInstance;
    afterEach(async () => { await app?.close(); await t?.cleanup(); });

    it('clears that check\'s time; needs the time of a check and a signed-in browser', async () => {
      t = makeCtx();
      app = await buildApp(t.ctx, []);
      const v = t.ctx.sessions as unknown as { views: Map<string, SessionView> };
      v.views.set(A, view(A, { status: 'done', vanishedAt: 123 }));
      const post = (payload: unknown, login = true) => app.inject({ method: 'POST', url: '/api/vanished-sessions/dismiss', payload: payload as object, headers: login ? { cookie: t.cookie, 'x-csrf-token': t.csrf } : {} });
      expect((await post({ at: 123 }, false)).statusCode).toBe(401);
      expect((await post({ at: 'x' })).statusCode).toBe(400);
      expect((await post({})).statusCode).toBe(400);
      const r = await post({ at: 123 });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ ok: true, cleared: true });
      expect(t.ctx.sessions.get(A)!.vanishedAt).toBeUndefined();
    });
  });
});
