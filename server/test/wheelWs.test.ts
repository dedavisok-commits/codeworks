import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { buildApp } from '../src/app.js';
import { wheel } from '../src/services/wheel.js';
import { attachWebSockets } from '../src/ws.js';
import { makeCtx, type TestCtx } from './testctx.js';

// /ws/wheel (Take the wheel): the same login, origin and sign-out checks as every other socket, a job id that must look
// like one, a project that must resolve as every console route resolves it (job numbers repeat from project to project), and
// a connection only while that job of that project holds the wheel. The bridge to x11vnc is wheel.test.ts's.

interface Server { t: TestCtx; app: Awaited<ReturnType<typeof buildApp>>; port: number }
let s: Server;
let root = '';
let alpha = '';
let beta = '';
let attach: MockInstance<typeof wheel.attach>;
const asked: Array<[string, string]> = [];

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwwheelws-')));
  alpha = path.join(root, 'alpha');
  beta = path.join(root, 'beta');
  fs.mkdirSync(alpha); fs.mkdirSync(beta);
  // alpha's k7 holds the wheel; the stand-in only keeps the socket open, and nothing else does.
  attach = vi.spyOn(wheel, 'attach').mockImplementation((ws, project, job) => { asked.push([project, job]); return project === alpha && job === 'k7' ? (ws.on('message', () => undefined), true) : false; });
  const t = makeCtx([root]);
  t.ctx.tmux.has = () => new Promise<boolean>(() => undefined);
  const app = await buildApp(t.ctx);
  process.env.CODEWORKS_LOGCAT_PING_MS = '100'; // the liveness beat, shortened
  attachWebSockets(app, t.ctx);
  delete process.env.CODEWORKS_LOGCAT_PING_MS;
  await app.listen({ host: '127.0.0.1', port: 0 });
  s = { t, app, port: (app.server.address() as AddressInfo).port };
});
afterAll(async () => { attach.mockRestore(); await s.app.close(); await s.t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

const url = (job: string, project = alpha) => `/ws/wheel?job=${job}&project=${encodeURIComponent(project)}`;

/** What the server answers a new socket with: 101 and how it ends, or the HTTP status. */
function tryOpen(p: string, o: { sid?: string; origin?: string | null } = {}): Promise<{ status: number; close?: { code: number; reason: string }; ws?: WebSocket }> {
  const headers: Record<string, string> = {};
  if (o.sid) headers.cookie = `cw_sid=${o.sid}`;
  if (o.origin !== null) headers.origin = o.origin ?? `http://127.0.0.1:${s.port}`;
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}${p}`, { headers });
    ws.on('unexpected-response', (_req, res) => { resolve({ status: res.statusCode ?? 0 }); res.resume(); });
    ws.on('open', () => {
      ws.once('close', (code, reason) => resolve({ status: 101, close: { code, reason: reason.toString() } }));
      setTimeout(() => resolve({ status: 101, ws }), 300).unref(); // still open after a moment: the caller closes it
    });
    ws.on('error', () => undefined);
  });
}

describe('/ws/wheel', () => {
  it('is refused without a login (401) and from another origin (403), before anything looks at the job', async () => {
    asked.length = 0;
    expect((await tryOpen(url('k7'))).status).toBe(401);
    expect((await tryOpen(url('k7'), { sid: 'cw-not-a-login' })).status).toBe(401);
    const login = s.t.ctx.auth.createSession();
    expect((await tryOpen(url('k7'), { sid: login.id, origin: 'http://evil.example.org' })).status).toBe(403);
    expect((await tryOpen(url('k7'), { sid: login.id, origin: null })).status).toBe(403);
    expect(asked).toEqual([]);
  });

  it('is refused (400) for anything that is not a job id', async () => {
    const login = s.t.ctx.auth.createSession();
    for (const j of ['', '7', 'K7', 'k', 'k7x', 'k1234567', 'k7%0d%0a', '..%2Fk7']) {
      expect((await tryOpen(`/ws/wheel?job=${j}&project=${encodeURIComponent(alpha)}`, { sid: login.id })).status, j).toBe(400);
    }
    expect((await tryOpen('/ws/wheel', { sid: login.id })).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it('is refused (400) for a project that is missing, relative or not a project', async () => {
    const login = s.t.ctx.auth.createSession();
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cwnotproject-'));
    try {
      for (const p of ['', 'alpha', '../alpha', path.join(root, 'nope'), elsewhere, `${alpha}\0x`, '/']) {
        expect((await tryOpen(`/ws/wheel?job=k7&project=${encodeURIComponent(p)}`, { sid: login.id })).status, JSON.stringify(p)).toBe(400);
      }
      expect((await tryOpen('/ws/wheel?job=k7', { sid: login.id })).status).toBe(400);
    } finally { fs.rmSync(elsewhere, { recursive: true, force: true }); }
    expect(asked).toEqual([]);
  });

  it('closes a job that does not hold the wheel with a plain reason (4404)', async () => {
    const login = s.t.ctx.auth.createSession();
    const r = await tryOpen(url('k8'), { sid: login.id });
    expect(r.status).toBe(101);
    expect(r.close).toEqual({ code: 4404, reason: 'Nobody has the wheel for this job' });
    expect(asked).toContainEqual([alpha, 'k8']);
  });

  it('another project\'s k7 is not the holder\'s k7: it is asked with its own project and closed (4404)', async () => {
    asked.length = 0;
    const login = s.t.ctx.auth.createSession();
    const r = await tryOpen(url('k7', beta), { sid: login.id });
    expect(r.close).toEqual({ code: 4404, reason: 'Nobody has the wheel for this job' });
    expect(asked).toEqual([[beta, 'k7']]);
  });

  it('stays open for the job that holds it, and is closed (4401) when its login ends', async () => {
    const login = s.t.ctx.auth.createSession();
    const r = await tryOpen(url('k7'), { sid: login.id });
    expect(r.status).toBe(101);
    expect(r.ws).toBeDefined();
    const closed = new Promise<{ code: number; reason: string }>((res) => r.ws!.once('close', (code, reason) => res({ code, reason: reason.toString() })));
    const out = await s.app.inject({ method: 'POST', url: '/api/logout', headers: { cookie: `cw_sid=${login.id}`, 'x-csrf-token': login.csrf } });
    expect(out.statusCode).toBe(200);
    expect(await Promise.race([closed, new Promise((_, rej) => setTimeout(() => rej(new Error('not closed within 5 s')), 5000).unref())])).toEqual({ code: 4401, reason: 'Signed out' });
  });

  it('a viewer that stops answering pings (a PC gone to sleep) is dropped, so the nobody-watching limit can fire', async () => {
    const login = s.t.ctx.auth.createSession();
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}${url('k7')}`, { headers: { cookie: `cw_sid=${login.id}`, origin: `http://127.0.0.1:${s.port}` }, autoPong: false });
    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
    expect(await Promise.race([closed, new Promise<string>((r) => setTimeout(() => r('still open'), 3000).unref())])).toBe(1006);
  });
});
