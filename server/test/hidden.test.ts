import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import hiddenRoutes from '../src/routes/hidden.js';
import historyRoutes from '../src/routes/history.js';
import { Sessions } from '../src/services/sessions.js';
import { stuck } from '../src/services/stuck.js';
import { waiting } from '../src/services/waiting.js';
import { makeCtx, putTranscript, userLine, asstLine, type TestCtx } from './testctx.js';

// Hiding sessions and folders from CodeWorks' lists, tabs and alerts: invented sessions in a throwaway CodeWorks.
const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const ID_C = '33333333-3333-4333-8333-333333333333';

let t: TestCtx;
let app: FastifyInstance;
let root: string;
beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwhid-')));
  t = makeCtx([root]);
  app = await buildApp(t.ctx, [hiddenRoutes, historyRoutes]);
});
afterEach(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

const hdr = { cookie: '', 'x-csrf-token': '' };
const call = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown, auth = true) =>
  app.inject({ method, url, payload: payload as object, headers: auth ? { ...hdr, cookie: t.cookie, 'x-csrf-token': t.csrf } : {} });
const start = (id: string, cwd: string, launchCwd?: string, host?: string) => {
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  const v = t.ctx.sessions.get(id)!;
  if (launchCwd) Object.assign(v, { launch: { cwd: launchCwd, model: 'opus', remoteControl: false, snapshot: true, display: 'x' } });
  if (host) v.host = host;
  return v;
};
const hiddenOf = (id: string) => t.ctx.sessions.get(id)!.hidden;

describe('hiding a session', () => {
  it('stamps hidden: true on list() and get(), and leaves it off once shown again', () => {
    start('s1', `${root}/a`);
    expect(hiddenOf('s1')).toBeUndefined();
    t.ctx.sessions.setHidden('s1', true);
    expect(hiddenOf('s1')).toBe(true);
    expect(t.ctx.sessions.list().find((v) => v.id === 's1')!.hidden).toBe(true);
    t.ctx.sessions.setHidden('s1', false);
    expect('hidden' in t.ctx.sessions.get('s1')!).toBe(false);
  });

  it('never touches the session: it stays as it was', () => {
    const v = start('s1', `${root}/a`);
    const before = { status: v.status, tmux: v.tmux, activity: v.activity };
    t.ctx.sessions.setHidden('s1', true);
    const after = t.ctx.sessions.get('s1')!;
    expect({ status: after.status, tmux: after.tmux, activity: after.activity }).toEqual(before);
  });

  it('is kept across a restart (kv hiddenSessions)', () => {
    start('s1', `${root}/a`);
    t.ctx.sessions.setHidden('s1', true);
    expect(t.ctx.kv.get('hiddenSessions', {})).toEqual({ s1: true });
    const again = new Sessions(t.ctx.events, t.ctx.kv, t.ctx.bus, t.ctx.tmux, t.ctx.settings);
    expect(again.isHiddenRow('s1', undefined)).toBe(true);
  });
});

describe('hiding a folder', () => {
  it('below=false hides that folder only; below=true also every folder under it, but not a sibling that shares a prefix', () => {
    start('in', `${root}/notes`);
    start('sub', `${root}/notes/desk-a`);
    start('near', `${root}/aia2`);
    t.ctx.sessions.setFolderHidden(`${root}/notes/`, false, true);
    expect([hiddenOf('in'), hiddenOf('sub'), hiddenOf('near')]).toEqual([true, undefined, undefined]);
    t.ctx.sessions.setFolderHidden(`${root}/notes`, true, true);
    expect([hiddenOf('in'), hiddenOf('sub'), hiddenOf('near')]).toEqual([true, true, undefined]);
    expect(t.ctx.sessions.hiddenFolders()).toEqual([{ path: `${root}/notes`, below: true }]); // one entry per folder: the later choice replaces
  });

  it('uses the launch folder when CodeWorks started the session, else where Claude is now', () => {
    start('moved', `${root}/elsewhere`, `${root}/notes`); // Claude cd'd away; it was started in notes
    start('plain', `${root}/notes`);
    t.ctx.sessions.setFolderHidden(`${root}/notes`, false, true);
    expect(hiddenOf('moved')).toBe(true);
    expect(hiddenOf('plain')).toBe(true);
    t.ctx.sessions.setFolderHidden(`${root}/notes`, false, false);
    expect(t.ctx.sessions.hiddenFolders()).toEqual([]);
    expect(hiddenOf('moved')).toBeUndefined();
  });

  it("does not hide a box session by a folder of the same name (another machine's project)", () => {
    start('boxed', `${root}/notes`, undefined, 'lamp2');
    t.ctx.sessions.setFolderHidden(`${root}/notes`, true, true);
    expect(hiddenOf('boxed')).toBeUndefined();
    t.ctx.sessions.setHidden('boxed', true); // but hiding that one session works
    expect(hiddenOf('boxed')).toBe(true);
  });

  it('clearHidden shows everything again', () => {
    start('s1', `${root}/notes`);
    t.ctx.sessions.setHidden('s1', true);
    t.ctx.sessions.setFolderHidden(root, true, true);
    t.ctx.sessions.clearHidden();
    expect(hiddenOf('s1')).toBeUndefined();
    expect(t.ctx.sessions.hiddenFolders()).toEqual([]);
    expect(t.ctx.sessions.hiddenSessionIds()).toEqual([]);
  });
});

