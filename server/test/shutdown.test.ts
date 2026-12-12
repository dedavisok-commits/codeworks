import { describe, it, expect } from 'vitest';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { buildApp } from '../src/app.js';
import { attachWebSockets } from '../src/ws.js';
import { makeCtx } from './testctx.js';

describe('shutdown', () => {
  it('app.close() ends open websockets instead of waiting on them (every restart used to hang until systemd killed it)', async () => {
    const t = makeCtx([]);
    const app = await buildApp(t.ctx);
    attachWebSockets(app, t.ctx);
    await app.listen({ host: '127.0.0.1', port: 0 });
    const port = (app.server.address() as AddressInfo).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: t.cookie, origin: `http://127.0.0.1:${port}` } });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    const closed = new Promise((resolve) => ws.once('close', resolve));
    const t0 = Date.now();
    await Promise.race([app.close(), new Promise((_, reject) => setTimeout(() => reject(new Error('app.close() is still waiting on the websocket')), 4000))]);
    expect(Date.now() - t0).toBeLessThan(3000);
    await closed;
    await t.cleanup();
  });
});
