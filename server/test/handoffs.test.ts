import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import handoffRoutes, { HANDOFF_SHOW_BYTES, HANDOFF_WATCH_MS, checkHandoffs, handoffPathFor, handoffTitle, handoffWrittenAt, readHandoffs } from '../src/routes/handoffs.js';
import askClaudeRoutes from '../src/routes/askClaude.js';
import { MAX_WAITING, askClaude } from '../src/services/askClaude.js';
import { DIDNT_SEND, MAX_WAITING as MAX_JOBS, handoffHold, upNext, type UpNext, type UpNextJob } from '../src/services/upNext.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Home › From handoff lists the handoff files sessions wrote (the Conversation window's Handoff button): a project's
// .codeworks folder, and a folder session's own folder, newest first.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-handoffs-'));
const root = path.join(tmp, 'root');
const proj = path.join(root, 'shop');
const state = path.join(tmp, 'state', 'abcd1234');
const write = (file: string, text: string, ageMin: number) => { fs.writeFileSync(file, text); const t = Date.now() / 1000 - ageMin * 60; fs.utimesSync(file, t, t); };

beforeAll(() => {
  fs.mkdirSync(path.join(proj, '.codeworks'), { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  write(path.join(proj, '.codeworks', 'handoff-2026-10-12-1405.md'), '\n# Handoff: invoice export\n\nmore', 30);
  write(path.join(proj, '.codeworks', 'handoff-2026-10-11-0900.md'), 'First line title\nrest', 60 * 24);
  write(path.join(proj, '.codeworks', 'task-1234.md'), '- [ ] not a handoff', 1);
  write(path.join(state, 'handoff-2026-10-12-2200.md'), '## Folder work handoff', 5);
  fs.symlinkSync(path.join(proj, '.codeworks', 'handoff-2026-10-12-1405.md'), path.join(state, 'handoff-link.md'));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('handoff files', () => {
  it('title: the first heading, else the first line', () => {
    expect(handoffTitle('\n# Handoff: invoice export\n## Next')).toBe('Handoff: invoice export');
    expect(handoffTitle('plain first line\nsecond')).toBe('plain first line');
    expect(handoffTitle('')).toBe('');
  });
  it('lists only handoff-*.md files in that folder, never one through a link', () => {
    const list = readHandoffs(state, '/home/owner/wip');
    expect(list.map((h) => path.basename(h.path))).toEqual(['handoff-2026-10-12-2200.md']);
    expect(list[0]).toMatchObject({ folder: '/home/owner/wip', title: 'Folder work handoff' });
    expect(readHandoffs(path.join(tmp, 'missing'), '/x')).toEqual([]);
  });
});

describe('GET /api/handoffs', () => {
  let t: TestCtx; let app: FastifyInstance;
  beforeAll(async () => {
    t = makeCtx([root]);
    // A folder session whose own folder holds a handoff (sessions.ts folderSessionDir reads its launch).
    const view = { id: 'abcd1234-0000', cwd: '/home/owner/wip', lastEventAt: 1, launch: { kind: 'folder', stateDir: state } };
    Object.assign(t.ctx.sessions, { list: () => [view] });
    app = await buildApp(t.ctx, [handoffRoutes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });

  it('gives project and folder-session handoffs, newest first, with where a new session should start', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/handoffs', headers: { cookie: t.cookie } });
    expect(r.statusCode, r.body).toBe(200);
    const list = (r.json() as { handoffs: Array<{ path: string; folder: string; project?: string; title: string }> }).handoffs;
    expect(list.map((h) => path.basename(h.path))).toEqual(['handoff-2026-10-12-2200.md', 'handoff-2026-10-12-1405.md', 'handoff-2026-10-11-0900.md']);
    expect(list[0]).toMatchObject({ folder: '/home/owner/wip', title: 'Folder work handoff' });
    expect(list[1]).toMatchObject({ folder: proj, project: 'shop', title: 'Handoff: invoice export' });
    expect(list[2].title).toBe('First line title');
  });
  it('needs a login', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/handoffs' })).statusCode).toBe(401);
  });
});

/* ---------------- Handoff in one flow ---------------- */

describe('the handoff file a session is asked for', () => {
  it('goes beside its step checklist, under the name the button gave it', () => {
    const v = { taskFile: '/srv/www/shop/.codeworks/task-abcd1234.md' };
    expect(handoffPathFor(v, 'handoff-2026-10-13-0912.md')).toBe('/srv/www/shop/.codeworks/handoff-2026-10-13-0912.md');
    expect(handoffPathFor({ taskFile: '/s/folder-sessions/ab12/task.md' }, 'handoff-x.md')).toBe('/s/folder-sessions/ab12/handoff-x.md');
    for (const bad of ['../handoff-x.md', 'a/handoff-x.md', 'notes.md', 'handoff-x.txt', '', 5, undefined]) expect(handoffPathFor(v, bad), String(bad)).toBeNull();
    expect(handoffPathFor({}, 'handoff-x.md')).toBeNull();
    expect(handoffPathFor({ taskFile: 'rel/task.md' }, 'handoff-x.md')).toBeNull();
  });

  it('counts as written once it is a plain, non-empty file changed since the request', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'written-'));
    const f = path.join(dir, 'handoff-2026-10-13-0912.md');
    const asked = Date.now();
    expect(handoffWrittenAt(f, asked)).toBeNull(); // not there yet
    fs.writeFileSync(f, '');
    expect(handoffWrittenAt(f, asked)).toBeNull(); // still empty
    write(f, '# Handoff', 60); // an hour old: an earlier file of the same name
    expect(handoffWrittenAt(f, asked)).toBeNull();
    fs.writeFileSync(f, '# Handoff');
    expect(handoffWrittenAt(f, asked)).toBeGreaterThan(asked - 5000);
    const link = path.join(dir, 'handoff-link.md');
    fs.symlinkSync(f, link);
    expect(handoffWrittenAt(link, asked)).toBeNull();
  });
});

describe('Handoff in one flow: the routes', () => {
  let t: TestCtx; let app: FastifyInstance; let base: string;
  const headers = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object, headers: headers() });
  const get = (url: string) => app.inject({ method: 'GET', url, headers: headers() });
  let n = 0;
  /** A CodeWorks-started session in its own project folder (its checklist in <cwd>/.codeworks), in pane cw-demo-<n>. */
  const session = (extra: Record<string, unknown> = {}) => {
    const id = crypto.randomUUID();
    const cwd = fs.mkdtempSync(path.join(base, 'proj-'));
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
    const v = t.ctx.sessions.get(id)!;
    Object.assign(v, { taskFile: path.join(cwd, '.codeworks', `task-${id.slice(0, 8)}.md`), tmux: `cw-demo-${++n}`, ...extra });
    return v;
  };
  let u: UpNext;
  beforeAll(async () => {
    t = makeCtx();
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-flow-')));
    // This ctx's Up next (the one the route uses), its lists in a folder of this test's own.
    const lists = path.join(base, 'up-next');
    fs.mkdirSync(lists, { mode: 0o700 });
    u = upNext(t.ctx, { dir: lists });
    app = await buildApp(t.ctx, [handoffRoutes, askClaudeRoutes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(base, { recursive: true, force: true }); });

  it('Handoff remembers the file it asked for, and the watch marks it once written', async () => {
    const v = session();
    const r = await post(`/api/sessions/${v.id}/handoff`, { file: 'handoff-2026-10-13-0912.md' });
    expect(r.statusCode, r.body).toBe(200);
    const file = path.join(v.cwd, '.codeworks', 'handoff-2026-10-13-0912.md');
    expect(t.ctx.sessions.get(v.id)!.handoff).toEqual({ file, askedAt: expect.any(Number), mode: 'new' });
    expect(checkHandoffs(t.ctx)).toBe(0); // not written yet
    expect(t.ctx.sessions.get(v.id)!.handoff!.writtenAt).toBeUndefined();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '# Handoff: invoice export\n');
    expect(checkHandoffs(t.ctx)).toBe(1);
    expect(t.ctx.sessions.get(v.id)!.handoff!.writtenAt).toEqual(expect.any(Number));
    expect(checkHandoffs(t.ctx)).toBe(0); // marked once
  });

  it('Handoff remembers which way it goes: fresh (clear this session) or new (the default); anything else is refused', async () => {
    const v = session();
    expect((await post(`/api/sessions/${v.id}/handoff`, { file: 'handoff-a.md', mode: 'fresh' })).statusCode).toBe(200);
    expect(t.ctx.sessions.get(v.id)!.handoff).toMatchObject({ mode: 'fresh' });
    expect((await post(`/api/sessions/${v.id}/handoff`, { file: 'handoff-a.md', mode: 'new' })).statusCode).toBe(200);
    expect(t.ctx.sessions.get(v.id)!.handoff).toMatchObject({ mode: 'new' });
    expect((await post(`/api/sessions/${v.id}/handoff`, { file: 'handoff-a.md' })).statusCode).toBe(200);
    expect(t.ctx.sessions.get(v.id)!.handoff).toMatchObject({ mode: 'new' }); // a caller from before modes
    expect((await post(`/api/sessions/${v.id}/handoff`, { file: 'handoff-a.md', mode: 'later' })).statusCode).toBe(400);
    const noPane = session({ tmux: undefined });
    expect((await post(`/api/sessions/${noPane.id}/handoff`, { file: 'handoff-a.md', mode: 'fresh' })).statusCode).toBe(409);
  });

  it("a fresh handoff that went through holds none of the session's Up next jobs; one still on its way does", () => {
    const now = Date.now();
    const base = { file: '/f/handoff-a.md', askedAt: now - 60_000, writtenAt: now - 30_000, mode: 'fresh' as const };
    expect(handoffHold(base, now)).toBe('written');
    expect(handoffHold({ ...base, fresh: { state: 'done', at: now } }, now)).toBeNull();
    expect(handoffHold({ ...base, next: 'S2', fresh: { state: 'done', at: now } }, now)).toBeNull();
    expect(handoffHold({ ...base, next: 'S2' }, now)).toBe('continued');
    // A fresh handoff that failed (the owner carried on there, say) holds nothing: he is working in that session.
    expect(handoffHold({ ...base, fresh: { state: 'failed', at: now, why: 'you carried on' } }, now)).toBeNull();
    // …until he starts a new session from the file after all.
    expect(handoffHold({ ...base, next: 'S2', fresh: { state: 'failed', at: now } }, now)).toBe('continued');
    expect(handoffHold({ ...base, fresh: { state: 'waiting', at: now, waiting: 'draft' } }, now)).toBe('written');
  });

  it('a Handoff whose request never went is forgotten again, and only that very one', async () => {
    const del = (url: string) => app.inject({ method: 'DELETE', url, headers: headers() });
    const v = session();
    const r = await post(`/api/sessions/${v.id}/handoff`, { file: 'handoff-2026-10-18-1200.md', mode: 'fresh' });
    const askedAt = (r.json() as { handoff: { askedAt: number } }).handoff.askedAt;
    // A different time (a newer request, or an older one) leaves it alone, and so does another file's name.
    expect((await del(`/api/sessions/${v.id}/handoff?askedAt=${askedAt - 1}`)).json()).toEqual({ cleared: false });
    expect((await del(`/api/sessions/${v.id}/handoff?askedAt=${askedAt}&file=handoff-other.md`)).json()).toEqual({ cleared: false });
    expect(t.ctx.sessions.get(v.id)!.handoff).toBeDefined();
    expect((await del(`/api/sessions/${v.id}/handoff?askedAt=${askedAt}&file=handoff-2026-10-18-1200.md`)).json()).toEqual({ cleared: true });
    expect(t.ctx.sessions.get(v.id)!.handoff).toBeUndefined();
    expect((await del(`/api/sessions/${v.id}/handoff?askedAt=${askedAt}`)).json()).toEqual({ cleared: false }); // nothing left
    // Written (Claude did get the request), or carried on: kept.
    t.ctx.sessions.setHandoff(v.id, { file: '/x/handoff-a.md', askedAt: 5, writtenAt: 6, mode: 'fresh' });
    expect((await del(`/api/sessions/${v.id}/handoff?askedAt=5`)).json()).toEqual({ cleared: false });
    t.ctx.sessions.setHandoff(v.id, { file: '/x/handoff-a.md', askedAt: 5, next: 'S2' });
    expect((await del(`/api/sessions/${v.id}/handoff?askedAt=5`)).json()).toEqual({ cleared: false });
    expect(t.ctx.sessions.get(v.id)!.handoff).toBeDefined();
    expect((await del(`/api/sessions/${v.id}/handoff`)).statusCode).toBe(400);
    expect((await del(`/api/sessions/nope/handoff?askedAt=5`)).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `/api/sessions/${v.id}/handoff?askedAt=5`, headers: { cookie: t.cookie } })).statusCode).toBe(403); // no CSRF token
  });

  it('stops watching a day after the request', () => {
    const v = session();
    const file = path.join(v.cwd, 'handoff-late.md');
    t.ctx.sessions.setHandoff(v.id, { file, askedAt: Date.now() - HANDOFF_WATCH_MS - 1000 });
    fs.writeFileSync(file, '# late');
    checkHandoffs(t.ctx);
    expect(t.ctx.sessions.get(v.id)!.handoff!.writtenAt).toBeUndefined();
  });

  it('refuses a name that is no handoff file, a session without a checklist, and one on another box', async () => {
    const v = session();
    expect((await post(`/api/sessions/${v.id}/handoff`, { file: '../../etc/handoff-x.md' })).statusCode).toBe(400);
    expect((await post(`/api/sessions/${v.id}/handoff`, { file: 'notes.md' })).statusCode).toBe(400);
    const outside = session({ taskFile: undefined });
    const r = await post(`/api/sessions/${outside.id}/handoff`, { file: 'handoff-x.md' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/no step checklist/);
    const onBox = session({ host: 'gpu1' });
    expect((await post(`/api/sessions/${onBox.id}/handoff`, { file: 'handoff-x.md' })).statusCode).toBe(409);
    expect((await post('/api/sessions/nope/handoff', { file: 'handoff-x.md' })).statusCode).toBe(404);
    expect(t.ctx.sessions.get(v.id)!.handoff).toBeUndefined();
  });

  it('a new session carrying on moves the open Ask AI questions across, and is remembered', async () => {
    const old = session();
    await post(`/api/sessions/${old.id}/handoff`, { file: 'handoff-2026-10-13-1000.md' });
    const ask = askClaude(t.ctx);
    const q1 = ask.add(old, 'Why is the build slow?');
    const q2 = ask.add(old, 'Which port does preview use?');
    const q3 = ask.add(old, 'Done one?');
    ask.answer(old.id, q3.id, 'Yes.');
    ask.helper(old.id, q2.id);
    const fresh = session();
    const r = await post(`/api/sessions/${old.id}/handoff/continued`, { to: fresh.id });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ moved: 2, left: 0, jobs: { moved: 0, left: 0 } });
    expect(t.ctx.sessions.get(old.id)!.handoff!.next).toBe(fresh.id);
    // The answered one stays behind; the open one and the one a helper had are open in the new list, with their words.
    expect(ask.list(old).list!.map((q) => [q.id, q.status])).toEqual([[q3.id, 'answered']]);
    const moved = ask.list(fresh).list!;
    expect(moved.map((q) => [q.id, q.text, q.status, q.askedAt])).toEqual([
      ['q1', 'Why is the build slow?', 'open', q1.askedAt], ['q2', 'Which port does preview use?', 'open', q2.askedAt],
    ]);
    expect(moved[1].helperAt).toBeUndefined();
    expect(moved[0].handedAt).toBeUndefined();
    const kinds = (id: string) => t.ctx.events.query({ session: id, limit: 100 }).map((e) => e.kind);
    expect(kinds(old.id)).toContain('ask_claude_moved');
    expect(kinds(fresh.id).filter((k) => k === 'ask_claude_added')).toHaveLength(2);
  });

  it("a new session carrying on takes the old one's Up next jobs still to go, in order; a failed one stays failed, so the ones behind it wait", async () => {
    const old = session();
    await post(`/api/sessions/${old.id}/handoff`, { file: 'handoff-2026-10-13-1300.md' });
    const later = Date.now() + 3600_000;
    const job = (id: string, text: string, extra: Partial<UpNextJob> = {}): UpNextJob => ({ id, text, addedAt: Date.now() - 60_000, status: 'waiting', paused: false, ...extra });
    fs.writeFileSync(u.fileOf(old)!, JSON.stringify({ v: 1, next: 6, jobs: [
      job('j1', 'Already sent', { status: 'sent', sentAt: Date.now() - 30_000 }),
      job('j2', 'Run the tests'),
      job('j3', 'Held back', { paused: true }),
      job('j4', 'At four', { wait: { kind: 'time', at: later } }),
      job('j5', 'Stuck in the input line', { status: 'failed', error: DIDNT_SEND }),
    ] }), { mode: 0o600 });
    const fresh = session();
    const r = await post(`/api/sessions/${old.id}/handoff/continued`, { to: fresh.id });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ moved: 0, left: 0, jobs: { moved: 4, left: 0 } });
    // The sent one stays behind; the rest wait in the new session's list, in their order.
    expect(u.list(old).list!.map((j) => [j.id, j.status])).toEqual([['j1', 'sent']]);
    expect(u.list(fresh).list!.map((j) => [j.text, j.status, j.paused, j.wait, j.error])).toEqual([
      ['Run the tests', 'waiting', false, undefined, undefined],
      ['Held back', 'waiting', true, undefined, undefined],
      ['At four', 'waiting', false, { kind: 'time', at: later }, undefined],
      ['Stuck in the input line', 'failed', false, undefined, `Moved here by the handoff. In the session it came from: ${DIDNT_SEND}`],
    ]);
    // Failed, not a paused waiting job: nothing in the new list goes until the owner has looked at it (Try again or Delete).
    expect(u.list(fresh).hold).toMatchObject({ code: 'failed' });
  });

  it("Up next jobs move only as many as the new list has room for; the rest stay with the old session", async () => {
    const old = session(), fresh = session();
    await post(`/api/sessions/${old.id}/handoff`, { file: 'handoff-2026-10-13-1400.md' });
    for (let i = 0; i < 3; i++) u.add(old, { text: `Old job ${i}` });
    for (let i = 0; i < MAX_JOBS - 1; i++) u.add(fresh, { text: `New job ${i}` });
    const r = await post(`/api/sessions/${old.id}/handoff/continued`, { to: fresh.id });
    // The answer names the limit as why they stayed (New session says so), and nothing else.
    expect(r.json().jobs).toEqual({ moved: 1, left: 2, full: 2 });
    expect(u.list(old).list!.map((j) => j.text)).toEqual(['Old job 1', 'Old job 2']);
    expect(u.list(fresh).list!.at(-1)!.text).toBe('Old job 0');
  });

  it("Up next jobs that couldn't be saved in the new list stay, and the answer says that, not the limit", async () => {
    const old = session(), fresh = session();
    await post(`/api/sessions/${old.id}/handoff`, { file: 'handoff-2026-10-13-1410.md' });
    for (let i = 0; i < 3; i++) u.add(old, { text: `Old job ${i}` });
    const add = u.add.bind(u);
    let calls = 0;
    // The first job goes in; the second can't be saved (and the move stops there, as the new list can't take more).
    const spy = vi.spyOn(u, 'add').mockImplementation((v, body) => { if (v.id === fresh.id && ++calls > 1) throw new Error('EIO: disk full'); return add(v, body); });
    try {
      const r = await post(`/api/sessions/${old.id}/handoff/continued`, { to: fresh.id });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().jobs).toEqual({ moved: 1, left: 2, unsaved: 2 });
    } finally { spy.mockRestore(); }
    expect(u.list(old).list!.map((j) => j.text)).toEqual(['Old job 1', 'Old job 2']);
  });

  it('an Up next job that began to go in the old session as the others moved is named as such', async () => {
    const old = session(), fresh = session();
    await post(`/api/sessions/${old.id}/handoff`, { file: 'handoff-2026-10-13-1420.md' });
    const a = u.add(old, { text: 'First' }); u.add(old, { text: 'Second' });
    const remove = u.remove.bind(u);
    // As the first is taken off the old list, the old session sends it: it is no longer a job still to go there.
    const spy = vi.spyOn(u, 'remove').mockImplementation((v, jid) => {
      if (v.id === old.id && jid === a.id) {
        const file = u.fileOf(old)!;
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const j of data.jobs) if (j.id === a.id) Object.assign(j, { status: 'sent', sentAt: Date.now() });
        fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
        throw new Error('That job has already been sent.');
      }
      return remove(v, jid);
    });
    try {
      const r = await post(`/api/sessions/${old.id}/handoff/continued`, { to: fresh.id });
      expect(r.json().jobs).toEqual({ moved: 1, left: 1, began: 1 });
    } finally { spy.mockRestore(); }
    expect(u.list(fresh).list!.map((j) => j.text)).toEqual(['Second']);
  });

  it("when the Up next move fails as a whole, the answer says so (not zeros); the questions still move", async () => {
    const old = session(), fresh = session();
    await post(`/api/sessions/${old.id}/handoff`, { file: 'handoff-2026-10-13-1430.md' });
    u.add(old, { text: 'Old job' }); u.add(old, { text: 'Another' });
    askClaude(t.ctx).add(old, 'Still open?');
    const list = u.list.bind(u);
    const spy = vi.spyOn(u, 'list').mockImplementation((v) => { if (v.id === fresh.id) throw new Error('EACCES'); return list(v); });
    try {
      const r = await post(`/api/sessions/${old.id}/handoff/continued`, { to: fresh.id });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json()).toEqual({ moved: 1, left: 0, jobs: { moved: 0, left: 2, error: "The Up next jobs couldn't be moved; they stayed with the old session." } });
    } finally { spy.mockRestore(); }
    expect(u.list(old).list!.map((j) => j.text)).toEqual(['Old job', 'Another']);
    expect(t.ctx.sessions.get(old.id)!.handoff!.next).toBe(fresh.id);
  });

  it('a new session on another box takes nothing over, and the answer says it runs elsewhere', async () => {
    const old = session(), onBox = session({ host: 'gpu1' });
    await post(`/api/sessions/${old.id}/handoff`, { file: 'handoff-2026-10-13-1440.md' });
    u.add(old, { text: 'Old job' });
    askClaude(t.ctx).add(old, 'Still open?');
    const r = await post(`/api/sessions/${old.id}/handoff/continued`, { to: onBox.id });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ moved: 0, left: 0, jobs: { moved: 0, left: 0 }, elsewhere: true });
    expect(u.list(old).list!.map((j) => j.text)).toEqual(['Old job']);
    expect(askClaude(t.ctx).list(old).list!.map((q) => q.status)).toEqual(['open']);
  });

  it('moves only as many as the new list has room for', () => {
    const old = session(), fresh = session();
    const ask = askClaude(t.ctx);
    for (let i = 0; i < 3; i++) ask.add(old, `Old question ${i}?`);
    for (let i = 0; i < MAX_WAITING - 1; i++) ask.add(fresh, `New question ${i}?`);
    expect(ask.moveOpen(old, fresh)).toEqual({ moved: 1, left: 2 });
    expect(ask.list(old).list!.map((q) => q.text)).toEqual(['Old question 1?', 'Old question 2?']);
    expect(ask.moveOpen(old, fresh)).toEqual({ moved: 0, left: 2 });
  });

  it('carrying on is refused for an unknown new session, itself, or a session never asked for a handoff', async () => {
    const old = session(), fresh = session();
    expect((await post(`/api/sessions/${old.id}/handoff/continued`, { to: 'nope' })).statusCode).toBe(400);
    expect((await post(`/api/sessions/${old.id}/handoff/continued`, { to: fresh.id })).statusCode).toBe(409);
    await post(`/api/sessions/${old.id}/handoff`, { file: 'handoff-x.md' });
    expect((await post(`/api/sessions/${old.id}/handoff/continued`, { to: old.id })).statusCode).toBe(400);
    expect(t.ctx.sessions.get(old.id)!.handoff!.next).toBeUndefined();
  });

  it('From handoff names the session each file was asked of', async () => {
    const roots = path.join(base, 'roots');
    const proj2 = path.join(roots, 'shop');
    fs.mkdirSync(path.join(proj2, '.codeworks'), { recursive: true });
    t.ctx.settings.update({ projectRoots: [roots] });
    const v = session();
    Object.assign(v, { cwd: proj2, taskFile: path.join(proj2, '.codeworks', 'task-abcd1234.md') });
    await post(`/api/sessions/${v.id}/handoff`, { file: 'handoff-2026-10-13-1100.md' });
    fs.writeFileSync(path.join(proj2, '.codeworks', 'handoff-2026-10-13-1100.md'), '# Asked');
    fs.writeFileSync(path.join(proj2, '.codeworks', 'handoff-2026-10-12-0800.md'), '# Typed by hand');
    const list = (await get('/api/handoffs')).json().handoffs as Array<{ path: string; from?: string }>;
    expect(list.find((h) => h.path.endsWith('1100.md'))?.from).toBe(v.id);
    expect(list.find((h) => h.path.endsWith('0800.md'))?.from).toBeUndefined();
  });

  it('Show reads a listed handoff or one CodeWorks asked for, and nothing else', async () => {
    const v = session();
    const sub = path.join(v.cwd, 'sub', '.codeworks');
    fs.mkdirSync(sub, { recursive: true });
    Object.assign(v, { taskFile: path.join(sub, 'task-abcd1234.md') }); // a subfolder: From handoff doesn't list it
    await post(`/api/sessions/${v.id}/handoff`, { file: 'handoff-2026-10-13-1200.md' });
    const file = path.join(sub, 'handoff-2026-10-13-1200.md');
    fs.writeFileSync(file, '# Handoff\n\nNext steps…');
    const r = await get(`/api/handoffs/file?path=${encodeURIComponent(file)}`);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ path: file, text: '# Handoff\n\nNext steps…', truncated: false });
    // Not a handoff CodeWorks knows of, not a handoff file at all, or a relative path.
    const stray = path.join(v.cwd, 'handoff-stray.md');
    fs.writeFileSync(stray, 'x');
    expect((await get(`/api/handoffs/file?path=${encodeURIComponent(stray)}`)).statusCode).toBe(404);
    expect((await get(`/api/handoffs/file?path=${encodeURIComponent('/etc/passwd')}`)).statusCode).toBe(400);
    expect((await get('/api/handoffs/file?path=handoff-x.md')).statusCode).toBe(400);
    // The file the request named, replaced by a link: never followed.
    fs.rmSync(file); fs.symlinkSync('/etc/hostname', file);
    expect((await get(`/api/handoffs/file?path=${encodeURIComponent(file)}`)).statusCode).toBe(404);
    // A long one is cut.
    fs.rmSync(file); fs.writeFileSync(file, 'a'.repeat(HANDOFF_SHOW_BYTES + 10));
    const long = (await get(`/api/handoffs/file?path=${encodeURIComponent(file)}`)).json();
    expect(long.truncated).toBe(true);
    expect(long.text).toHaveLength(HANDOFF_SHOW_BYTES);
    expect((await app.inject({ method: 'GET', url: `/api/handoffs/file?path=${encodeURIComponent(file)}` })).statusCode).toBe(401);
  });
});

