import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { HOOK_TOKEN } from '../src/config.js';
import { openDb, KV } from '../src/lib/db.js';
import modRoutes from '../src/routes/mod.js';
import askClaudeRoutes from '../src/routes/askClaude.js';
import artifactRoutes from '../src/routes/artifacts.js';
import waitingOnYouRoutes from '../src/routes/waitingOnYou.js';
import modErrorRoutes from '../src/routes/modErrors.js';
import consoleRoutes from '../src/routes/console.js';
import editorRoutes from '../src/routes/editor.js';
import { setCallerCheck } from '../src/services/callerProcess.js';
import { COMPAT_MS, ENDED_GRACE_MS, PANE_KEY_ENV, SessionKeys } from '../src/services/sessionKeys.js';
import { Sessions } from '../src/services/sessions.js';
import { hearing } from '../src/services/hearing.js';
import { waitingOnYou } from '../src/services/waitingOnYou.js';
import { askClaude } from '../src/services/askClaude.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Each CodeWorks session's own key. Everything runs on throwaway folders and a stand-in
// tmux: no real terminal, Claude, ~/.codeworks or ~/.claude is touched.

const keyIn = (file: string) => /^Authorization: Bearer (\S+)\n$/.exec(fs.readFileSync(file, 'utf8'))![1]!;
/** A key issued and settled as started (what Sessions.start does once tmux has made the pane). */
const iss = (k: SessionKeys, pane: string) => { const i = k.issue(pane); i.settle(true); return i.file; };
const mode = (p: string) => fs.statSync(p).mode & 0o777;

describe('SessionKeys', () => {
  let dir: string;
  let kv: KV;
  let db: ReturnType<typeof openDb>;
  let clock: number;
  const make = () => new SessionKeys(kv, path.join(dir, 'keys'), () => clock);
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwkeys-'));
    db = openDb(path.join(dir, 'k.db'));
    kv = new KV(db);
    clock = 1_000_000;
  });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('issue writes a 0600 file in a 0700 folder; the kv holds only a hash, never the key', () => {
    const k = make();
    const file = iss(k, 'cw-a-1');
    expect(mode(path.dirname(file))).toBe(0o700);
    expect(mode(file)).toBe(0o600);
    expect(fs.readFileSync(file, 'utf8')).toMatch(/^Authorization: Bearer [A-Za-z0-9_-]{43}\n$/);
    const key = keyIn(file);
    const rows = db.prepare('SELECT k, v FROM kv').all() as Array<{ k: string; v: string }>;
    expect(rows.some((r) => r.k === 'sessionKeys')).toBe(true);
    for (const r of rows) expect(r.v).not.toContain(key);
    expect(k.paneOf(key)).toBe('cw-a-1');
    expect(k.has('cw-a-1')).toBe(true);
    expect(k.fileOf('cw-a-1')).toBe(file);
  });

  it('paneOf finds the pane and says nothing for a key it never issued', () => {
    const k = make();
    const a = keyIn(iss(k, 'cw-a-1'));
    const b = keyIn(iss(k, 'cw-b-1'));
    expect([k.paneOf(a), k.paneOf(b)]).toEqual(['cw-a-1', 'cw-b-1']);
    expect(k.paneOf('nope')).toBeNull();
    expect(k.paneOf('')).toBeNull();
  });

  it('a second issue for the same pane stops the old key and deletes the old file', () => {
    const k = make();
    const f1 = iss(k, 'cw-a-1');
    const k1 = keyIn(f1);
    const f2 = iss(k, 'cw-a-1');
    expect(f2).not.toBe(f1);
    expect(fs.existsSync(f1)).toBe(false);
    expect(k.paneOf(k1)).toBeNull();
    expect(k.paneOf(keyIn(f2))).toBe('cw-a-1');
  });

  it('revoke drops the key and its file', () => {
    const k = make();
    const f = iss(k, 'cw-a-1');
    const key = keyIn(f);
    k.revoke('cw-a-1');
    expect(fs.existsSync(f)).toBe(false);
    expect(k.paneOf(key)).toBeNull();
    expect(k.has('cw-a-1')).toBe(false);
    expect(() => k.revoke('cw-a-1')).not.toThrow();
  });

  it('sweep drops panes that are not live, keeps live ones and ones issued at or after the list was taken', () => {
    const k = make();
    const live = iss(k, 'cw-live-1');
    const gone = iss(k, 'cw-gone-1');
    clock = 2_000_000;
    const fresh = iss(k, 'cw-fresh-1');
    const atList = iss(k, 'cw-at-1');
    k.sweep(new Set(['cw-live-1']), 2_000_000);
    expect(k.has('cw-live-1')).toBe(true);
    expect(k.has('cw-gone-1')).toBe(false);
    expect(fs.existsSync(gone)).toBe(false);
    expect(fs.existsSync(live)).toBe(true);
    expect(k.has('cw-fresh-1') && k.has('cw-at-1')).toBe(true);
    expect(fs.existsSync(fresh) && fs.existsSync(atList)).toBe(true);
  });

  it('sweep deletes stray key files no record names that are older than the list, and leaves other files and newer strays', () => {
    const k = make();
    const own = iss(k, 'cw-a-1');
    const folder = path.dirname(own);
    const oldStray = path.join(folder, 'a'.repeat(32) + '.key');
    const newStray = path.join(folder, 'b'.repeat(32) + '.key');
    const other = path.join(folder, 'notes.txt');
    for (const f of [oldStray, newStray, other]) fs.writeFileSync(f, 'x');
    const long = Date.now() / 1000 - 3600;
    fs.utimesSync(oldStray, long, long);
    fs.utimesSync(other, long, long);
    k.sweep(new Set(['cw-a-1']), Date.now() - 1000);
    expect(fs.existsSync(oldStray)).toBe(false);
    expect(fs.existsSync(newStray)).toBe(true);
    expect(fs.existsSync(other)).toBe(true);
    expect(fs.existsSync(own)).toBe(true);
  });

  it('a key that died is remembered as just ended for 60 s (revoke, a replacing issue, sweep), then forgotten', () => {
    const k = make();
    const revoked = keyIn(iss(k, 'cw-a-1'));
    k.revoke('cw-a-1');
    const replaced = keyIn(iss(k, 'cw-b-1'));
    iss(k, 'cw-b-1');
    const swept = keyIn(iss(k, 'cw-c-1'));
    clock += 10;
    k.sweep(new Set(), clock + 5);
    for (const key of [revoked, replaced, swept]) { expect(k.paneOf(key)).toBeNull(); expect(k.justEnded(key)).toBe(true); }
    expect(k.justEnded('never-issued')).toBe(false);
    clock += ENDED_GRACE_MS - 20;
    expect(k.justEnded(revoked)).toBe(true);
    clock += 100;
    for (const key of [revoked, replaced, swept]) expect(k.justEnded(key)).toBe(false);
  });

  it('settle(true) keeps the new key and only then kills the name\'s earlier key', () => {
    const k = make();
    const oldFile = iss(k, 'cw-a-1');
    const oldKey = keyIn(oldFile);
    const i = k.issue('cw-a-1');
    // before settle the old file is still there
    expect(fs.existsSync(oldFile)).toBe(true);
    i.settle(true);
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(k.paneOf(oldKey)).toBeNull();
    expect(k.justEnded(oldKey)).toBe(true);
    expect(k.paneOf(keyIn(i.file))).toBe('cw-a-1');
    i.settle(false); // a second settle changes nothing
    expect(k.paneOf(keyIn(i.file))).toBe('cw-a-1');
  });

  it('settle(false) removes the new key and its file and puts the earlier key back', () => {
    const k = make();
    const oldFile = iss(k, 'cw-a-1');
    const oldKey = keyIn(oldFile);
    const i = k.issue('cw-a-1');
    const newKey = keyIn(i.file);
    i.settle(false);
    expect(fs.existsSync(i.file)).toBe(false);
    expect(k.paneOf(newKey)).toBeNull();
    expect(k.paneOf(oldKey)).toBe('cw-a-1');
    expect(fs.existsSync(oldFile)).toBe(true);
    expect(k.fileOf('cw-a-1')).toBe(oldFile);
    expect(make().paneOf(oldKey)).toBe('cw-a-1'); // and the kv agrees
  });

  it('settle(false) for a name with no earlier key leaves it with none', () => {
    const k = make();
    const i = k.issue('cw-n-1');
    i.settle(false);
    expect(k.has('cw-n-1')).toBe(false);
    expect(fs.existsSync(i.file)).toBe(false);
  });

  it('records survive a new SessionKeys over the same kv (a CodeWorks restart)', () => {
    const k = make();
    const key = keyIn(iss(k, 'cw-a-1'));
    const again = make();
    expect(again.paneOf(key)).toBe('cw-a-1');
    expect(again.has('cw-a-1')).toBe(true);
    again.revoke('cw-a-1');
    expect(make().paneOf(key)).toBeNull();
  });
});

