import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { PROXY_SECRET } from '../../src/config.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { featureOn, loadFeatures, setFeatureOn, stopFeatures } from '../../src/features/loader.js';
import { onProxyConnection, startBrowserProxy, type ProxyConnection } from '../../src/services/browserProxy.js';
import { feature } from '../../src/features/outbound-ledger/index.js';
import { KEEP_DAYS, KV_KEY, Ledger, MAX_ROWS, ledgerFor } from '../../src/features/outbound-ledger/ledger.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The Outbound ledger, step 1: the Browser window's proxy tells listeners about every connection, the ledger
// keeps host and port only, caps and ages out, and the route shows it while
// the feature is on. Invented hosts and a local test server only.

/** A plain GET through the proxy (absolute-form request), resolving with the status code. */
function viaProxy(proxyUrl: string, target: string): Promise<number> {
  const p = new URL(proxyUrl);
  return new Promise((resolve) => {
    const req = http.request({ host: p.hostname, port: Number(p.port), method: 'GET', path: target, headers: { host: new URL(target).host } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
    req.on('error', () => resolve(-1));
    req.end();
  });
}
/** A CONNECT through the proxy, resolving with the first status line. */
function connectVia(proxyUrl: string, authority: string): Promise<string> {
  const p = new URL(proxyUrl);
  return new Promise((resolve) => {
    const s = net.connect(Number(p.port), p.hostname, () => s.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    s.once('data', (b) => { resolve(b.toString('utf8').split('\r\n')[0]); s.destroy(); });
    s.on('error', () => resolve('error'));
  });
}
const waitFor = async (fn: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 20)); return fn(); };

describe('the Browser window\'s proxy tells listeners about every connection', () => {
  let target: http.Server;
  let targetPort: number;
  let proxy: { url: string; close: () => void };
  const heard: ProxyConnection[] = [];
  let stop: () => void;
  beforeAll(async () => {
    target = http.createServer((_q, r) => r.end('ok'));
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    targetPort = (target.address() as AddressInfo).port;
    proxy = await startBrowserProxy();
    stop = onProxyConnection((c) => heard.push(c));
  });
  afterAll(() => { stop(); proxy.close(); target.close(); });
  beforeEach(() => { heard.length = 0; });

  it('reached: host and port only, never the path or query', async () => {
    expect(await viaProxy(proxy.url, `http://127.0.0.1:${targetPort}/secret/path?key=abc123`)).toBe(200);
    expect(await waitFor(() => heard.length > 0)).toBe(true);
    expect(heard[0]).toMatchObject({ host: '127.0.0.1', port: targetPort, outcome: 'reached' });
    expect(JSON.stringify(heard)).not.toMatch(/secret|abc123/);
  });

  it('refused: a CodeWorks port, over plain http and CONNECT', async () => {
    expect(await viaProxy(proxy.url, 'http://127.0.0.1:7650/')).toBe(403);
    expect(await connectVia(proxy.url, '127.0.0.1:7651')).toMatch(/403/);
    expect(await waitFor(() => heard.length >= 2)).toBe(true);
    expect(heard.map((h) => [h.port, h.outcome])).toEqual([[7650, 'refused'], [7651, 'refused']]);
  });

  it('reached over CONNECT, and failed when nothing listens', async () => {
    expect(await connectVia(proxy.url, `127.0.0.1:${targetPort}`)).toMatch(/200/);
    const closed = net.createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const dead = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    expect(await connectVia(proxy.url, `127.0.0.1:${dead}`)).toMatch(/502/);
    expect(await waitFor(() => heard.length >= 2)).toBe(true);
    expect(heard.map((h) => h.outcome)).toEqual(['reached', 'failed']);
  });

  it('a user@ part never reaches a listener', async () => {
    await connectVia(proxy.url, 'someone:pw@127.0.0.1:7652');
    await waitFor(() => heard.length > 0, 1000);
    expect(JSON.stringify(heard)).not.toMatch(/someone|pw@|@/);
  });

  it('a listener that throws never stops the proxy, and one that stopped hears nothing', async () => {
    const off = onProxyConnection(() => { throw new Error('boom'); });
    const quiet: ProxyConnection[] = [];
    const offQuiet = onProxyConnection((c) => quiet.push(c));
    offQuiet();
    expect(await viaProxy(proxy.url, `http://127.0.0.1:${targetPort}/`)).toBe(200);
    off();
    expect(quiet).toEqual([]);
  });
});

describe('the ledger', () => {
  let t: TestCtx;
  let dir: string;
  const c = (host: string, port = 443, outcome: ProxyConnection['outcome'] = 'reached', at = Date.now()): ProxyConnection => ({ host, port, outcome, at });
  beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwledger-')); t = makeCtx([]); });
  afterAll(async () => { await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); });
  beforeEach(() => { t.ctx.kv.set(KV_KEY, []); });

  it('one row per host and port, counting each outcome, newest first', () => {
    const l = new Ledger(t.ctx);
    l.record(c('a.example', 443, 'reached', 1000));
    l.record(c('a.example', 443, 'refused', 2000));
    l.record(c('b.example', 8080, 'failed', 1500));
    expect(l.list().map((r) => [r.host, r.port, r.reached, r.refused, r.failed, r.lastOutcome, r.first, r.last])).toEqual([
      ['a.example', 443, 1, 1, 0, 'refused', 1000, 2000],
      ['b.example', 8080, 0, 0, 1, 'failed', 1500, 1500],
    ]);
  });

  it('drops a bad host or port', () => {
    const l = new Ledger(t.ctx);
    expect(l.record(c('has space.example'))).toBe(false);
    expect(l.record(c('x'.repeat(300)))).toBe(false);
    expect(l.record(c('ok.example', 0))).toBe(false);
    expect(l.record(c('ok.example', 443))).toBe(true);
    expect(l.list().map((r) => r.host)).toEqual(['ok.example']);
  });

  it('keeps at most MAX_ROWS, dropping the longest unseen; saves and reads back; ages out after KEEP_DAYS', () => {
    const l = new Ledger(t.ctx);
    for (let k = 0; k < MAX_ROWS + 5; k++) l.record(c(`h${k}.example`, 443, 'reached', 10_000 + k));
    expect(l.list()).toHaveLength(MAX_ROWS);
    expect(l.list().some((r) => r.host === 'h0.example')).toBe(false);
    l.save();
    expect(new Ledger(t.ctx).list()).toHaveLength(MAX_ROWS);
    const now = Date.now();
    t.ctx.kv.set(KV_KEY, []);
    const fresh = new Ledger(t.ctx, () => now);
    fresh.record(c('old.example', 443, 'reached', now - (KEEP_DAYS + 1) * 86_400_000));
    fresh.record(c('new.example', 443, 'reached', now));
    expect(fresh.prune()).toBe(1);
    expect(fresh.list().map((r) => r.host)).toEqual(['new.example']);
  });

  it('prune takes the loader\'s time', () => {
    const l = new Ledger(t.ctx, () => 0);
    l.record(c('p.example', 443, 'reached', 1000));
    expect(l.prune(1000 + KEEP_DAYS * 86_400_000 + 1)).toBe(1);
  });

  it('reads back only well-formed rows', () => {
    t.ctx.kv.set(KV_KEY, [{ host: 'good.example', port: 443, first: 1, last: 2, reached: 1, refused: 0, failed: 0, lastOutcome: 'reached' }, { host: 'bad host', port: 443 }, { host: 'x.example', port: 70000 }, 'junk']);
    expect(new Ledger(t.ctx).list().map((r) => r.host)).toEqual(['good.example']);
  });
});

