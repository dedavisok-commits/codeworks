import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import lastUsedRoutes from '../src/routes/lastUsed.js';
import { LastUsed, KV_LAST, KV_TYPED, MAX_TYPED, WRITE_GAP_MS, isAutomaticFolder } from '../src/services/lastUsed.js';
import { noteTyped, clearTyped } from '../src/services/typing.js';
import { SIGNIN_PREFIX } from '../src/services/accounts.js';
import { historyIndex } from '../src/services/transcripts.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from './testctx.js';
import { TEST_FOLDER } from '../src/lib/testRuns.js';
import { profile } from '../src/profile/index.js';

// Continue last: the session the owner himself last typed in, overall and per project. Invented sessions and transcripts in a
// throwaway CodeWorks (never ~/.codeworks or ~/.claude).
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const MAIL = '55555555-5555-4555-8555-555555555555';

let t: TestCtx;
let root: string;
let lu: LastUsed;
let clock = 1_000_000;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlast-')));
  t = makeCtx([root]);
  clock = 1_000_000;
  lu = new LastUsed(t.ctx, () => clock);
  clearTyped();
});
afterEach(async () => { lu.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

const start = (id: string, cwd: string, host?: string) => {
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: path.basename(cwd), agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  if (host) t.ctx.sessions.get(id)!.host = host;
};
/** A past conversation in the history list: `minute` is when it last had a message. */
const past = (id: string, cwd: string, minute: number, text = `hello from ${id.slice(0, 2)}`) =>
  putTranscript(t, 'p-' + id.slice(0, 2), id, userLine(text, { cwd, sessionId: id }, `2026-10-10T01:${String(minute).padStart(2, '0')}:00.000Z`));
const kvLast = () => t.ctx.kv.get<{ overall?: { sessionId: string }; byProject: Record<string, { sessionId: string }> }>(KV_LAST, { byProject: {} });

describe('remembering what the owner typed in', () => {
  it('records the session overall and for its project, and keeps it in the store', () => {
    start(A, `${root}/shop`);
    lu.note(A);
    expect(lu.get().overall).toMatchObject({ sessionId: A, cwd: `${root}/shop`, at: 1_000_000 });
    expect(lu.get().byProject.shop?.sessionId).toBe(A);
    expect(kvLast().overall?.sessionId).toBe(A);
    expect(t.ctx.kv.get<string[]>(KV_TYPED, [])).toEqual([A]);
    // a fresh service (a restart, or the tablet asking) reads the same
    expect(new LastUsed(t.ctx).get().byProject.shop?.sessionId).toBe(A);
  });

  it('keeps a latest per project and an overall that is simply the newest', () => {
    start(A, `${root}/shop`); start(B, `${root}/blog`);
    lu.note(A); clock += 60_000; lu.note(B);
    expect(lu.get().overall?.sessionId).toBe(B);
    expect(lu.get().byProject.shop?.sessionId).toBe(A);
    expect(lu.get().byProject.blog?.sessionId).toBe(B);
  });

  it('writes the store at most once per session per 10 s, and the held-back change goes out afterwards', () => {
    vi.useFakeTimers();
    try {
      start(A, `${root}/shop`);
      const spy = vi.spyOn(t.ctx.kv, 'set');
      // only this service's keys (Sessions saves its own views now and then)
      const set = { toHaveBeenCalledTimes: (n: number) => expect(spy.mock.calls.filter((c) => c[0] === KV_LAST || c[0] === KV_TYPED)).toHaveLength(n) };
      lu.note(A); // writes the state and the typed list
      set.toHaveBeenCalledTimes(2);
      clock += 3_000; lu.note(A); clock += 3_000; lu.note(A);
      set.toHaveBeenCalledTimes(2); // memory is current, the store waits
      expect(lu.get().overall?.at).toBe(1_006_000);
      clock += WRITE_GAP_MS; vi.advanceTimersByTime(WRITE_GAP_MS);
      set.toHaveBeenCalledTimes(4);
      clock += WRITE_GAP_MS + 1; lu.note(A);
      set.toHaveBeenCalledTimes(6);
    } finally { vi.useRealTimers(); }
  });

  it('keeps the newest 1000 typed-in ids', () => {
    for (let i = 0; i < MAX_TYPED + 5; i++) {
      const id = `s${i}`;
      start(id, `${root}/shop`);
      lu.note(id); clock += WRITE_GAP_MS;
    }
    const ids = lu.typedIds();
    expect(ids).toHaveLength(MAX_TYPED);
    expect(ids[ids.length - 1]).toBe(`s${MAX_TYPED + 4}`);
    expect(ids).not.toContain('s0');
  });

  it('ignores the test project, sessions on another box and sessions it does not know', () => {
    fs.mkdirSync('/srv/www', { recursive: true });
    start(A, `${TEST_FOLDER}/e2e-sub`);
    start(B, `${root}/shop`, 'lab');
    lu.note(A); lu.note(B); lu.note('no-such-session');
    expect(lu.get()).toEqual({ byProject: {} });
    expect(lu.typedIds()).toEqual([]);
  });

  it('close() sends out a write that was held back', () => {
    start(A, `${root}/shop`);
    lu.note(A); // written now
    clock += 3_000; lu.note(A); // held back: the store still has the first time
    expect(kvLast().overall).toMatchObject({ at: 1_000_000 });
    lu.close();
    expect(kvLast().overall).toMatchObject({ at: 1_003_000 });
  });

  it('follows a session that carries on under a new id (/clear)', () => {
    start(A, `${root}/shop`);
    lu.note(A);
    lu.rebind(A, B);
    expect(lu.get().overall?.sessionId).toBe(B);
    expect(lu.get().byProject.shop?.sessionId).toBe(B);
    expect(lu.typedIds()).toEqual([B]);
  });

  it('hears the rebind broadcast once started', () => {
    start(A, `${root}/shop`);
    lu.start();
    lu.note(A);
    t.ctx.bus.broadcast({ t: 'rebind', from: A, to: B, tmux: 'cw-shop-1' });
    expect(lu.get().overall?.sessionId).toBe(B);
  });
});

describe('what counts as typing', () => {
  it('real typing counts; an automatic send (Handoff, Error cleanup) does not', () => {
    start(A, `${root}/shop`); start(B, `${root}/blog`);
    lu.start();
    noteTyped(A);
    expect(lu.get().overall?.sessionId).toBe(A);
    noteTyped(B, Date.now(), { auto: true });
    expect(lu.get().overall?.sessionId).toBe(A);
    expect(lu.get().byProject.blog).toBeUndefined();
  });

  it('the sign-in session is never recorded as typed in, even when keys go into it', () => {
    start(A, '/data');
    t.ctx.sessions.setName(A, `${SIGNIN_PREFIX}Main`);
    lu.start();
    noteTyped(A);
    lu.note(A);
    expect(lu.get()).toEqual({ byProject: {} });
    expect(lu.typedIds()).toEqual([]);
  });

  it('Up next sends through sendText, which never calls noteTyped (nothing listens for it)', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/services/upNext.ts'), 'utf8');
    expect(src).not.toMatch(/noteTyped\(/);
  });
});

describe('which session Continue last picks', () => {
  it('the recorded one, overall and per project', async () => {
    start(A, `${root}/shop`); start(B, `${root}/blog`);
    past(A, `${root}/shop`, 10); past(B, `${root}/blog`, 20); past(C, `${root}/shop`, 30);
    lu.note(B); clock += 60_000; lu.note(A);
    expect((await lu.resolve())?.id).toBe(A); // not C, the newest conversation
    expect((await lu.resolve('blog'))?.id).toBe(B);
    expect((await lu.resolve('shop'))?.id).toBe(A);
  });

  it('skips a hidden session and a hidden folder, falling back to the next one he typed in', async () => {
    start(A, `${root}/shop`); start(B, `${root}/blog`);
    past(A, `${root}/shop`, 10); past(B, `${root}/blog`, 20); past(C, `${root}/shop`, 30);
    lu.note(A); clock += 60_000; lu.note(B); // B is the last
    t.ctx.sessions.setHidden(B, true);
    expect((await lu.resolve())?.id).toBe(A);
    t.ctx.sessions.setHidden(B, false);
    t.ctx.sessions.setFolderHidden(`${root}/blog`, false, true);
    expect((await lu.resolve())?.id).toBe(A);
    expect((await lu.resolve('blog'))).toBeNull();
  });

  it('when the recorded conversation is gone, takes the newest he typed in', async () => {
    start(A, `${root}/shop`); start(B, `${root}/shop`);
    past(A, `${root}/shop`, 10); past(C, `${root}/shop`, 30);
    lu.note(A); clock += 60_000; lu.note(B); // B has no transcript
    past(D, `${root}/shop`, 40); // newest of all, nobody typed in it
    expect((await lu.resolve())?.id).toBe(A);
  });

  // The assistant's desks are the profile's own (none in the clean edition).
  const desks = profile().automaticFolders;
  const deskPrefix = profile().automaticSessionPrefix;
  it.runIf(desks.length > 0 && deskPrefix !== '')('with nothing typed in at all, the newest that is not hidden, a test, an assistant desk or a workflow helper', async () => {
    past(A, `${root}/shop`, 10);
    past(B, `${root}/shop`, 50); t.ctx.sessions.setHidden(B, true);
    past(C, `${TEST_FOLDER}/e2e-sub`, 45);
    past(D, `${desks[desks.length - 1]}/desk-a`, 40);
    past(MAIL, `${root}/shop/.claude/worktrees/wf-1`, 35);
    const named = '66666666-6666-4666-8666-666666666666';
    past(named, `${root}/blog`, 30); t.ctx.sessions.setName(named, `${deskPrefix}desk-b`);
    expect((await lu.resolve())?.id).toBe(A);
    expect((await lu.resolve('blog'))).toBeNull();
  });

  it('never picks a sign-in session: not as the recorded one, a typed one or the newest', async () => {
    past(A, `${root}/shop`, 10);
    past(B, `${root}/shop`, 50); t.ctx.sessions.setName(B, `${SIGNIN_PREFIX}claude2`);
    // an old record from before the rule, and a typed id, both pointing at the sign-in session
    t.ctx.kv.set(KV_LAST, { overall: { sessionId: B, cwd: `${root}/shop`, at: 5 }, byProject: { shop: { sessionId: B, cwd: `${root}/shop`, at: 5 } } });
    t.ctx.kv.set(KV_TYPED, [B]);
    lu.close();
    lu = new LastUsed(t.ctx, () => clock);
    expect((await lu.resolve())?.id).toBe(A);
    expect((await lu.resolve('shop'))?.id).toBe(A);
    expect((await lu.resolveAll()).overall?.id).toBe(A);
  });

  it('resolveAll gives, in one pass, what resolve gives for every project and overall', async () => {
    start(A, `${root}/shop`); start(B, `${root}/blog`);
    past(A, `${root}/shop`, 10); past(B, `${root}/blog`, 20); past(C, `${root}/shop`, 30); past(D, `${root}/zed`, 5);
    lu.note(B); clock += 60_000; lu.note(A);
    const spy = vi.spyOn(historyIndex(t.ctx), 'list');
    const all = await lu.resolveAll();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(all.overall?.id).toBe(A);
    expect(Object.keys(all.byProject).sort()).toEqual(['blog', 'shop', 'zed']);
    for (const name of ['blog', 'shop', 'zed']) expect(all.byProject[name]?.id).toBe((await lu.resolve(name))?.id);
    expect(all.byProject.shop?.id).toBe(A); // the recorded one, not C
    expect(all.byProject.zed?.id).toBe(D); // nothing typed in: the newest there
  });

  it('is null when there is nothing at all', async () => {
    expect(await lu.resolve()).toBeNull();
  });

  it.runIf(desks.length > 0)('knows the assistant desk folders', () => {
    for (const d of desks) {
      expect(isAutomaticFolder(d)).toBe(true);
      expect(isAutomaticFolder(`${d}/desk-b`)).toBe(true);
      expect(isAutomaticFolder(`${d}-other`)).toBe(false);
    }
  });
  it('knows workflow helpers\' folders', () => {
    expect(isAutomaticFolder('/srv/www/notes/.claude/worktrees/wf-abc')).toBe(true);
    expect(isAutomaticFolder('/srv/www/notes')).toBe(false);
  });
});

describe('GET /api/sessions/last-used', () => {
  let app: FastifyInstance;
  beforeEach(async () => { app = await buildApp(t.ctx, [lastUsedRoutes]); });
  afterEach(async () => { await app.close(); });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });

  it('answers with a past-sessions row, or null', async () => {
    start(A, `${root}/shop`); past(A, `${root}/shop`, 10); past(C, `${root}/shop`, 30);
    const { lastUsed } = await import('../src/services/lastUsed.js');
    expect((await get('/api/sessions/last-used?project=blog')).json()).toEqual({ session: null });
    lastUsed(t.ctx).note(A);
    const r = (await get('/api/sessions/last-used')).json();
    expect(r.session).toMatchObject({ id: A, cwd: `${root}/shop`, project: 'shop' });
    expect((await get('/api/sessions/last-used?project=blog')).json()).toEqual({ session: null });
    expect((await get('/api/sessions/last-used?project=shop')).json().session.id).toBe(A);
    lastUsed(t.ctx).close();
  });

  it('?all=1 answers for every project and overall in one go; the single form still works', async () => {
    const { lastUsed } = await import('../src/services/lastUsed.js');
    start(A, `${root}/shop`); start(B, `${root}/blog`);
    past(A, `${root}/shop`, 10); past(B, `${root}/blog`, 20); past(C, `${root}/shop`, 30);
    lastUsed(t.ctx).note(A);
    const r = (await get('/api/sessions/last-used?all=1')).json();
    expect(r.overall.id).toBe(A);
    expect(r.byProject.shop.id).toBe(A);
    expect(r.byProject.blog.id).toBe(B);
    expect((await get('/api/sessions/last-used?project=blog')).json().session.id).toBe(B);
    lastUsed(t.ctx).close();
  });
});