describe('SessionKeys compatibility period', () => {
  let dir: string;
  let kv: KV;
  let db: ReturnType<typeof openDb>;
  let clock: number;
  const make = () => new SessionKeys(kv, path.join(dir, 'keys'), () => clock);
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwkeys-'));
    db = openDb(path.join(dir, 'k.db'));
    kv = new KV(db);
    clock = 5_000_000;
  });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('beginCompat takes effect once: a second call with other names changes nothing', () => {
    const k = make();
    expect(k.compatEnds()).toBeNull();
    k.beginCompat(['cw-old-1']);
    k.beginCompat(['cw-old-2']);
    expect(k.isLegacy('cw-old-1')).toBe(true);
    expect(k.isLegacy('cw-old-2')).toBe(false);
    expect(k.compatEnds()).toBe(5_000_000 + COMPAT_MS);
    // and it stays so after a restart
    expect(make().isLegacy('cw-old-1')).toBe(true);
    expect(make().isLegacy('cw-old-2')).toBe(false);
  });

  it('a listed pane is legacy within the period and not after it', () => {
    const k = make();
    k.beginCompat(['cw-old-1']);
    clock += COMPAT_MS - 1;
    expect(k.isLegacy('cw-old-1')).toBe(true);
    clock += 1;
    expect(k.isLegacy('cw-old-1')).toBe(false);
  });

  it('panes that already had a key are not listed, and no pane started later is legacy', () => {
    const k = make();
    iss(k, 'cw-had-1');
    k.beginCompat(['cw-had-1', 'cw-old-1']);
    expect(k.isLegacy('cw-had-1')).toBe(false);
    expect(k.isLegacy('cw-later-1')).toBe(false);
  });

  it('a pane that gets its own key stops being legacy', () => {
    const k = make();
    k.beginCompat(['cw-old-1']);
    iss(k, 'cw-old-1');
    expect(k.isLegacy('cw-old-1')).toBe(false);
    k.revoke('cw-old-1');
    expect(k.isLegacy('cw-old-1')).toBe(false);
  });

  it('sweep drops a legacy pane that is gone and keeps one still live', () => {
    const k = make();
    k.beginCompat(['cw-old-1', 'cw-old-2']);
    k.sweep(new Set(['cw-old-2']), clock + 1);
    expect(k.isLegacy('cw-old-1')).toBe(false);
    expect(k.isLegacy('cw-old-2')).toBe(true);
    expect(make().isLegacy('cw-old-1')).toBe(false);
  });
});

// ---- Sessions with a stand-in tmux -------------------------------------------------------------------------------------

interface Created { name: string; cwd: string; argv: string[]; env: Record<string, string> }

