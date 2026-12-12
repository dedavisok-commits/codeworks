import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import historyRoutes from '../src/routes/history.js';
import { isTestFolder, markTest, TEST_FOLDER } from '../src/lib/testRuns.js';
import { makeCtx, putTranscript, userLine, asstLine, type TestCtx } from './testctx.js';
import path from 'node:path';
import { profile } from '../src/profile/index.js';

// The test project is the profile's (testFolder); its parent stands for any projects folder beside it.
const WWW = path.dirname(TEST_FOLDER);

// The feature "Keep CodeWorks' own test runs out of your way": a session in the test project (${TEST_FOLDER}, where the
// e2e starts its sessions) is marked as a test session, on its view and on its row in the past-sessions list, and Home can
// ask for the list without them.

describe('which folders hold test sessions', () => {
  it('the test project and every folder inside it, with or without a trailing slash', () => {
    expect(TEST_FOLDER).toBe(profile().testFolder);
    expect(isTestFolder(`${TEST_FOLDER}`)).toBe(true);
    expect(isTestFolder(`${TEST_FOLDER}/`)).toBe(true);
    expect(isTestFolder(`${TEST_FOLDER}/web/src`)).toBe(true);
  });
  it('never a folder that only starts with the same letters, another project, or nothing', () => {
    expect(isTestFolder(`${WWW}/test2`)).toBe(false);
    expect(isTestFolder(`${WWW}/testing/app`)).toBe(false);
    expect(isTestFolder(`${WWW}/other`)).toBe(false);
    expect(isTestFolder(`${WWW}`)).toBe(false);
    expect(isTestFolder('')).toBe(false);
    expect(isTestFolder(undefined)).toBe(false);
  });
  it('never a session on another box, whatever its folder (the same path there is another project)', () => {
    expect(isTestFolder(`${TEST_FOLDER}`, 'lamp2')).toBe(false);
  });
  it('markTest sets the mark, and takes it off again when the folder changes', () => {
    const v: { cwd: string; host?: string; test?: boolean } = { cwd: `${TEST_FOLDER}` };
    expect(markTest(v).test).toBe(true);
    v.cwd = `${WWW}/demo`;
    expect('test' in markTest(v)).toBe(false);
  });
});

describe('session views carry the test mark', () => {
  let t: TestCtx;
  beforeAll(() => { t = makeCtx([`${WWW}`]); });
  afterAll(async () => { await t.cleanup(); });
  const start = (id: string, cwd: string, host?: string) => t.ctx.sessions.ingest({
    ts: Date.now(), session_id: id, project: 'x', agent: 'main', kind: 'session_start', summary: '', payload: { cwd }, ...(host ? { host } : {}),
  });

  it('a session in the test project is marked in the list and by id; the owner\'s own session is not', () => {
    start('e2e-1', `${TEST_FOLDER}`);
    start('mine-1', `${WWW}/demo`);
    const list = t.ctx.sessions.list();
    expect(list.find((v) => v.id === 'e2e-1')?.test).toBe(true);
    expect(list.find((v) => v.id === 'mine-1')).not.toHaveProperty('test');
    expect(t.ctx.sessions.get('e2e-1')?.test).toBe(true);
    expect(t.ctx.sessions.get('mine-1')).not.toHaveProperty('test');
  });
  it('a box session in a folder of the same name is not a test session', () => {
    start('box-1', `${TEST_FOLDER}`, 'lamp2');
    const v = t.ctx.sessions.list().find((x) => x.id === 'box-1');
    expect(v?.host).toBe('lamp2');
    expect(v).not.toHaveProperty('test');
  });
});

describe('GET /api/history and test sessions', () => {
  const MINE = '44444444-4444-4444-8444-444444444444';
  const E2E = '55555555-5555-4555-8555-555555555555';
  let t: TestCtx;
  let app: FastifyInstance;
  const get = async (url: string) => (await app.inject({ method: 'GET', url, headers: { cookie: t.cookie } })).json();
  beforeAll(async () => {
    t = makeCtx([`${WWW}`]);
    putTranscript(t, '-srv-www-demo', MINE,
      userLine('Fix the login page', { cwd: `${WWW}/demo` }, '2026-10-01T10:00:00.000Z') +
      asstLine('m1', [{ type: 'text', text: 'Login fixed.' }], undefined, '2026-10-01T10:00:05.000Z'));
    // The test run's session is newer, as it always is right after a test run.
    putTranscript(t, '-srv-www-test', E2E,
      userLine('bypass home check, login too', { cwd: `${TEST_FOLDER}` }, '2026-10-02T10:00:00.000Z') +
      asstLine('e1', [{ type: 'text', text: 'Done.' }], undefined, '2026-10-02T10:00:05.000Z'));
    app = await buildApp(t.ctx, [historyRoutes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); });

  it('without tests=hide the list is as before, with the test session marked', async () => {
    const r = await get('/api/history');
    expect(r.sessions.map((s: { id: string }) => s.id)).toEqual([E2E, MINE]);
    expect(r.sessions[0].test).toBe(true);
    expect(r.sessions[1]).not.toHaveProperty('test');
    expect(r).not.toHaveProperty('testsHidden');
  });
  it('tests=hide leaves the test sessions out and says how many', async () => {
    const r = await get('/api/history?tests=hide');
    expect(r.sessions.map((s: { id: string }) => s.id)).toEqual([MINE]);
    expect(r.testsHidden).toBe(1);
    expect(r.total).toBe(1);
  });
  it('leaves them out before the limit, so the newest test session never takes the owner\'s place', async () => {
    expect((await get('/api/history?limit=1')).sessions[0].id).toBe(E2E);
    expect((await get('/api/history?limit=1&tests=hide')).sessions.map((s: { id: string }) => s.id)).toEqual([MINE]);
  });
  it('counts only the test sessions the search and project would have shown', async () => {
    expect((await get('/api/history?tests=hide&q=login')).testsHidden).toBe(1);
    expect((await get('/api/history?tests=hide&q=nothing-like-this')).testsHidden).toBe(0);
    expect((await get('/api/history?tests=hide&project=demo')).testsHidden).toBe(0);
  });
});
