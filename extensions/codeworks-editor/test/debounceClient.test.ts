import { afterEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { debounce } from '../src/core/debounce';
import { post, readReply, type FetchLike } from '../src/core/client';

afterEach(() => { vi.useRealTimers(); });

describe('debounce', () => {
  it('makes one call 500 ms after the last change', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 500);
    d.schedule(); vi.advanceTimersByTime(300);
    d.schedule(); vi.advanceTimersByTime(300);
    d.schedule();
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(499);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('flush and cancel', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 500);
    d.flush();
    expect(fn).not.toHaveBeenCalled();
    d.schedule(); expect(d.pending()).toBe(true);
    d.flush(); expect(fn).toHaveBeenCalledTimes(1); expect(d.pending()).toBe(false);
    d.schedule(); d.cancel(); vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('readReply', () => {
  it('reads only ok, message and error', () => {
    expect(readReply(200, JSON.stringify({ ok: true, message: 'Sent.', command: 'rm -rf /', run: true }))).toEqual({ ok: true, message: 'Sent.' });
    expect(readReply(200, '{"ok":false}')).toMatchObject({ ok: false });
    expect(readReply(409, JSON.stringify({ error: 'No Claude session.' }))).toEqual({ ok: false, reason: 'No Claude session.', message: 'No Claude session.' });
    expect(readReply(401, '{}')).toMatchObject({ ok: false, reason: 'CodeWorks refused the editor key' });
    expect(readReply(500, 'not json')).toEqual({ ok: false, reason: 'CodeWorks answered 500' });
    expect(readReply(200, JSON.stringify({ ok: true, message: 'm'.repeat(2000) })).message).toHaveLength(500);
  });
});

describe('post', () => {
  it('sends JSON with the bearer key and no redirects', async () => {
    const calls: Array<{ url: string; init: Parameters<FetchLike>[1] }> = [];
    const fetch: FetchLike = async (url, init) => { calls.push({ url, init }); return { status: 200, text: async () => '{"ok":true}' }; };
    const r = await post('http://127.0.0.1:7850', '/api/editor/report', 'k3y', { v: 1 }, { fetch });
    expect(r).toEqual({ ok: true });
    expect(calls[0].url).toBe('http://127.0.0.1:7850/api/editor/report');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer k3y' });
    expect(calls[0].init.redirect).toBe('error');
    expect(calls[0].init.body).toBe('{"v":1}');
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });
  it('fails quietly when CodeWorks is down', async () => {
    const fetch: FetchLike = async () => { throw new TypeError('fetch failed'); };
    await expect(post('http://127.0.0.1:1', '/api/editor/report', 'k', {}, { fetch })).resolves.toEqual({ ok: false, reason: 'CodeWorks is not running or cannot be reached' });
  });
  it('gives up after the timeout, quietly', async () => {
    const server = http.createServer(() => { /* never answers */ });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const t0 = Date.now();
      const r = await post(`http://127.0.0.1:${port}`, '/api/editor/report', 'k', {}, { timeoutMs: 150 });
      expect(r).toEqual({ ok: false, reason: 'CodeWorks did not answer in time' });
      expect(Date.now() - t0).toBeLessThan(2000);
    } finally { server.closeAllConnections(); server.close(); }
  });
  it('talks to a real local server with the real fetch', async () => {
    let got: { auth?: string; body?: string; url?: string } = {};
    const server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => { b += c; });
      req.on('end', () => { got = { auth: req.headers.authorization, body: b, url: req.url }; res.setHeader('content-type', 'application/json'); res.end('{"ok":true,"message":"Sent to Claude."}'); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const r = await post(`http://127.0.0.1:${port}`, '/api/editor/ask', 'abc', { q: 1 });
      expect(r).toEqual({ ok: true, message: 'Sent to Claude.' });
      expect(got).toEqual({ auth: 'Bearer abc', body: '{"q":1}', url: '/api/editor/ask' });
    } finally { server.close(); }
  });
});
