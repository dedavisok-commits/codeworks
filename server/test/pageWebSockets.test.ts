import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser, type Page } from 'playwright-core';
import { WebSocketServer } from 'ws';
import { guardWebSockets, heldMessages, type WsRule } from '../src/lib/pageWebSockets.js';

/**
 * The WebSocket rules of borrowed pages (lib/pageWebSockets.ts), in a Chrome of the test's own (never the CodeWorks service's).
 * And the reason they exist: nothing in CodeWorks may route WebSockets or expose functions through Playwright, which puts
 * its globals into every page of the shared browser for good (a site's bot check once blocked the browser for them).
 */

const SRC = path.resolve(import.meta.dirname, '../src');
const tsFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? tsFiles(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []);

describe('nothing puts Playwright globals into the pages of the shared browser', () => {
  it('no routeWebSocket, exposeBinding or exposeFunction anywhere in the server', () => {
    const found = tsFiles(SRC).flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').map((line, i) => ({ f, i, line })))
      .filter(({ line }) => /\.(routeWebSocket|exposeBinding|exposeFunction)\s*\(/.test(line) && !/^\s*(\/\/|\*)/.test(line))
      .map(({ f, i }) => `${path.relative(SRC, f)}:${i + 1}`);
    expect(found).toEqual([]);
  });
});

const haveChrome = (() => { try { return fs.existsSync(chromium.executablePath()); } catch { return false; } })();

describe.skipIf(!haveChrome)('WebSocket rules of a borrowed page', () => {
  let browser: Browser, server: http.Server, other: http.Server, base = '', otherBase = '';
  const got: string[] = [];
  const conns = { own: 0, other: 0 };
  beforeAll(async () => {
    const page = '<!doctype html><title>ws</title><body>ws</body>';
    server = http.createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(page));
    other = http.createServer((_q, r) => r.writeHead(200).end('x'));
    const wOwn = new WebSocketServer({ server }), wOther = new WebSocketServer({ server: other });
    wOwn.on('connection', (ws) => { conns.own++; ws.send('hello'); ws.on('message', (m) => got.push(String(m))); });
    wOther.on('connection', (ws) => { conns.other++; ws.send('hello'); ws.on('message', (m) => got.push(String(m))); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    otherBase = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); other?.closeAllConnections(); other?.close(); });

  /** Opens a WebSocket to `to` (ws:// of a base), sends a message once it hears from the server, and says what happened. */
  const attempt = (page: Page, to: string) => page.evaluate((u) => new Promise<string>((resolve) => {
    let ws: WebSocket;
    try { ws = new window.WebSocket(u); } catch (e) { resolve(`threw ${(e as Error).name}`); return; }
    ws.onmessage = () => { ws.send('page-says-hi'); setTimeout(() => resolve('open'), 300); };
    ws.onclose = (e) => resolve(`closed ${e.code}`);
    setTimeout(() => resolve('timeout'), 5000);
  }), to.replace(/^http/, 'ws') + '/');

  const run = async (rule: WsRule, to: string) => {
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await guardWebSockets(page, rule);
      await page.goto(base + '/');
      const r = await attempt(page, to);
      return { r, held: await heldMessages(page), names: await page.evaluate(() => Object.getOwnPropertyNames(window).filter((k) => /codeworks|held|^__/i.test(k))), proto: await page.evaluate(() => new window.WebSocket('ws://127.0.0.1:1/') instanceof window.WebSocket) };
    } finally { await ctx.close(); }
  };

  it('none: no WebSocket connects, and the page sees a refused one, not an exception', async () => {
    const before = { ...conns };
    const r = await run({ allow: 'none' }, base);
    expect(r.r).toBe('closed 1006');
    expect(conns).toEqual(before);
    expect(r.names).toEqual([]);
    expect(r.proto).toBe(true);
  });

  it('origin: the page\'s own server connects and may speak; any other is refused', async () => {
    const before = { ...conns };
    const n = got.length;
    expect((await run({ allow: 'origin', origin: base }, base)).r).toBe('open');
    expect((await run({ allow: 'origin', origin: base }, otherBase)).r).toBe('closed 1006');
    expect(conns).toEqual({ own: before.own + 1, other: before.other });
    await expect.poll(() => got.slice(n)).toEqual(['page-says-hi']);
  });

  // The ways round the rule a page script could take in its own window: the native constructor through the prototype, the
  // native send on the prototype, and a fresh iframe's own WebSocket. (A Worker's WebSocket is not covered, as it was not by
  // Playwright's routeWebSocket before: lib/pageWebSockets.ts says why that is accepted.)
  it('holds against the native constructor, the prototype\'s send and a new iframe\'s WebSocket', async () => {
    for (const allow of ['none', 'listen'] as const) {
      const ctx = await browser.newContext();
      try {
        const page = await ctx.newPage();
        await guardWebSockets(page, { allow });
        await page.goto(base + '/');
        const before = conns.own, n = got.length;
        const r = await page.evaluate((u) => {
          const one = (make: () => WebSocket) => new Promise<string>((done) => {
            let ws: WebSocket;
            try { ws = make(); } catch { done('threw'); return; }
            ws.onmessage = () => { window.WebSocket.prototype.send.call(ws, 'sneaky'); setTimeout(() => done('open'), 200); };
            ws.onclose = () => done('closed');
            setTimeout(() => done('timeout'), 4000);
          });
          const f = document.createElement('iframe');
          document.body.append(f);
          return Promise.all([
            one(() => new (window.WebSocket.prototype.constructor as typeof WebSocket)(u)),
            one(() => new (Object.getPrototypeOf(new window.WebSocket('ws://127.0.0.1:1/')).constructor)(u)),
            one(() => new (f.contentWindow as unknown as { WebSocket: typeof WebSocket }).WebSocket(u)),
          ]);
        }, base.replace(/^http/, 'ws') + '/');
        await new Promise((res) => setTimeout(res, 300));
        if (allow === 'none') { expect(r).toEqual(['closed', 'closed', 'closed']); expect(conns.own).toBe(before); }
        else { expect(r).toEqual(['open', 'open', 'open']); expect(await heldMessages(page)).toBe(3); }
        expect(got.slice(n)).toEqual([]);
      } finally { await ctx.close(); }
    }
  });

  it('origin: reads http(s) and relative addresses as Chrome does (they mean the page\'s own server)', async () => {
    const ctx = await browser.newContext();
    try {
      const page = await ctx.newPage();
      await guardWebSockets(page, { allow: 'origin', origin: base });
      await page.goto(base + '/');
      expect(await attempt(page, '')).toBe('open'); // relative: '/'
      expect(await attempt(page, base)).toBe('open'); // http://
      expect(await attempt(page, otherBase)).toBe('closed 1006');
    } finally { await ctx.close(); }
  });

  it('WebSocketStream keeps the same rule, and a page\'s own subclass of WebSocket keeps its methods', async () => {
    for (const [rule, own, other] of [[{ allow: 'none' }, 'refused', 'refused'], [{ allow: 'origin', origin: base }, 'open', 'refused'], [{ allow: 'listen' }, 'refused', 'refused']] as const) {
      const ctx = await browser.newContext();
      try {
        const page = await ctx.newPage();
        await guardWebSockets(page, rule as WsRule);
        await page.goto(base + '/');
        const viaStream = (to: string) => page.evaluate((u) => {
          const S = (window as unknown as { WebSocketStream?: new (u: string) => { opened: Promise<unknown> } }).WebSocketStream;
          if (!S) return Promise.resolve('none');
          return Promise.race([new S(u).opened.then(() => 'open', () => 'refused'), new Promise<string>((r) => setTimeout(() => r('timeout'), 4000))]);
        }, to.replace(/^http/, 'ws') + '/');
        const s1 = await viaStream(base), s2 = await viaStream(otherBase);
        if (s1 !== 'none') expect([s1, s2]).toEqual([own, other]);
        expect(await page.evaluate(() => { class Mine extends window.WebSocket { hello() { return 'hi'; } } const m = new Mine('ws://127.0.0.1:1/'); return [m instanceof Mine, typeof m.hello === 'function' ? m.hello() : 'lost']; })).toEqual([true, 'hi']);
      } finally { await ctx.close(); }
    }
  });

  it('listen: connects and hears, but what the page sends is held back and counted', async () => {
    const n = got.length;
    const r = await run({ allow: 'listen' }, otherBase);
    expect(r.r).toBe('open');
    expect(r.held).toBe(1);
    await new Promise((res) => setTimeout(res, 300));
    expect(got.slice(n)).toEqual([]);
  });
});