describe('through the feature loader and the route', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restoreEdition: (() => void) | null = null;
  let proxy: { url: string; close: () => void };
  let target: http.Server;
  let targetPort: number;
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf, 'x-cw-device': PROXY_SECRET, 'x-test-via': 'apache' } });

  beforeAll(async () => {
    t = makeCtx([]);
    restoreEdition = setEditionForTests('home');
    setViaApacheForTests((r) => (r as unknown as { headers?: Record<string, string> }).headers?.['x-test-via'] === 'apache');
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /outbound-ledger/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    target = http.createServer((_q, r) => r.end('ok'));
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    targetPort = (target.address() as AddressInfo).port;
    proxy = await startBrowserProxy();
  });
  afterAll(async () => { proxy.close(); target.close(); setViaApacheForTests(null); await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); });

  it('is declared as the contract asks: Safety, both editions, off at home and on in clean', () => {
    expect(feature).toMatchObject({ id: 'outbound-ledger', group: 'safety', edition: 'both', defaultOn: { home: false, clean: true }, idea: 68 });
    expect(feature.stores?.every((s) => s.perProject === false)).toBe(true);
  });

  it('off (the home default): its route answers the marked 404 and nothing is recorded', async () => {
    expect(featureOn('outbound-ledger')).toBe(false);
    // A port no later test expects, so a row kept while off would also show there; the ledger's own rows are read, since kv is written only every few seconds.
    await viaProxy(proxy.url, 'http://127.0.0.1:7651/');
    await new Promise((res) => setTimeout(res, 50));
    const r = await get('/api/outbound-ledger');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('outbound-ledger');
    expect(ledgerFor(t.ctx).list()).toEqual([]);
    ledgerFor(t.ctx).save();
    expect(t.ctx.kv.get<unknown[]>(KV_KEY, []).length).toBe(0);
  });

  it('on: connections through the proxy show in the route, newest first, cut to limit', async () => {
    await setFeatureOn('outbound-ledger', true);
    expect(await viaProxy(proxy.url, `http://127.0.0.1:${targetPort}/a`)).toBe(200);
    expect(await viaProxy(proxy.url, 'http://127.0.0.1:7650/')).toBe(403);
    let body: { rows: Array<{ host: string; port: number; lastOutcome: string }>; total: number } = { rows: [], total: 0 };
    const done = await (async () => { for (let k = 0; k < 50; k++) { body = (await get('/api/outbound-ledger')).json(); if (body.total >= 2) return true; await new Promise((r) => setTimeout(r, 20)); } return false; })();
    expect(done).toBe(true);
    expect(body.rows.map((r) => [r.port, r.lastOutcome]).sort()).toEqual([[7650, 'refused'], [targetPort, 'reached']].sort());
    expect((await get('/api/outbound-ledger?limit=1')).json().rows).toHaveLength(1);
  });

  it('turned off again: it stops listening and the route answers 404', async () => {
    await setFeatureOn('outbound-ledger', false);
    const before = (await (async () => { await setFeatureOn('outbound-ledger', true); const n = (await get('/api/outbound-ledger')).json().total; await setFeatureOn('outbound-ledger', false); return n; })());
    await viaProxy(proxy.url, 'http://127.0.0.1:7655/');
    await setFeatureOn('outbound-ledger', true);
    expect((await get('/api/outbound-ledger')).json().total).toBe(before);
    await setFeatureOn('outbound-ledger', false);
    expect((await get('/api/outbound-ledger')).statusCode).toBe(404);
  });
});