describe('hiding and /clear', () => {
  it('a hidden session stays hidden under the new id when its pane is cleared', () => {
    const NEW = '99999999-2222-4333-8444-555555555555';
    start('s1', `${root}/notes`);
    (t.ctx.sessions as unknown as { tmuxMap: Record<string, string> }).tmuxMap['cw-notes-1'] = 's1';
    t.ctx.sessions.setHidden('s1', true);
    const at = Date.now();
    t.ctx.sessions.ingest({ ts: at, session_id: 's1', project: 'demo', agent: 'main', kind: 'session_end', summary: '', payload: { reason: 'clear' } });
    t.ctx.sessions.ingest({ ts: at + 100, session_id: NEW, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { source: 'clear', cwd: `${root}/notes` } });
    expect(t.ctx.sessions.claudeIdFor('cw-notes-1')).toBe(NEW);
    expect(hiddenOf(NEW)).toBe(true);
    expect(t.ctx.kv.get('hiddenSessions', {})).toMatchObject({ s1: true, [NEW]: true });
  });

  it('a session that was not hidden stays shown after /clear', () => {
    const NEW = '99999999-2222-4333-8444-555555555556';
    start('s1', `${root}/notes`);
    (t.ctx.sessions as unknown as { tmuxMap: Record<string, string> }).tmuxMap['cw-notes-1'] = 's1';
    const at = Date.now();
    t.ctx.sessions.ingest({ ts: at, session_id: 's1', project: 'demo', agent: 'main', kind: 'session_end', summary: '', payload: { reason: 'clear' } });
    t.ctx.sessions.ingest({ ts: at + 100, session_id: NEW, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { source: 'clear', cwd: `${root}/notes` } });
    expect(hiddenOf(NEW)).toBeUndefined();
  });
});

describe('routes', () => {
  it('require login', async () => {
    expect((await call('GET', '/api/hidden', undefined, false)).statusCode).toBe(401);
    expect((await call('PUT', '/api/sessions/s1/hidden', { hidden: true }, false)).statusCode).toBe(401);
    expect((await call('PUT', '/api/hidden/folders', { path: root, below: false, hidden: true }, false)).statusCode).toBe(401);
    expect((await call('POST', '/api/hidden/clear', {}, false)).statusCode).toBe(401);
  });

  it('hide and show a session, a folder, and clear all', async () => {
    start('s1', `${root}/notes`);
    expect((await call('GET', '/api/hidden')).json()).toEqual({ sessions: [], folders: [] });
    expect((await call('PUT', '/api/sessions/s1/hidden', { hidden: true })).statusCode).toBe(200);
    const f = await call('PUT', '/api/hidden/folders', { path: `${root}/notes/`, below: true, hidden: true });
    expect(f.json()).toMatchObject({ ok: true, sessions: ['s1'], folders: [{ path: `${root}/notes`, below: true }] });
    expect((await call('GET', '/api/hidden')).json()).toEqual({ sessions: ['s1'], folders: [{ path: `${root}/notes`, below: true }] });
    expect(hiddenOf('s1')).toBe(true);
    await call('PUT', '/api/sessions/s1/hidden', { hidden: false });
    expect(hiddenOf('s1')).toBe(true); // its folder is still hidden
    expect((await call('POST', '/api/hidden/clear', {})).json()).toMatchObject({ ok: true, sessions: [], folders: [] });
    expect(hiddenOf('s1')).toBeUndefined();
  });

  it('refuses a path that is not absolute, and a body that is not true or false', async () => {
    expect((await call('PUT', '/api/hidden/folders', { path: 'notes', below: false, hidden: true })).statusCode).toBe(400);
    expect((await call('PUT', '/api/hidden/folders', { path: '', below: false, hidden: true })).statusCode).toBe(400);
    expect((await call('PUT', '/api/hidden/folders', { below: false, hidden: true })).statusCode).toBe(400);
    expect((await call('PUT', '/api/hidden/folders', { path: root, below: 'yes', hidden: true })).statusCode).toBe(400);
    expect((await call('PUT', '/api/sessions/s1/hidden', { hidden: 'yes' })).statusCode).toBe(400);
    expect((await call('PUT', '/api/sessions/s1/hidden', {})).statusCode).toBe(400);
    expect(t.ctx.sessions.hiddenFolders()).toEqual([]);
  });
});

