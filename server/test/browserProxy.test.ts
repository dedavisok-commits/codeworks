import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { normalizeIp, startBrowserProxy } from '../src/services/browserProxy.js';

/**
 * The browser's proxy refuses places by the address they have, not only by the name they are called: a name that points at a
 * refused address (any DNS name, a number written another way) gets no further than the number would. Local servers only.
 */

describe('normalizeIp', () => {
  it('writes one address one way: IPv4 inside IPv6, upper case, brackets and compression', () => {
    expect(normalizeIp('203.0.113.7')).toBe('203.0.113.7');
    expect(normalizeIp('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(normalizeIp('[::FFFF:cb00:7107]')).toBe('203.0.113.7');
    expect(normalizeIp('::127.0.0.1')).toBe('127.0.0.1'); // the old IPv4-compatible form
    expect(normalizeIp('::7f00:1')).toBe('127.0.0.1');
    expect(normalizeIp('::1')).toBe('::1');
    expect(normalizeIp('::ffff:cb00:7107')).toBe('203.0.113.7');
    expect(normalizeIp('FD7A:115C:A1E0:0000:0000:0000:0000:0001')).toBe('fd7a:115c:a1e0::1');
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1');
    expect(normalizeIp('example.test')).toBe('example.test');
  });
});

describe('the browser proxy and the addresses names stand for', () => {
  let origin: http.Server, originPort = 0;
  const seen: string[][] = [];
  let refuse = false;
  let proxy: { url: string; close: () => void }, proxyPort = 0;

  beforeAll(async () => {
    origin = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/plain' }).end('ok from origin'); });
    await new Promise<void>((r) => origin.listen(0, '127.0.0.1', r));
    originPort = (origin.address() as AddressInfo).port;
    proxy = await startBrowserProxy(undefined, (host) => host === 'refused-by-name.test', (ips) => { seen.push(ips); return refuse && ips.some((ip) => normalizeIp(ip) === '127.0.0.1'); });
    proxyPort = Number(new URL(proxy.url).port);
  });
  afterAll(async () => { proxy.close(); await new Promise((r) => origin.close(r)); });

  const get = (host: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'GET', path: `http://${host}:${originPort}/`, headers: { host: `${host}:${originPort}` } }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
  const connect = (authority: string) => new Promise<string>((resolve) => {
    const s = net.connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    let out = '';
    s.on('data', (d) => {
      out += d;
      if (out.startsWith('HTTP/1.1 200') && !out.includes('ok from origin')) s.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
      if (/ok from origin/.test(out) || out.startsWith('HTTP/1.1 403') || out.startsWith('HTTP/1.1 502')) s.end();
    });
    s.on('close', () => resolve(out));
    setTimeout(() => s.destroy(), 5000).unref();
  });

  it('lets a name through when none of its addresses is refused, and connects to the addresses it checked', async () => {
    refuse = false; seen.length = 0;
    const r = await get('localhost');
    expect(r).toEqual({ status: 200, body: 'ok from origin' });
    expect(seen.at(-1)?.length).toBeGreaterThan(0);
    expect(await connect(`localhost:${originPort}`)).toContain('ok from origin');
  });

  it('refuses a name that points at a refused address, for plain http and for tunnels, whatever the name is', async () => {
    refuse = true;
    const r = await get('localhost');
    expect(r.status).toBe(403);
    expect(r.body).toContain('off limits');
    expect(await connect(`localhost:${originPort}`)).toMatch(/^HTTP\/1\.1 403/);
    // A number written as IPv6 with the IPv4 inside is the same number.
    expect(await connect(`[::ffff:127.0.0.1]:${originPort}`)).toMatch(/^HTTP\/1\.1 403/);
    expect((await get('127.0.0.1')).status).toBe(403);
  });

  it('still refuses by name alone, and an unknown name is a bad gateway, not a way round', async () => {
    refuse = false;
    expect((await get('refused-by-name.test')).status).toBe(403);
    expect(await connect(`refused-by-name.test:${originPort}`)).toMatch(/^HTTP\/1\.1 403/);
    expect((await get('no-such-name.invalid')).status).toBe(502);
    expect(await connect(`no-such-name.invalid:${originPort}`)).toMatch(/^HTTP\/1\.1 502/);
  });

  it('refuses CodeWorks ports whatever the address', async () => {
    refuse = false;
    expect(await connect('localhost:7600')).toMatch(/^HTTP\/1\.1 403/);
  });
});

describe('the browser proxy and the sites on this machine', () => {
  let origin: http.Server, originPort = 0;
  let proxy: { url: string; close: () => void }, proxyPort = 0;
  const asked: Array<{ host: string; port: number; ips: string[] }> = [];
  let answer: (host: string, port: number) => boolean | Promise<boolean> = () => false;

  beforeAll(async () => {
    origin = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/plain' }).end('ok from origin'); });
    await new Promise<void>((r) => origin.listen(0, '127.0.0.1', r));
    originPort = (origin.address() as AddressInfo).port;
    proxy = await startBrowserProxy(undefined, () => false, () => false, (host, port, ips) => { asked.push({ host, port, ips }); return answer(host, port); });
    proxyPort = Number(new URL(proxy.url).port);
  });
  afterAll(async () => { proxy.close(); await new Promise((r) => origin.close(r)); });

  const get = (host: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'GET', path: `http://${host}:${originPort}/`, headers: { host: `${host}:${originPort}` } }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
  const connect = (authority: string) => new Promise<string>((resolve) => {
    const s = net.connect(proxyPort, '127.0.0.1', () => s.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
    let out = '';
    s.on('data', (d) => {
      out += d;
      if (out.startsWith('HTTP/1.1 200') && !out.includes('ok from origin')) s.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
      if (/ok from origin/.test(out) || out.startsWith('HTTP/1.1 403') || out.startsWith('HTTP/1.1 502')) s.end();
    });
    s.on('close', () => resolve(out));
    setTimeout(() => s.destroy(), 5000).unref();
  });

  it('asks about the host, the port and the addresses, for plain http and for tunnels, and lets a site through that is not refused', async () => {
    answer = () => false; asked.length = 0;
    expect(await get('localhost')).toEqual({ status: 200, body: 'ok from origin' });
    expect(await connect(`127.0.0.1:${originPort}`)).toContain('ok from origin');
    expect(asked.map((a) => [a.host, a.port])).toEqual([['localhost', originPort], ['127.0.0.1', originPort]]);
    expect(asked[1].ips).toEqual(['127.0.0.1']);
  });

  it("refuses a local site that is the refused port's site, by any name for this machine, and lets other ports of it through", async () => {
    answer = (_h, port) => port === originPort;
    const r = await get('localhost');
    expect(r.status).toBe(403);
    expect(r.body).toContain('off limits');
    expect((await get('127.0.0.1')).status).toBe(403);
    expect(await connect(`localhost:${originPort}`)).toMatch(/^HTTP\/1\.1 403/);
    expect(await connect(`[::ffff:127.0.0.1]:${originPort}`)).toMatch(/^HTTP\/1\.1 403/);
    answer = (_h, port) => port === originPort + 1;
    expect((await get('localhost')).status).toBe(200);
  });

  it('refuses when the check itself fails', async () => {
    answer = () => { throw new Error('boom'); };
    expect((await get('localhost')).status).toBe(403);
    answer = () => Promise.reject(new Error('boom'));
    expect(await connect(`localhost:${originPort}`)).toMatch(/^HTTP\/1\.1 403/);
  });
});