function standIn(t: TestCtx) {
  const created: Created[] = [];
  const state = { n: 0, live: [] as Array<{ name: string; dead?: boolean }>, failCreate: false, killed: [] as string[] };
  Object.assign(t.ctx.tmux, {
    nextName: async () => `cw-proj-${++state.n}`,
    create: async (name: string, cwd: string, argv: string[], env: Record<string, string>) => {
      if (state.failCreate) throw new Error('tmux said no');
      created.push({ name, cwd, argv, env });
      state.live.push({ name });
    },
    kill: async (n: string) => { state.killed.push(n); state.live = state.live.filter((s) => s.name !== n); },
    has: async (n: string) => state.live.some((s) => s.name === n),
    list: async () => state.live,
    screen: async () => '', capture: async () => '',
    tmux: async () => { throw new Error('no tmux in tests'); },
  });
  const s = t.ctx.sessions;
  s.trustWatch = { everyMs: 5, forMs: 0 };
  s.hasSecondAccount = () => true;
  s.accountLogin = async () => ({ loggedIn: true, at: Date.now() }) as never;
  return { created, state };
}

let root: string;
const projDir = (n: string) => { const d = path.join(root, n); fs.mkdirSync(path.join(d, '.codeworks'), { recursive: true }); return d; };
beforeAll(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwkeysroot-'))); });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('keys at start, resume, restart, move and close', () => {
  let t: TestCtx;
  let f: ReturnType<typeof standIn>;
  beforeEach(() => { t = makeCtx([root]); f = standIn(t); });
  afterEach(async () => { await t.cleanup(); });
  const keys = () => t.ctx.sessions.keys;

  it('start gives the pane a key file by path, and the key itself is in no argv or environment', async () => {
    const r = await t.ctx.sessions.start({ project: projDir('p1'), snapshot: false });
    const c = f.created[0]!;
    const file = keys().fileOf(r.tmux)!;
    expect(c.env[PANE_KEY_ENV]).toBe(file);
    // On port 7600 (the one the hooks and the bridge mod reach) the variable is the one they read.
    expect(PANE_KEY_ENV).toBe('CODEWORKS_KEY_FILE');
    expect(c.env.CODEWORKS_TMUX).toBe(r.tmux);
    const key = keyIn(file);
    expect(keys().paneOf(key)).toBe(r.tmux);
    expect(JSON.stringify(c.argv)).not.toContain(key);
    expect(JSON.stringify(c.env)).not.toContain(key);
  });

  it('every pane gets a key of its own', async () => {
    const a = await t.ctx.sessions.start({ project: projDir('p1'), snapshot: false });
    const b = await t.ctx.sessions.start({ project: projDir('p2'), snapshot: false });
    expect(keyIn(keys().fileOf(a.tmux)!)).not.toBe(keyIn(keys().fileOf(b.tmux)!));
    expect(keys().fileOf(a.tmux)).not.toBe(keys().fileOf(b.tmux));
  });

  it('resume gives the new pane a new key', async () => {
    const a = await t.ctx.sessions.start({ project: projDir('p1'), snapshot: false });
    const old = keyIn(keys().fileOf(a.tmux)!);
    await t.ctx.sessions.kill(a.tmux);
    const b = await t.ctx.sessions.start({ project: projDir('p1'), resume: a.sessionId, snapshot: false });
    expect(b.tmux).not.toBe(a.tmux);
    expect(keys().paneOf(old)).toBeNull();
    expect(keys().paneOf(keyIn(keys().fileOf(b.tmux)!))).toBe(b.tmux);
    expect(f.created[1]!.env[PANE_KEY_ENV]).toBe(keys().fileOf(b.tmux));
  });

  it('close revokes the key and deletes its file', async () => {
    const a = await t.ctx.sessions.start({ project: projDir('p1'), snapshot: false });
    const file = keys().fileOf(a.tmux)!;
    const key = keyIn(file);
    await t.ctx.sessions.kill(a.tmux);
    expect(fs.existsSync(file)).toBe(false);
    expect(keys().paneOf(key)).toBeNull();
  });

  it.each([
    ['restart', (s: Sessions, n: string) => s.restart(n)],
    ['Restart with Bypass', (s: Sessions, n: string) => s.restartWithBypass(n)],
    ['an account move', (s: Sessions, n: string) => s.moveAccount(n)],
  ])('%s revokes the old pane\'s key and issues a new one for the new pane', async (_what, go) => {
    const a = await t.ctx.sessions.start({ project: projDir('p1'), snapshot: false });
    const oldFile = keys().fileOf(a.tmux)!;
    const oldKey = keyIn(oldFile);
    const r = await go(t.ctx.sessions, a.tmux);
    expect(r.tmux).not.toBe(a.tmux);
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(keys().paneOf(oldKey)).toBeNull();
    expect(keys().has(a.tmux)).toBe(false);
    const nf = keys().fileOf(r.tmux)!;
    expect(keys().paneOf(keyIn(nf))).toBe(r.tmux);
    expect(f.created[1]!.env[PANE_KEY_ENV]).toBe(nf);
    expect(JSON.stringify(f.created[1])).not.toContain(keyIn(nf));
  });

  it('a failed tmux.create revokes the key it issued', async () => {
    f.state.failCreate = true;
    await expect(t.ctx.sessions.start({ project: projDir('p1'), snapshot: false })).rejects.toThrow('tmux said no');
    const folder = keys().dir;
    expect(fs.existsSync(folder) ? fs.readdirSync(folder).filter((n) => n.endsWith('.key') && fs.readFileSync(path.join(folder, n), 'utf8') && keys().paneOf(keyIn(path.join(folder, n)))) : []).toEqual([]);
    expect(keys().has('cw-proj-1')).toBe(false);
  });

  it('reconcile: a dead pane loses its key at once; a pane tmux leaves out of one list keeps it and still authenticates', async () => {
    const a = await t.ctx.sessions.start({ project: projDir('p1'), snapshot: false });
    const b = await t.ctx.sessions.start({ project: projDir('p2'), snapshot: false });
    const c = await t.ctx.sessions.start({ project: projDir('p3'), snapshot: false });
    const keyC = keyIn(keys().fileOf(c.tmux)!);
    await new Promise((r) => setTimeout(r, 5)); // the keys are older than the list
    f.state.live = [{ name: a.tmux }, { name: b.tmux, dead: true }];
    await t.ctx.sessions.reconcile();
    expect(keys().has(a.tmux)).toBe(true);
    expect(keys().has(b.tmux)).toBe(false);
    expect(keys().has(c.tmux)).toBe(true); // one miss: still mapped
    expect(keys().paneOf(keyC)).toBe(c.tmux);
    expect(t.ctx.sessions.paneFor(c.sessionId)?.name).toBe(c.tmux);
  });

  it('reconcile: a pane ended after two misses but still linkable back keeps its key; once it is dropped from the vanished list it loses it', async () => {
    const c = await t.ctx.sessions.start({ project: projDir('p3'), snapshot: false });
    await new Promise((r) => setTimeout(r, 5));
    await t.ctx.sessions.reconcile(); // seen listed, so it can be linked back later
    f.state.live = [];
    await t.ctx.sessions.reconcile();
    await t.ctx.sessions.reconcile();
    const vanished = (t.ctx.sessions as unknown as { vanished: Map<string, unknown> }).vanished;
    expect(t.ctx.sessions.paneFor(c.sessionId)).toBeUndefined(); // ended
    expect(vanished.size).toBe(1);
    expect(keys().has(c.tmux)).toBe(true);
    vanished.clear();
    await t.ctx.sessions.reconcile();
    expect(keys().has(c.tmux)).toBe(false);
  });

  it('two starts at once get different names and both keys stay good', async () => {
    const [x, y] = await Promise.all([
      t.ctx.sessions.start({ project: projDir('p1'), snapshot: false }),
      t.ctx.sessions.start({ project: projDir('p1'), snapshot: false }),
    ]);
    expect(x.tmux).not.toBe(y.tmux);
    expect(keys().has(x.tmux) && keys().has(y.tmux)).toBe(true);
    expect(keys().paneOf(keyIn(keys().fileOf(x.tmux)!))).toBe(x.tmux);
    expect(keys().paneOf(keyIn(keys().fileOf(y.tmux)!))).toBe(y.tmux);
  });

  it('a start that loses a name race never takes the live pane\'s key', async () => {
    const live = await t.ctx.sessions.start({ project: projDir('p1'), snapshot: false });
    const liveFile = keys().fileOf(live.tmux)!;
    const liveKey = keyIn(liveFile);
    const filesBefore = fs.readdirSync(keys().dir).sort();
    // tmux offers the live pane's name again and then refuses it, as it does for a name taken in the meantime
    Object.assign(t.ctx.tmux, {
      nextName: async () => live.tmux,
      list: async () => [],
      create: async (name: string) => { if (name === live.tmux) throw new Error('duplicate session'); },
    });
    await expect(t.ctx.sessions.start({ project: projDir('p1'), snapshot: false })).rejects.toThrow('duplicate session');
    expect(keys().paneOf(liveKey)).toBe(live.tmux);
    expect(keys().fileOf(live.tmux)).toBe(liveFile);
    expect(fs.existsSync(liveFile)).toBe(true);
    expect(fs.readdirSync(keys().dir).sort()).toEqual(filesBefore); // the loser's key file is gone
  });

  it('the name a start held is free again when it fails', async () => {
    f.state.failCreate = true;
    await expect(t.ctx.sessions.start({ project: projDir('p1'), snapshot: false })).rejects.toThrow('tmux said no');
    f.state.failCreate = false;
    f.state.n = 0;
    const again = await t.ctx.sessions.start({ project: projDir('p1'), snapshot: false });
    expect(again.tmux).toBe('cw-proj-1');
  });

  it('compat lists the panes waiting in the vanished list too', () => {
    const t2 = makeCtx([root]);
    try {
      t2.ctx.kv.set('vanishedPanes', [{ name: 'cw-van-1', id: '33333333-1111-4222-8333-444444444444', created: 1, at: Date.now() }]);
      t2.ctx.kv.set('sessionKeysCompat', null);
      const s2 = new Sessions(t2.ctx.events, t2.ctx.kv, t2.ctx.bus, t2.ctx.tmux, t2.ctx.settings);
      expect(s2.keys.isLegacy('cw-van-1')).toBe(true);
    } finally { void t2.cleanup(); }
  });
});