/* ---------------- second names ---------------- */

describe('a handoff with a second name (a hard link)', () => {
  // Help (handoff.md): a handoff with a second name isn't listed, and Show won't read it. No real path says where its other
  // name is, so it could be a file of any folder.
  let t: TestCtx; let app: FastifyInstance; let r0: string;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
  const put = (f: string, text: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  beforeAll(async () => {
    r0 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-hl-')));
    const root2 = path.join(r0, 'root');
    const elsewhere = path.join(r0, 'elsewhere', 'handoff-2026-10-13-0901.md');
    put(elsewhere, '# Hard-linked handoff');
    fs.mkdirSync(path.join(root2, 'beta', '.codeworks'), { recursive: true });
    fs.linkSync(elsewhere, path.join(root2, 'beta', '.codeworks', 'handoff-2026-10-13-0901.md'));
    put(path.join(root2, 'gamma', '.codeworks', 'handoff-2026-10-13-0903.md'), '# Fine handoff');
    t = makeCtx([root2]);
    Object.assign(t.ctx.sessions, { list: () => [] });
    app = await buildApp(t.ctx, [handoffRoutes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(r0, { recursive: true, force: true }); });

  it('is never listed in From handoff, and Show answers that it is not there', async () => {
    const r = await get('/api/handoffs');
    expect(r.statusCode, r.body).toBe(200);
    expect((r.json().handoffs as Array<{ title: string }>).map((h) => h.title)).toEqual(['Fine handoff']);
    const root2 = path.join(r0, 'root');
    expect((await get(`/api/handoffs/file?path=${encodeURIComponent(path.join(root2, 'beta', '.codeworks', 'handoff-2026-10-13-0901.md'))}`)).statusCode).toBe(404);
    const fine = await get(`/api/handoffs/file?path=${encodeURIComponent(path.join(root2, 'gamma', '.codeworks', 'handoff-2026-10-13-0903.md'))}`);
    expect(fine.statusCode, fine.body).toBe(200);
    expect(fine.json().text).toBe('# Fine handoff');
  });
});