describe('what hiding leaves out', () => {
  it('history rows of hidden sessions and folders, unless showHidden=1 (then they are marked)', async () => {
    putTranscript(t, '-a', ID_A, userLine('first', { cwd: `${root}/notes` }) + asstLine('a1', [{ type: 'text', text: 'ok' }], undefined));
    putTranscript(t, '-b', ID_B, userLine('second', { cwd: `${root}/notes/desk-a` }) + asstLine('b1', [{ type: 'text', text: 'ok' }], undefined));
    putTranscript(t, '-c', ID_C, userLine('third', { cwd: `${root}/other` }) + asstLine('c1', [{ type: 'text', text: 'ok' }], undefined));
    const ids = async (q = '') => ((await call('GET', `/api/history${q}`)).json().sessions as Array<{ id: string }>).map((s) => s.id).sort();
    expect(await ids()).toEqual([ID_A, ID_B, ID_C]);
    t.ctx.sessions.setHidden(ID_C, true);
    t.ctx.sessions.setFolderHidden(`${root}/notes`, false, true);
    expect(await ids()).toEqual([ID_B]);
    expect(await ids('?showHidden=1')).toEqual([ID_A, ID_B, ID_C]);
    const rows = (await call('GET', '/api/history?showHidden=1')).json().sessions as Array<{ id: string; hidden?: boolean }>;
    expect(rows.map((r) => [r.id, r.hidden === true]).sort()).toEqual([[ID_A, true], [ID_B, false], [ID_C, true]]);
    expect((await call('GET', '/api/history?limit=1')).json().sessions.map((s: { id: string }) => s.id)).toEqual([ID_B]); // hidden ones don't use up the limit
  });

  it('history says how many rows were left out as hidden (hiddenCount), and none with showHidden=1', async () => {
    putTranscript(t, '-a', ID_A, userLine('first', { cwd: `${root}/notes` }) + asstLine('a1', [{ type: 'text', text: 'ok' }], undefined));
    putTranscript(t, '-b', ID_B, userLine('second', { cwd: `${root}/notes/desk-a` }) + asstLine('b1', [{ type: 'text', text: 'ok' }], undefined));
    putTranscript(t, '-c', ID_C, userLine('third', { cwd: `${root}/other` }) + asstLine('c1', [{ type: 'text', text: 'ok' }], undefined));
    expect((await call('GET', '/api/history')).json().hiddenCount).toBe(0);
    t.ctx.sessions.setHidden(ID_C, true);
    t.ctx.sessions.setFolderHidden(`${root}/notes`, true, true);
    expect((await call('GET', '/api/history')).json().hiddenCount).toBe(3);
    expect((await call('GET', '/api/history?showHidden=1')).json().hiddenCount).toBe(0);
  });

  it("a hidden folder doesn't hide a past session that ran on a box (same folder name, another machine)", () => {
    t.ctx.sessions.setFolderHidden(`${root}/notes`, true, true);
    expect(t.ctx.sessions.isHiddenRow('r1', `${root}/notes`)).toBe(true);
    expect(t.ctx.sessions.isHiddenRow('r1', `${root}/notes`, () => 'lamp2')).toBe(false);
    expect(t.ctx.sessions.isHiddenRow('r1', `${root}/notes`, () => undefined)).toBe(true);
    t.ctx.sessions.setHidden('r1', true); // but hiding that one session works
    expect(t.ctx.sessions.isHiddenRow('r1', `${root}/notes`, () => 'lamp2')).toBe(true);
  });

  it("Needs you: a hidden session's checklist steps are not listed", () => {
    const cwd = `${root}/alpha`;
    fs.mkdirSync(path.join(cwd, '.codeworks'), { recursive: true });
    const v = start('s1', cwd);
    v.taskFile = path.join(cwd, '.codeworks', 'task-s1.md');
    fs.writeFileSync(v.taskFile, '- [ ] Try it on the tablet\n  - Who: the owner\n');
    const texts = () => waiting(t.ctx).list().items.map((i) => i.text);
    expect(texts()).toEqual(['Try it on the tablet']);
    t.ctx.sessions.setHidden('s1', true);
    expect(texts()).toEqual([]);
    t.ctx.sessions.setHidden('s1', false);
    expect(texts()).toEqual(['Try it on the tablet']);
  });

  it("Needs you: hiding a project's folder hides its sessions, never its own PLAN.md items", () => {
    fs.mkdirSync(`${root}/alpha`, { recursive: true });
    fs.writeFileSync(`${root}/alpha/PLAN.md`, '- [ ] Pick the colours\n  - Who: the owner\n');
    const texts = () => waiting(t.ctx).list().items.map((i) => i.text);
    expect(texts()).toEqual(['Pick the colours']);
    t.ctx.sessions.setFolderHidden(`${root}/alpha`, false, true);
    expect(texts()).toEqual(['Pick the colours']);
  });

  it('the stuck watch skips a hidden session', async () => {
    const T = Date.now();
    const w = stuck(t.ctx, { now: () => T + 20 * 60_000, readScreen: async () => '', stepOf: () => null });
    const ev = (kind: string) => t.ctx.sessions.ingest({ ts: T, session_id: 's1', project: 'demo', agent: 'main', kind, summary: kind, payload: { cwd: `${root}/a` } });
    ev('session_start'); ev('prompt');
    const seen = async () => Object.keys((await w.check()).sessions);
    expect(await seen()).toEqual(['s1']);
    t.ctx.sessions.setHidden('s1', true);
    expect(await seen()).toEqual([]);
  });
});
