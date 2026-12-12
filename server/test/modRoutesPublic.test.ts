import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import modRoutes from '../src/routes/mod.js';
import consoleRoutes from '../src/routes/console.js';
import { HOOK_TOKEN } from '../src/config.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Every bridge-mod route answers the mod (hook token, no browser login): /api/mod/checklist was once left out of the
// login check's list, so every call got 401 and the mod's band said "disconnected (bad token)".
let t: TestCtx;
let app: FastifyInstance;
beforeAll(async () => { t = makeCtx(); app = await buildApp(t.ctx, [modRoutes, consoleRoutes]); });
afterAll(async () => { await app.close(); await t.cleanup(); });

describe('bridge mod routes', () => {
  const call = (method: 'GET' | 'POST', url: string, token = HOOK_TOKEN) => app.inject({ method, url, payload: method === 'POST' ? { sessionId: 'x', text: 'x', name: 'x' } : undefined, headers: { authorization: `Bearer ${token}` }, remoteAddress: '127.0.0.1' });
  it('all of them work with the hook token alone, and refuse a wrong one', async () => {
    for (const r of ['/api/mod/checklist', '/api/mod/usage', '/api/mod/note', '/api/mod/reminder']) expect((await call('POST', r)).statusCode, r).not.toBe(401);
    expect((await call('GET', '/api/mod/status')).statusCode).toBe(200);
    for (const r of ['/api/mod/checklist', '/api/mod/note', '/api/mod/reminder']) expect((await call('POST', r, 'wrong')).statusCode, r).toBe(401);
    // The console helper's seven (routes/console.ts) answer the hook token too, with no browser login.
    const consoleRoutesList = ['sites', 'request', 'look', 'do', 'change', 'note', 'finish'].map((r) => `/api/mod/console/${r}`);
    for (const r of consoleRoutesList) expect((await call('POST', r)).statusCode, r).not.toBe(401);
    for (const r of consoleRoutesList) expect((await call('POST', r, 'wrong')).statusCode, r).toBe(401);
    // Through Apache (X-Forwarded-For) they are refused even with the token.
    const fwd = await app.inject({ method: 'POST', url: '/api/mod/checklist', payload: { sessionId: 'x' }, headers: { authorization: `Bearer ${HOOK_TOKEN}`, 'x-forwarded-for': '192.168.200.103' }, remoteAddress: '127.0.0.1' });
    expect(fwd.statusCode).toBe(401);
  });
});