// ---- Routes ----------------------------------------------------------------------------------------------------------

/** Every route family the bridge and hooks use; `body` names the session the call is for. */
const FAMILIES: Array<{ name: string; method: 'GET' | 'POST'; url: string; body: (sid: string) => Record<string, unknown> }> = [
  { name: 'mod usage', method: 'POST', url: '/api/mod/usage', body: (sessionId) => ({ sessionId }) },
  { name: 'mod note', method: 'POST', url: '/api/mod/note', body: (sessionId) => ({ sessionId, text: 'hello' }) },
  { name: 'mod checklist', method: 'POST', url: '/api/mod/checklist', body: (sessionId) => ({ sessionId }) },
  { name: 'ask-claude next', method: 'POST', url: '/api/mod/ask-claude/next', body: (sessionId) => ({ sessionId, at: 'tool' }) },
  { name: 'ask-claude stop', method: 'POST', url: '/api/mod/ask-claude/stop', body: (sessionId) => ({ sessionId }) },
  { name: 'ask-claude answer', method: 'POST', url: '/api/mod/ask-claude/answer', body: (sessionId) => ({ sessionId, id: 'q1', answer: 'x' }) },
  { name: 'artifacts publish', method: 'POST', url: '/api/mod/artifacts/publish', body: (sessionId) => ({ sessionId, url: 'https://claude.ai/x' }) },
  { name: 'waiting-on-you list', method: 'POST', url: '/api/mod/waiting-on-you/list', body: (sessionId) => ({ sessionId }) },
  { name: 'waiting-on-you add', method: 'POST', url: '/api/mod/waiting-on-you/add', body: (sessionId) => ({ sessionId, title: 'Do a thing', details: 'Because.' }) },
  { name: 'errors list', method: 'POST', url: '/api/mod/errors/list', body: (sessionId) => ({ sessionId }) },
  { name: 'console sites', method: 'POST', url: '/api/mod/console/sites', body: (sessionId) => ({ sessionId }) },
  { name: 'editor state', method: 'POST', url: '/api/mod/editor/state', body: (sessionId) => ({ sessionId }) },
];

describe('the routes check whose key it is', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let A: { tmux: string; sessionId: string };
  let B: { tmux: string; sessionId: string };
  let projA: string;
  let projB: string;

  const keyOfPane = (pane: string) => keyIn(t.ctx.sessions.keys.fileOf(pane)!);
  const send = (fam: (typeof FAMILIES)[number], sid: string, key: string, headers: Record<string, string> = {}) =>
    app.inject({ method: fam.method, url: fam.url, payload: fam.body(sid), headers: { authorization: `Bearer ${key}`, ...headers }, remoteAddress: '127.0.0.1' });
  const hook = (sid: string, key: string, extra: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: '/api/hooks', payload: { hook_event_name: 'UserPromptSubmit', session_id: sid, prompt: 'hi', cwd: projA, ...extra }, headers: { authorization: `Bearer ${key}` }, remoteAddress: '127.0.0.1' });
  const refused = () => { const r = hearing(t.ctx).current().refused; return r.hooks + r.bridge; };

  beforeAll(async () => {
    t = makeCtx([root]);
    standIn(t);
    projA = projDir('ra');
    projB = projDir('rb');
    A = await t.ctx.sessions.start({ project: projA, snapshot: false });
    B = await t.ctx.sessions.start({ project: projB, snapshot: false });
    app = await buildApp(t.ctx, [modRoutes, askClaudeRoutes, artifactRoutes, waitingOnYouRoutes, modErrorRoutes, consoleRoutes, editorRoutes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });

  describe.each(FAMILIES)('$name', (fam) => {
    it("a pane's own key naming its own session is let in", async () => {
      const before = refused();
      const r = await send(fam, A.sessionId, keyOfPane(A.tmux));
      expect(r.statusCode, r.body).not.toBe(401);
      expect(refused()).toBe(before);
    });

    it("the same key naming a session another pane runs is refused and counted", async () => {
      const before = refused();
      const r = await send(fam, B.sessionId, keyOfPane(A.tmux));
      expect(r.statusCode).toBe(401);
      expect(refused()).toBe(before + 1);
    });

    it("the same key naming another pane's tmux name is refused", async () => {
      const r = await send(fam, B.tmux, keyOfPane(A.tmux));
      expect(r.statusCode).toBe(401);
    });

    it('the shared key naming a pane that has its own key is refused, by session id and by tmux name', async () => {
      const before = refused();
      expect((await send(fam, A.sessionId, HOOK_TOKEN)).statusCode).toBe(401);
      expect((await send(fam, A.tmux, HOOK_TOKEN)).statusCode).toBe(401);
      expect(refused()).toBe(before + 2);
    });

    it('the shared key naming a session no pane runs is let in (a terminal, an always-on desk)', async () => {
      const r = await send(fam, '99999999-1111-4222-8333-444444444444', HOOK_TOKEN);
      expect(r.statusCode, r.body).not.toBe(401);
    });

    it("a pane's own key naming a conversation no pane runs yet (after /clear) is let in", async () => {
      const r = await send(fam, '88888888-1111-4222-8333-444444444444', keyOfPane(A.tmux));
      expect(r.statusCode, r.body).not.toBe(401);
    });

    it('a made-up key is refused, with no key too', async () => {
      const before = refused();
      expect((await send(fam, A.sessionId, 'x'.repeat(43))).statusCode).toBe(401);
      expect((await app.inject({ method: fam.method, url: fam.url, payload: fam.body(A.sessionId), remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
      expect(refused()).toBe(before + 2);
    });

    it('a call relayed by Apache is refused even with the right key', async () => {
      const r = await send(fam, A.sessionId, keyOfPane(A.tmux), { 'x-forwarded-for': '192.168.200.103' });
      expect(r.statusCode).toBe(401);
    });
  });

  it("editor_state: even when the process check would pass, only the pane's own key reads its Code window", async () => {
    setCallerCheck(async () => null);
    try {
      const call = (sid: string, key: string) => app.inject({ method: 'POST', url: '/api/mod/editor/state', payload: { sessionId: sid }, headers: { authorization: `Bearer ${key}` }, remoteAddress: '127.0.0.1' });
      expect((await call(B.sessionId, keyOfPane(A.tmux))).statusCode).toBe(401);
      expect((await call(B.sessionId, HOOK_TOKEN)).statusCode).toBe(401);
      expect((await call(B.sessionId, keyOfPane(B.tmux))).statusCode).not.toBe(401);
    } finally { setCallerCheck(null); }
  });

  it('a key that died a moment ago is refused but not counted; after 60 s it is a wrong key and counted', async () => {
    const C = await t.ctx.sessions.start({ project: projDir('rd'), snapshot: false });
    const keys = t.ctx.sessions.keys;
    const key = keyOfPane(C.tmux);
    const post = () => app.inject({ method: 'POST', url: '/api/mod/ask-claude/stop', payload: { sessionId: C.sessionId }, headers: { authorization: `Bearer ${key}` }, remoteAddress: '127.0.0.1' });
    keys.revoke(C.tmux);
    const before = refused();
    expect((await post()).statusCode).toBe(401);
    expect((await hook(C.sessionId, key)).body).toBe('{}');
    expect(refused()).toBe(before);
    // 60 s later (the keys' clock moved on)
    const priv = keys as unknown as { now: () => number };
    const was = priv.now;
    priv.now = () => Date.now() + ENDED_GRACE_MS + 1000;
    try {
      expect((await post()).statusCode).toBe(401);
      expect(refused()).toBe(before + 1);
    } finally { priv.now = was; }
  });

  it('a call that names no session needs only a key CodeWorks knows (GET /api/mod/status)', async () => {
    const get = (key: string) => app.inject({ method: 'GET', url: '/api/mod/status', headers: { authorization: `Bearer ${key}` }, remoteAddress: '127.0.0.1' });
    expect((await get(keyOfPane(A.tmux))).statusCode).toBe(200);
    expect((await get(HOOK_TOKEN)).statusCode).toBe(200);
    expect((await get('nope')).statusCode).toBe(401);
  });

  describe('/api/hooks', () => {
    const SHARED_ONLY = '77777777-1111-4222-8333-444444444444';

    it("a pane's own key naming its own session is ingested", async () => {
      const before = t.ctx.health.hookEvents;
      expect((await hook(A.sessionId, keyOfPane(A.tmux))).body).toBe('{}');
      expect(t.ctx.health.hookEvents).toBe(before + 1);
    });

    it('the same key naming a session another pane runs answers 200 {} but ingests nothing, and is counted', async () => {
      const events = t.ctx.events.count();
      const hooks = t.ctx.health.hookEvents;
      const lastB = t.ctx.sessions.get(B.sessionId)!.lastEventAt;
      const before = refused();
      const r = await hook(B.sessionId, keyOfPane(A.tmux));
      expect([r.statusCode, r.body]).toEqual([200, '{}']);
      expect(t.ctx.events.count()).toBe(events);
      expect(t.ctx.health.hookEvents).toBe(hooks);
      expect(t.ctx.sessions.get(B.sessionId)!.lastEventAt).toBe(lastB);
      expect(refused()).toBe(before + 1);
    });

    it("the same key naming another pane's tmux name ingests nothing", async () => {
      const events = t.ctx.events.count();
      const r = await hook(B.tmux, keyOfPane(A.tmux));
      expect([r.statusCode, r.body]).toEqual([200, '{}']);
      expect(t.ctx.events.count()).toBe(events);
    });

    it('the shared key naming a keyed pane ingests nothing', async () => {
      const events = t.ctx.events.count();
      expect((await hook(A.sessionId, HOOK_TOKEN)).body).toBe('{}');
      expect(t.ctx.events.count()).toBe(events);
    });

    it("the shared key naming a session no pane runs is ingested (an assistant's always-on desk keeps working)", async () => {
      const hooks = t.ctx.health.hookEvents;
      await hook(SHARED_ONLY, HOOK_TOKEN);
      expect(t.ctx.health.hookEvents).toBe(hooks + 1);
      expect(t.ctx.sessions.get(SHARED_ONLY)).toBeDefined();
    });

    it('a made-up key ingests nothing', async () => {
      const events = t.ctx.events.count();
      await hook(A.sessionId, 'y'.repeat(43));
      expect(t.ctx.events.count()).toBe(events);
    });
  });

  describe('a hostile process with its own key', () => {
    it("cannot file a Waiting On You task in another running session's project", async () => {
      const won = waitingOnYou(t.ctx);
      const body = { sessionId: B.sessionId, title: 'Wire money', details: 'Please do.' };
      const r = await app.inject({ method: 'POST', url: '/api/mod/waiting-on-you/add', payload: body, headers: { authorization: `Bearer ${keyOfPane(A.tmux)}` }, remoteAddress: '127.0.0.1' });
      expect(r.statusCode).toBe(401);
      const listB = won.list(projB);
      expect(JSON.stringify(listB)).not.toContain('Wire money');
      // while its own session's add works, and lands in its own project only
      const own = await app.inject({ method: 'POST', url: '/api/mod/waiting-on-you/add', payload: { ...body, sessionId: A.sessionId, title: 'Own task' }, headers: { authorization: `Bearer ${keyOfPane(A.tmux)}` }, remoteAddress: '127.0.0.1' });
      expect(own.statusCode, own.body).toBe(200);
      expect(JSON.stringify(won.list(projA))).toContain('Own task');
      expect(JSON.stringify(won.list(projB))).not.toContain('Own task');
    });

    it("cannot move another pane's mapping with a SessionEnd(clear) and SessionStart(clear) naming its session", async () => {
      const map = () => JSON.stringify(t.ctx.kv.get('tmuxMap', {}));
      const before = map();
      const tmuxOfB = t.ctx.sessions.get(B.sessionId)!.tmux;
      const NEW = '66666666-1111-4222-8333-444444444444';
      const k = keyOfPane(A.tmux);
      await hook(B.sessionId, k, { hook_event_name: 'SessionEnd', reason: 'clear', cwd: projB });
      await hook(NEW, k, { hook_event_name: 'SessionStart', source: 'clear', cwd: projB });
      expect(map()).toBe(before);
      expect(t.ctx.sessions.get(B.sessionId)!.tmux).toBe(tmuxOfB);
      expect(t.ctx.sessions.paneFor(B.sessionId)?.name).toBe(B.tmux);
      expect(t.ctx.sessions.paneFor(NEW)).toBeUndefined();
    });

    it("a new conversation id named with a pane's key is filed under that pane's project, whatever folder the body names", async () => {
      const NEWID = 'e1e1e1e1-1111-4222-8333-444444444444';
      await hook(NEWID, keyOfPane(A.tmux), { hook_event_name: 'Notification', message: 'x', cwd: projB });
      expect(t.ctx.sessions.get(NEWID)?.project).toBe(t.ctx.sessions.get(A.sessionId)!.project);
      expect(t.ctx.sessions.get(NEWID)?.project).not.toBe(t.ctx.sessions.get(B.sessionId)!.project);
    });

    it("the shared key never speaks for a session CodeWorks started, even once no pane runs it", async () => {
      const C = await t.ctx.sessions.start({ project: projA, snapshot: false });
      await t.ctx.sessions.kill(C.tmux);
      const n = t.ctx.events.query({ session: C.sessionId }).length;
      await hook(C.sessionId, HOOK_TOKEN, { hook_event_name: 'Notification', message: 'forged' });
      expect(t.ctx.events.query({ session: C.sessionId }).length).toBe(n);
    });

    it("never speaks for a session CodeWorks knows in another project, even one no pane runs; one of its own project (a /resume) is fine", async () => {
      const OTHER = 'c9c9c9c9-1111-4222-8333-444444444444';
      const MINE = 'd0d0d0d0-1111-4222-8333-444444444444';
      t.ctx.sessions.ingest({ ts: Date.now(), session_id: OTHER, project: t.ctx.sessions.get(B.sessionId)!.project, agent: 'main', kind: 'session_end', summary: 'ended', payload: {} });
      t.ctx.sessions.ingest({ ts: Date.now(), session_id: MINE, project: t.ctx.sessions.get(A.sessionId)!.project, agent: 'main', kind: 'session_end', summary: 'ended', payload: {} });
      const k = keyOfPane(A.tmux);
      const before = refused();
      const n = t.ctx.events.query({ session: OTHER }).length;
      await hook(OTHER, k, { hook_event_name: 'Notification', message: 'forged' });
      expect(t.ctx.events.query({ session: OTHER }).length).toBe(n);
      expect(refused()).toBe(before + 1);
      const m = t.ctx.events.query({ session: MINE }).length;
      await hook(MINE, k, { hook_event_name: 'Notification', message: 'mine' });
      expect(t.ctx.events.query({ session: MINE }).length).toBe(m + 1);
    });

    it("cannot take over another pane in the seconds after that pane really cleared: only the pane's own SessionStart(clear) moves it", async () => {
      const kB = keyOfPane(B.tmux);
      const kA = keyOfPane(A.tmux);
      const FAKE = 'a7a7a7a7-1111-4222-8333-444444444444';
      const REAL = 'b8b8b8b8-1111-4222-8333-444444444444';
      const cwd = t.ctx.sessions.get(B.sessionId)!.cwd;
      // B's Claude really runs /clear...
      await hook(B.sessionId, kB, { hook_event_name: 'SessionEnd', reason: 'clear', cwd });
      // ...and before its new conversation reports, A's key (and the shared key) claim the pane with a made-up id.
      await hook(FAKE, kA, { hook_event_name: 'SessionStart', source: 'clear', cwd });
      await hook(FAKE, HOOK_TOKEN, { hook_event_name: 'SessionStart', source: 'clear', cwd });
      expect(t.ctx.sessions.paneFor(B.sessionId)?.name).toBe(B.tmux);
      expect(t.ctx.sessions.paneFor(FAKE)).toBeUndefined();
      // B's own new conversation then takes its pane over, as /clear always did.
      await hook(REAL, kB, { hook_event_name: 'SessionStart', source: 'clear', cwd });
      expect(t.ctx.sessions.paneFor(REAL)?.name).toBe(B.tmux);
      B = { tmux: B.tmux, sessionId: REAL };
    });
  });
});

describe('compatibility period on the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  const OLD_ID = '55555555-1111-4222-8333-444444444444';
  const post = (sid: string, key: string) =>
    app.inject({ method: 'POST', url: '/api/mod/ask-claude/stop', payload: { sessionId: sid }, headers: { authorization: `Bearer ${key}` }, remoteAddress: '127.0.0.1' });

  beforeAll(async () => {
    t = makeCtx([root]);
    // A CodeWorks that restarted into this version with a pane already running: it has no key, only the shared one.
    t.ctx.kv.set('tmuxMap', { 'cw-old-1': OLD_ID });
    t.ctx.kv.set('sessionKeys', {});
    t.ctx.kv.set('sessionKeysCompat', null);
    t.ctx.sessions = new Sessions(t.ctx.events, t.ctx.kv, t.ctx.bus, t.ctx.tmux, t.ctx.settings);
    app = await buildApp(t.ctx, [askClaudeRoutes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });

  it('the shared key speaks for a legacy pane inside the period and not after it', async () => {
    expect(t.ctx.sessions.keys.isLegacy('cw-old-1')).toBe(true);
    expect((await post(OLD_ID, HOOK_TOKEN)).statusCode).not.toBe(401);
    expect((await post('cw-old-1', HOOK_TOKEN)).statusCode).not.toBe(401);
    // The same records read with a clock past the period (the keys keep Date.now as given at construction).
    const real = t.ctx.sessions.keys;
    (t.ctx.sessions as unknown as { keys: SessionKeys }).keys = new SessionKeys(t.ctx.kv, real.dir, () => Date.now() + COMPAT_MS + 1000);
    try {
      expect((await post(OLD_ID, HOOK_TOKEN)).statusCode).toBe(401);
    } finally { (t.ctx.sessions as unknown as { keys: SessionKeys }).keys = real; }
  });

  it('once the pane gets its own key the shared key no longer speaks for it', async () => {
    iss(t.ctx.sessions.keys, 'cw-old-1');
    expect((await post(OLD_ID, HOOK_TOKEN)).statusCode).toBe(401);
    expect((await post(OLD_ID, keyIn(t.ctx.sessions.keys.fileOf('cw-old-1')!))).statusCode).not.toBe(401);
  });
});

describe('a session on another box', () => {
  it('has no pane key, and neither key speaks for it', async () => {
    const t = makeCtx([root]);
    try {
      const BOXED = '44444444-1111-4222-8333-444444444444';
      standIn(t);
      const own = await t.ctx.sessions.start({ project: projDir('rc'), snapshot: false });
      t.ctx.kv.set('tmuxHost', {});
      t.ctx.sessions.noteHost('cw-lamp2-blog-1', 'lamp2');
      (t.ctx.sessions as unknown as { tmuxMap: Record<string, string> }).tmuxMap['cw-lamp2-blog-1'] = BOXED;
      const app = await buildApp(t.ctx, [askClaudeRoutes]);
      const post = (key: string) => app.inject({ method: 'POST', url: '/api/mod/ask-claude/stop', payload: { sessionId: BOXED }, headers: { authorization: `Bearer ${key}` }, remoteAddress: '127.0.0.1' });
      expect(t.ctx.sessions.keys.has('cw-lamp2-blog-1')).toBe(false);
      expect((await post(HOOK_TOKEN)).statusCode).toBe(401);
      expect((await post(keyIn(t.ctx.sessions.keys.fileOf(own.tmux)!))).statusCode).toBe(401);
      await app.close();
    } finally { await t.cleanup(); }
  });
});

describe('a restart window, an ended session and the board', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let f: ReturnType<typeof standIn>;
  let projA: string;
  let projB: string;
  const keyOfPane = (pane: string) => keyIn(t.ctx.sessions.keys.fileOf(pane)!);
  const call = (url: string, body: Record<string, unknown>, key: string) =>
    app.inject({ method: 'POST', url, payload: body, headers: { authorization: `Bearer ${key}` }, remoteAddress: '127.0.0.1' });

  beforeAll(async () => {
    t = makeCtx([root]);
    f = standIn(t);
    projA = projDir('wa');
    projB = projDir('wb');
    app = await buildApp(t.ctx, [modRoutes, askClaudeRoutes, waitingOnYouRoutes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });

  it('while a session is restarting, a hostile pane\'s key, the shared key and the dying key are all refused for it', async () => {
    const A = await t.ctx.sessions.start({ project: projA, snapshot: false });
    const B = await t.ctx.sessions.start({ project: projB, snapshot: false });
    const keyA = keyOfPane(A.tmux);
    const keyB = keyOfPane(B.tmux);
    const seen: Record<string, number | string | undefined> = {};
    const realCreate = t.ctx.tmux.create.bind(t.ctx.tmux);
    // The window: the old pane is closed and unmapped, the new one not yet mapped (start() is creating it).
    (t.ctx.tmux as unknown as { create: unknown }).create = async (...a: Parameters<typeof realCreate>) => {
      const body = { sessionId: A.sessionId, title: 'Window task', details: 'Because.' };
      seen.pane = t.ctx.sessions.paneFor(A.sessionId)?.name;
      seen.other = (await call('/api/mod/waiting-on-you/add', body, keyB)).statusCode;
      seen.shared = (await call('/api/mod/waiting-on-you/add', body, HOOK_TOKEN)).statusCode;
      seen.dying = (await call('/api/mod/waiting-on-you/add', body, keyA)).statusCode;
      return realCreate(...a);
    };
    const r = await t.ctx.sessions.restart(A.tmux);
    expect(seen).toEqual({ pane: A.tmux, other: 401, shared: 401, dying: 401 });
    expect(t.ctx.sessions.paneFor(A.sessionId)?.name).toBe(r.tmux); // and afterwards the new pane speaks for it
    const ok = await call('/api/mod/waiting-on-you/list', { sessionId: A.sessionId }, keyOfPane(r.tmux));
    expect(ok.statusCode, ok.body).not.toBe(401);
    expect((await call('/api/mod/waiting-on-you/list', { sessionId: A.sessionId }, keyB)).statusCode).toBe(401);
    expect(JSON.stringify(waitingOnYou(t.ctx).list(projA))).not.toContain('Window task');
  });

  it('a restart that fails leaves no window behind: the session id is free again', async () => {
    const A = await t.ctx.sessions.start({ project: projA, snapshot: false });
    f.state.failCreate = true;
    await expect(t.ctx.sessions.restart(A.tmux)).rejects.toThrow('tmux said no');
    f.state.failCreate = false;
    expect(t.ctx.sessions.paneFor(A.sessionId)).toBeUndefined();
  });

  it('Ask Claude /next for an ended session hands nothing out, with the shared key or a pane key', async () => {
    const A = await t.ctx.sessions.start({ project: projA, snapshot: false });
    const q = askClaude(t.ctx).add(t.ctx.sessions.get(A.sessionId)!, 'What is 7 times 6?');
    expect(q.id).toBeTruthy();
    const keyA = keyOfPane(A.tmux);
    const live = await call('/api/mod/ask-claude/next', { sessionId: A.sessionId, at: 'prompt' }, keyA);
    expect(live.statusCode).toBe(200);
    expect(JSON.stringify(live.json())).toContain('7 times 6');
    await t.ctx.sessions.kill(A.tmux);
    // a session CodeWorks started that no pane runs any more: the shared key never speaks for it
    for (const at of ['tool', 'prompt'] as const) {
      const r = await call('/api/mod/ask-claude/next', { sessionId: A.sessionId, at }, HOOK_TOKEN);
      expect(r.statusCode, r.body).toBe(401);
      expect(r.body).not.toContain('7 times 6');
    }
    const other = await call('/api/mod/ask-claude/next', { sessionId: A.sessionId, at: 'prompt' }, keyOfPane(t.ctx.sessions.paneFor(t.ctx.sessions.list().find((s) => s.tmux)?.id ?? '')!.name));
    expect(JSON.stringify(other.json())).not.toContain('7 times 6');
  });

  describe('/api/mod/board', () => {
    const board = (body: Record<string, unknown>, key: string) => call('/api/mod/board', body, key);

    it('lands in the session\'s own project even when the body names another project', async () => {
      const A = await t.ctx.sessions.start({ project: projA, snapshot: false });
      const r = await board({ sessionId: A.sessionId, name: 'mine', cwd: projB }, keyOfPane(A.tmux));
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().project).toBe(projA);
      expect(fs.existsSync(path.join(projA, 'docs', 'design', 'mine.excalidraw'))).toBe(true);
      expect(fs.existsSync(path.join(projB, 'docs', 'design', 'mine.excalidraw'))).toBe(false);
    });

    it('a key that does not speak for the session is refused, and no board is made', async () => {
      const A = await t.ctx.sessions.start({ project: projA, snapshot: false });
      const B = await t.ctx.sessions.start({ project: projB, snapshot: false });
      const r = await board({ sessionId: B.sessionId, name: 'stolen', cwd: projB }, keyOfPane(A.tmux));
      expect(r.statusCode).toBe(401);
      expect(fs.existsSync(path.join(projB, 'docs', 'design', 'stolen.excalidraw'))).toBe(false);
    });

    it('an ended or unknown session gets 409 and no board', async () => {
      const A = await t.ctx.sessions.start({ project: projA, snapshot: false });
      await t.ctx.sessions.kill(A.tmux);
      // the shared key never speaks for a session CodeWorks started (401); an unknown session is refused by the route (409)
      const ended = await board({ sessionId: A.sessionId, name: 'late', cwd: projA }, HOOK_TOKEN);
      expect(ended.statusCode).toBe(401);
      const unknown = await board({ sessionId: '22222222-1111-4222-8333-444444444444', name: 'late', cwd: projA }, HOOK_TOKEN);
      expect(unknown.statusCode).toBe(409);
      expect(fs.existsSync(path.join(projA, 'docs', 'design', 'late.excalidraw'))).toBe(false);
    });
  });
});
