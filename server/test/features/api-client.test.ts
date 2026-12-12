import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { feature } from '../../src/features/api-client/index.js';
import { MAX_BODY, MAX_HEADERS, fill, parseRequest, serializeRequest, varsIn, varsOf, type RequestFile } from '../../src/features/api-client/format.js';
import { readApachePorts } from '../../src/features/api-client/apache.js';
import { ensureIgnored, listRequests, readRequest, readValues, requestsDir, writeRequest } from '../../src/features/api-client/files.js';
import { classify, checkUrl, guardedLookup, judge, type Policy } from '../../src/features/api-client/gate.js';
import { MAX_INDENT, RunError, layOut, sendRequest } from '../../src/features/api-client/run.js';
import { requestRoutes } from '../../src/features/api-client/routes.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders, viaTestHeader } from '../helpers/featureSwitch.js';

// API client as plain files: the file format, the folder, where a request may go, the run (against a local server), and the
// routes' gates.
// cd server && NODE_ENV=test npx vitest run test/features/api-client.test.ts

/** Built at run time: a token written out in a test would be a line the clean check flags. */
const TOKEN = ['tk', 'live', 'Zm9vYmFyYmF6cXV4'].join('_');
const HUGE_SECRET = ['open', 'sesame', 'Q7wX9'].join('-');
const KEY_SHAPE = ['gh', 'p_'].join('') + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
const LONG_LINE = '[hidden: a very long line]';
// A known value with every character servers escape differently, and the ways PHP, Go, Python and an upper-case-hex writer
// write it inside a JSON string.
const CUT_VALUE = ['correct', 'horse', 'battery', 'staple', 'river', 'Q7wX9zz'].join(' ');
const LOWER_VALUE = ['zq9wv8', 'xk7yp6', 'mn5'].join('');
const HTML_VALUE = ['p&ss"w0rd', '<x>', '??>~~'].join('');
const ESC_VALUE = 'Qz7/Wv"Xk\\Yp<é>&Mn4';
type EscStyle = 'php' | 'go' | 'py' | 'upper';
const hex4 = (c: string, upper = false) => { const h = c.charCodeAt(0).toString(16).padStart(4, '0'); return `\\u${upper ? h.toUpperCase() : h}`; };
function escapedAs(v: string, style: EscStyle): string {
  return [...v].map((c) => {
    if (style === 'upper' && /["\\<>&é]/.test(c)) return hex4(c, true);
    if (c === '"' || c === '\\') return `\\${c}`;
    if (c === '/') return style === 'php' || style === 'upper' ? '\\/' : c;
    if (c === 'é') return style === 'php' || style === 'py' ? hex4(c) : c;
    if ('<>&'.includes(c)) return style === 'go' ? hex4(c) : c;
    return c;
  }).join('');
} // the marker redact() puts in place of an over-long line
const req = (over: Partial<RequestFile> & Record<string, unknown> = {}): RequestFile => parseRequest({ version: 1, name: 'list-users', method: 'GET', url: 'http://127.0.0.1:1/x', headers: [], ...over });
/** A port the fake Apache of these tests listens on (the live list is read from Apache's own configuration). */
const APACHE = 8123;
const policy = (over: Partial<Policy> = {}): Policy => ({
  isOwnAddress: (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '192.168.204.100', // the box's own LAN address, as the live policy knows it
  isOurServerAddress: async () => false,
  apacheInfo: () => ({ ports: [80, 443, APACHE], ok: true }),
  isDevServer: async () => true,
  ...over,
});

describe('the definition', () => {
  it('is an Engineering feature on in both editions, with routes and no stores', () => {
    expect(feature).toMatchObject({ id: 'api-client', group: 'eng', edition: 'both', defaultOn: { home: true, clean: true }, idea: 87 });
    expect(feature.routes).toBeTypeOf('function');
    expect(feature.stores).toEqual([]);
  });
});

describe('the request file', () => {
  it('reads a request and writes it back the same; lists its {{NAME}} values', () => {
    const r = req({ method: 'post', url: '{{BASE}}/users', headers: [{ name: 'Authorization', value: 'Bearer {{TOKEN}}' }], body: { type: 'json', text: '{"a":"{{TOKEN}}"}' } });
    expect(r.method).toBe('POST');
    expect(varsOf(r)).toEqual(['BASE', 'TOKEN']);
    expect(parseRequest(serializeRequest(r))).toEqual(r);
    expect(varsIn('{{lower}} {{ A }} {{OK}}')).toEqual(['OK']);
  });
  it('fills values and names a missing one without showing any', () => {
    expect(fill('a {{X}} b {{Y}}', { X: '1', Y: '2' })).toBe('a 1 b 2');
    expect(() => fill('{{NOPE}}', { OTHER: TOKEN })).toThrow(/No value for \{\{NOPE\}\}/);
    expect(() => fill('{{NOPE}}', { OTHER: TOKEN })).not.toThrow(new RegExp(TOKEN));
    expect(fill('{{__proto__}}x', {})).toBe('{{__proto__}}x');
  });
  it('refuses what is not a plain request', () => {
    const bad = (over: Record<string, unknown>, re: RegExp) => expect(() => req(over)).toThrow(re);
    bad({ method: 'TRACE' }, /method must be/);
    bad({ url: 'ftp://x' }, /must start with http/);
    bad({ url: 'http://x/\n' }, /control/);
    bad({ headers: [{ name: 'Host', value: 'x' }] }, /set by the runner/);
    bad({ headers: [{ name: 'Content-Length', value: '1' }] }, /set by the runner/);
    bad({ headers: [{ name: 'bad name', value: 'x' }] }, /characters a header name/);
    bad({ headers: [{ name: 'X-A', value: 'a\r\nB: c' }] }, /control/);
    bad({ headers: Array.from({ length: MAX_HEADERS + 1 }, (_, i) => ({ name: `X-${i}`, value: 'v' })) }, /at most/);
    bad({ method: 'GET', body: { type: 'text', text: 'x' } }, /can't have a body/);
    bad({ method: 'POST', body: { type: 'json', text: '{nope' } }, /not valid JSON/);
    bad({ method: 'POST', body: { type: 'text', text: 'x'.repeat(MAX_BODY + 1) } }, /longer than/);
    bad({ name: 'Bad Name' }, /lower-case/);
    expect(() => parseRequest('{nope')).toThrow(/not valid JSON/);
    expect(() => parseRequest({ ...req(), version: 3 })).toThrow(/version/);
    expect(() => parseRequest(serializeRequest(req()), 'other')).toThrow(/does not match/);
  });
});

describe('the files', () => {
  let tmp: string, proj: string;
  beforeAll(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwreq-'))); proj = path.join(tmp, 'api'); fs.mkdirSync(proj); });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  it('writes, lists, reads, refuses to replace unless told, and keeps the temporary file away', () => {
    expect(listRequests(proj)).toEqual([]);
    writeRequest(proj, 'one', serializeRequest(req({ name: 'one' })), false);
    expect(listRequests(proj)).toEqual([{ name: 'one', method: 'GET', url: 'http://127.0.0.1:1/x', sha: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(requestsDir(proj, true)).toBe(path.join(proj, 'requests')); // already there is fine
    expect(readRequest(proj, 'one').request.name).toBe('one');
    expect(() => writeRequest(proj, 'one', serializeRequest(req({ name: 'one' })), false)).toThrow(/already a request/);
    writeRequest(proj, 'one', serializeRequest(req({ name: 'one', url: 'http://127.0.0.1:1/y' })), true);
    expect(readRequest(proj, 'one').text).toContain('/y');
    expect(fs.readdirSync(path.join(proj, 'requests')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(() => writeRequest(proj, '../x', 'x', false)).toThrow(/lower-case/);
  });
  it('a write that fails (a full disk) closes the temporary file and removes it', () => {
    const opened: number[] = [];
    const realOpen = fs.openSync;
    const open = vi.spyOn(fs, 'openSync').mockImplementation(((...a: Parameters<typeof fs.openSync>) => { const fd = realOpen(...a); opened.push(fd); return fd; }) as typeof fs.openSync);
    const full = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementationOnce(() => { throw full; });
    const close = vi.spyOn(fs, 'closeSync');
    try {
      expect(() => writeRequest(proj, 'full', serializeRequest(req({ name: 'full' })), false)).toThrow(/no space left/);
      expect(opened).toHaveLength(1);
      expect(close).toHaveBeenCalledWith(opened[0]);
      expect(() => fs.fstatSync(opened[0])).toThrow(/EBADF/);
      expect(fs.readdirSync(path.join(proj, 'requests')).filter((f) => f.endsWith('.tmp') || f.startsWith('full'))).toEqual([]);
    } finally { open.mockRestore(); write.mockRestore(); close.mockRestore(); }
  });
  it('lists a broken file with its problem; ignores links; refuses a requests folder that is a link', () => {
    fs.writeFileSync(path.join(proj, 'requests', 'broken.request.json'), '{"version":1}');
    fs.writeFileSync(path.join(tmp, 'else.json'), serializeRequest(req({ name: 'else' })));
    fs.symlinkSync(path.join(tmp, 'else.json'), path.join(proj, 'requests', 'linked.request.json'));
    const l = listRequests(proj);
    expect(l.map((x) => x.name)).toEqual(['broken', 'one']);
    expect(l[0].problem).toBeTruthy();
    expect(() => readRequest(proj, 'linked')).toThrow(/link/);
    const p2 = path.join(tmp, 'blog');
    fs.mkdirSync(p2); fs.mkdirSync(path.join(tmp, 'outside'));
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(p2, 'requests'));
    expect(() => requestsDir(p2)).toThrow(/link or not a folder/);
    expect(() => writeRequest(p2, 'a', 'x', false)).toThrow(/link or not a folder/);
    expect(fs.readdirSync(path.join(tmp, 'outside'))).toEqual([]);
  });
  it('reads values only from a plain requests/.secrets.env, and keeps it out of git once a request uses values', () => {
    expect(readValues(proj)).toEqual({});
    fs.writeFileSync(path.join(proj, 'requests', '.secrets.env'), `TOKEN=${TOKEN}\nBASE = "http://127.0.0.1:9"\nlower=no\n`);
    expect(readValues(proj)).toEqual({ TOKEN, BASE: 'http://127.0.0.1:9' });
    fs.rmSync(path.join(proj, 'requests', '.secrets.env'));
    fs.symlinkSync(path.join(tmp, 'else.json'), path.join(proj, 'requests', '.secrets.env'));
    expect(readValues(proj)).toEqual({});
    expect(ensureIgnored(proj)).toBe('added');
    expect(fs.readFileSync(path.join(proj, '.gitignore'), 'utf8')).toBe('requests/.secrets.env\n');
    expect(ensureIgnored(proj)).toBe('already');
    fs.writeFileSync(path.join(proj, '.gitignore'), 'node_modules');
    expect(ensureIgnored(proj)).toBe('added');
    expect(fs.readFileSync(path.join(proj, '.gitignore'), 'utf8')).toBe('node_modules\nrequests/.secrets.env\n');
    const p3 = path.join(tmp, 'p3');
    fs.mkdirSync(p3);
    fs.symlinkSync(path.join(tmp, 'else.json'), path.join(p3, '.gitignore'));
    expect(ensureIgnored(p3)).toBe('refused');
    expect(fs.readFileSync(path.join(tmp, 'else.json'), 'utf8')).not.toContain('secrets.env');
  });
});

describe('where a request may go', () => {
  it('classifies addresses, including IPv4 inside IPv6', () => {
    const k = (ip: string) => classify(ip);
    expect([k('127.0.0.1'), k('::1'), k('::ffff:127.0.0.1')]).toEqual(['loopback', 'loopback', 'loopback']);
    expect([k('10.1.2.3'), k('172.16.0.1'), k('192.168.204.101'), k('100.64.0.1'), k('fd00::1'), k('::ffff:10.0.0.1')]).toEqual(Array(6).fill('private'));
    expect([k('169.254.169.254'), k('0.0.0.0'), k('224.0.0.1'), k('255.255.255.255'), k('fe80::1'), k('::'), k('ff02::1'), k('::ffff:169.254.169.254'), k('::ffff:a9fe:a9fe')]).toEqual(Array(9).fill('refused'));
    expect([k('8.8.8.8'), k('93.184.216.34'), k('2606:4700::1111'), k('172.32.0.1')]).toEqual(Array(4).fill('public'));
    expect(k('not an ip')).toBe('refused');
    // transition, compatible and site-local IPv6 forms are refused (or the IPv4 inside is judged)
    expect([k('::127.0.0.1'), k('::7f00:1'), k('2002:7f00:1::'), k('2002:a9fe:a9fe::'), k('2001::1'), k('fec0::1'), k('64:ff9b::7f00:1'), k('2001:db8::1'), k('100::1'), k('::ffff:0.0.0.0'), k('::ffff:0:0')]).toEqual(Array(11).fill('refused'));
    expect([k('::ffff:7f00:1'), k('0:0:0:0:0:0:0:1'), k('::ffff:93.184.216.34')]).toEqual(['loopback', 'loopback', 'public']);
  });
  it('refuses the metadata address, private networks, CodeWorks, services, system ports, a login in the address and off-limits names', async () => {
    const no = async (u: string, p = policy()) => (await checkUrl(new URL(u), p)).error;
    expect(await no('http://169.254.169.254/latest/meta-data/')).toMatch(/never sent to/);
    expect(await no('http://[::ffff:169.254.169.254]/')).toMatch(/never sent to/);
    expect(await no('http://10.0.0.5/')).toMatch(/private network/);
    expect(await no('http://192.168.203.1:8080/')).toMatch(/private network/);
    expect(await no('http://127.0.0.1:7650/')).toMatch(/CodeWorks itself/);
    expect(await no('http://127.0.0.1:7443/')).toMatch(/CodeWorks itself/);
    expect(await no('http://93.184.216.34:22/')).toMatch(/service/);
    expect(await no('http://127.0.0.1:3306/')).toMatch(/service/);
    expect(await no('http://127.0.0.1:80/')).toMatch(/below 1024/);
    // every usual mail, database and cache port, on a public host and on a listed server of ours alike
    const ours = policy({ isOurServerAddress: async () => true });
    for (const sp of [25, 110, 143, 465, 587, 993, 995, 2525, 1433, 1521, 3306, 5432, 6379, 9042, 11211, 26257, 27017, 27018, 27019, 33060]) {
      expect(await no(`http://93.184.216.34:${sp}/`), `port ${sp}`).toMatch(/service/);
      expect(await no(`http://192.168.203.1:${sp}/`, ours), `port ${sp}`).toMatch(/service/);
    }
    expect(await no('http://192.168.204.100:80/')).toMatch(/below 1024/); // the box's own LAN address is this machine
    expect(await no(`http://127.0.0.1:${APACHE}/`)).toMatch(/Apache site listens/);
    expect(await no(`http://[::1]:${APACHE}/`)).toMatch(/Apache site listens/);
    expect(await no(`http://192.168.204.100:${APACHE}/`)).toMatch(/Apache site listens/);
    expect(await no('http://127.0.0.1:7905/')).toMatch(/test copy/);
    expect(await no('https://93.184.216.34:7909/')).toMatch(/test copy/);
    expect(await no('http://user:pw@127.0.0.1:3000/')).toMatch(/user name or password/);
    expect(await no('ftp://127.0.0.1:3000/')).toMatch(/http and https/);
    expect(await no('http://nonexistent-host.invalid/')).toMatch(/Couldn't find/);
    // allowed: this box from 1024, a public address, and a private one only when the policy says it is ours
    expect(await no('http://127.0.0.1:3000/')).toBeNull();
    expect(await no('http://localhost:3000/')).toBeNull();
    expect(await no('https://93.184.216.34/')).toBeNull();
    expect(await no('http://192.168.203.1:8080/', policy({ isOurServerAddress: async (ip) => ip === '192.168.203.1' }))).toBeNull();
    expect(await no('http://192.168.203.101:8080/', policy({ isOurServerAddress: async (ip) => ip === '192.168.203.1' }))).toMatch(/private network/);
    expect(await no('http://192.168.204.100:3000/')).toBeNull();
  });
});

let server: http.Server;
let port = 0;
const seen: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
beforeAll(async () => {
  server = http.createServer((q, r) => {
    const chunks: Buffer[] = [];
    q.on('data', (c: Buffer) => chunks.push(c));
    q.on('end', () => {
      const u = q.url ?? '/';
      seen.push({ method: q.method ?? '', url: u, headers: q.headers, body: Buffer.concat(chunks).toString() });
      const esc = /^\/esc\/(php|go|py|upper)\/(pass|passcut|lay)$/.exec(u);
      if (esc) {
        const enc = escapedAs(ESC_VALUE, esc[1] as EscStyle);
        const body = esc[2] === 'pass' ? `{"k":"${enc}","pad":1,}`
          : esc[2] === 'passcut' ? `[\n{"k":"${enc}"},\n${'{"id":1,"name":"someone"},\n'.repeat(50_000)}`
            : `[{"k":"${enc}"},${'{"id":1,"name":"someone"},'.repeat(50_000)}`;
        r.writeHead(200, { 'content-type': 'application/json' });
        r.end(body);
        return;
      }
      const cut = /^\/cut\/(laid|laidesc|lines)$/.exec(u);
      if (cut) {
        // the known value starts 30 characters before the 20,000-byte read limit the test sets
        const v = cut[1] === 'laidesc' ? [...CUT_VALUE].map((c) => hex4(c)).join('') : CUT_VALUE;
        const lead = cut[1] === 'lines' ? 'short line\n' : '"aaaa",';
        const start = cut[1] === 'lines' ? '' : '[';
        let body = start;
        while (body.length + lead.length < 20_000 - (cut[1] === 'laidesc' ? 180 : 30) - 1) body += lead;
        body = body.padEnd(20_000 - (cut[1] === 'laidesc' ? 180 : 30) - 1, cut[1] === 'lines' ? 'x' : ' ');
        body += `"${v}"${cut[1] === 'lines' ? '\n' : ','}`.repeat(3);
        r.writeHead(200, { 'content-type': cut[1] === 'lines' ? 'text/plain' : 'application/json' });
        r.end(body);
        return;
      }
      if (u === '/hdr') {
        r.writeHead(200, `OK ${LOWER_VALUE}`, { 'content-type': 'text/plain', [`x-${LOWER_VALUE}`]: 'yes', 'x-long': `${'y'.repeat(590)}${CUT_VALUE.replace(/ /g, '-')}` });
        r.end('fine');
        return;
      }
      if (u === '/plain-escaped') { r.writeHead(200, { 'content-type': 'text/plain' }); r.end(`${' '.repeat(25)}{"k":"${[...CUT_VALUE].map((c) => hex4(c)).join('')}"}`); return; }
      if (u === '/html-echo') { r.writeHead(200, { 'content-type': 'text/html' }); r.end(`<p>you sent ${HTML_VALUE.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p><p>${Buffer.from(HTML_VALUE).toString('base64url')}</p>`); return; }
      if (u === '/json') { r.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sid=abc123456; HttpOnly', 'x-note': 'hi' }); r.end('{"users":[{"id":1,"name":"Ann"}],"total":1}'); return; }
      if (u === '/echo') { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ you: q.headers.authorization, body: Buffer.concat(chunks).toString() })); return; }
      if (u === '/leak') { r.writeHead(200, { 'content-type': 'text/plain', 'x-token': TOKEN }); r.end(`token ${TOKEN}\nkey ${KEY}\nfine line`); return; }
      if (u === '/forms') { const v = String(q.headers['x-secret'] ?? ''); r.writeHead(200, { 'content-type': 'text/plain' }); r.end(`a ${encodeURIComponent(v)}\nb ${encodeURIComponent(v).toLowerCase()}\nc ${Buffer.from(v).toString('base64').replace(/=+$/, '')}\nd ${JSON.stringify(v).slice(1, -1)}\nfine`); return; }
      if (u === '/straddle') { r.writeHead(200, { 'content-type': 'text/plain' }); r.end('x'.repeat(64 * 1024 - 3) + TOKEN + '\nmore'); return; }
      if (u === '/created') { r.writeHead(201, { 'content-type': 'application/json' }); r.end('{"id":9}'); return; }
      if (u === '/redir') { r.writeHead(302, { location: '/json' }); r.end(); return; }
      if (u === '/redir-other') { r.writeHead(302, { location: `http://localhost:${port}/json` }); r.end(); return; }
      if (u === '/redir-meta') { r.writeHead(302, { location: 'http://169.254.169.254/latest/' }); r.end(); return; }
      if (u === '/redir-cw') { r.writeHead(302, { location: 'http://127.0.0.1:7650/' }); r.end(); return; }
      if (u === '/loop') { r.writeHead(302, { location: '/loop' }); r.end(); return; }
      if (u === '/big') { r.writeHead(200, { 'content-type': 'text/plain' }); r.end('line of text\n'.repeat(200_000)); return; }
      if (u === '/longline') { r.writeHead(200, { 'content-type': 'text/plain' }); r.end(`short line\n${'w'.repeat(1500)} ${TOKEN}\nlast line`); return; }
      if (u === '/minified') { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify(Array.from({ length: 12_000 }, (_, i) => ({ id: i, name: `user${i}`, note: 'x'.repeat(10) })))); return; }
      if (u === '/minified-huge') { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify(Array.from({ length: 40_000 }, (_, i) => ({ id: i, name: `user${i}`, note: 'x'.repeat(10) })))); return; }
      if (u === '/dictish') { r.writeHead(200, { 'content-type': 'text/plain' }); r.end(`{note: ${'item, '.repeat(400)}login with open sesame: please, done}`); return; }
      if (u === '/nested-huge') { r.writeHead(200, { 'content-type': 'application/json' }); r.end('['.repeat(1_500_000)); return; }
      if (u === '/secret-huge') {
        // 3 MB of minified JSON on one line, with the known value and a key-shaped token near the shown part's end and deep in it
        const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => `{"id":${from + i},"name":"user${from + i}","note":"xxxxxxxxxx"}`).join(',');
        const secretRow = `{"pass":"${HUGE_SECRET}","gh":"${KEY_SHAPE}","say":"Bearer ${KEY_SHAPE}"}`;
        r.writeHead(200, { 'content-type': 'application/json' });
        r.end(`[${rows(0, 880)},${secretRow},${rows(880, 30)},${secretRow},${rows(910, 50_000)},${secretRow},${rows(60_000, 10)}]`);
        return;
      }
      if (u === '/escaped-huge') {
        // PHP writes '/' as '\/', Python and Go write some characters as \uXXXX: the known value must still be found
        const row = (i: number) => `{"id":${i},"name":"user${i}"}`;
        r.writeHead(200, { 'content-type': 'application/json' });
        r.end(`[{"note":"zq\\/Xv\\u003cWy\\u003e\\u0026Kp9\\u00e9"},${Array.from({ length: 60_000 }, (_, i) => row(i)).join(',')}]`);
        return;
      }
      if (u === '/phpish-huge') {
        r.writeHead(200, { 'content-type': 'text/plain' });
        r.end(`[client]\ndefine('DB_PASSWORD', 'Hunter2Secret9');\n{${'item, '.repeat(250_000)}}`);
        return;
      }
      if (u === '/plus-huge') { r.writeHead(200, { 'content-type': 'application/json' }); r.end(`["${'+'.repeat(2 * 1024 * 1024)}`); return; }
      if (u === '/deep-valid') { r.writeHead(200, { 'content-type': 'application/json' }); r.end(`${'['.repeat(4000)}1${']'.repeat(4000)}`); return; }
      if (u === '/lines-huge') { r.writeHead(200, { 'content-type': 'text/plain' }); r.end(`[${`${'a'.repeat(999)}\n`.repeat(1500)}`); return; }
      if (u === '/dictish-huge') { r.writeHead(200, { 'content-type': 'text/plain' }); r.end(`{note: login with open sesame: please, ${'item, '.repeat(250_000)}done}`); return; }
      if (u === '/bin') { r.writeHead(200, { 'content-type': 'application/octet-stream' }); r.end(Buffer.from([1, 2, 0, 3, 4])); return; }
      if (u === '/empty') { r.writeHead(204); r.end(); return; }
      if (u === '/hang') return; // never answers
      r.writeHead(404, { 'content-type': 'text/plain' }); r.end('nope');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => { server?.closeAllConnections(); await new Promise((r) => server.close(r)); });
const at = (p: string) => `http://127.0.0.1:${port}${p}`;
const run = (r: RequestFile, values: Record<string, string> = {}, extra: Partial<Parameters<typeof sendRequest>[1]> = {}) => sendRequest(r, { values, policy: policy(), timeoutMs: 3000, ...extra });
/** A call that changes something, confirmed: asked once (409), then sent with the fingerprint of what was asked about. */
const confirmed = async (r: RequestFile, values: Record<string, string> = {}) => {
  const q = await run(r, values).then(() => { throw new Error('it did not ask'); }, (e: RunError) => e);
  if (!(q instanceof RunError) || q.status !== 409) throw q;
  return run(r, values, { confirm: q.extra.fingerprint as string });
};

describe('Apache\'s ports', () => {
  let dir: string;
  beforeAll(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwapa-'))); });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = (name: string, files: Record<string, string>) => {
    const root = path.join(dir, name);
    for (const sub of ['conf-enabled', 'sites-enabled']) fs.mkdirSync(path.join(root, sub), { recursive: true });
    for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(root, f), t);
    return root;
  };
  it('reads Listen lines (ports.conf, conf-enabled, sites-enabled; with an address, IPv6, protocol) and the vhost ports; 80 and 443 always', () => {
    const root = make('full', {
      'ports.conf': 'Listen 8456\nListen 0.0.0.0:8457\n# Listen 8460\n<IfModule ssl_module>\n  Listen [::]:8458 https\n</IfModule>\n',
      'conf-enabled/extra.conf': 'Listen 8461\n',
      'sites-enabled/a.conf': '<VirtualHost *:8459>\nServerName a.test\n</VirtualHost>\nListen 8462\n',
    });
    const r = readApachePorts(root);
    expect(r.ok).toBe(true);
    expect(r.ports.sort((a, b) => a - b)).toEqual([80, 443, 8456, 8457, 8458, 8459, 8461, 8462]);
  });
  it('fails shut: an unreadable file, a missing folder, or no Listen line at all is not ok; no Apache folder at all is fine', () => {
    const unreadable = make('unreadable', { 'ports.conf': 'Listen 8470\n', 'sites-enabled/b.conf': '<VirtualHost *:8471>\n</VirtualHost>\n' });
    fs.chmodSync(path.join(unreadable, 'sites-enabled', 'b.conf'), 0o000);
    try {
      if (process.getuid?.() !== 0) expect(readApachePorts(unreadable).ok).toBe(false); // root can read anything
    } finally { fs.chmodSync(path.join(unreadable, 'sites-enabled', 'b.conf'), 0o644); }
    const noConfDir = make('noconf', { 'ports.conf': 'Listen 8472\n' });
    fs.rmSync(path.join(noConfDir, 'conf-enabled'), { recursive: true });
    expect(readApachePorts(noConfDir).ok).toBe(false);
    const noListen = make('nolisten', { 'sites-enabled/c.conf': '<VirtualHost *:8473>\n</VirtualHost>\n' });
    const nl = readApachePorts(noListen);
    expect(nl.ok).toBe(false);
    expect(nl.ports).toContain(8473);
    expect(readApachePorts(path.join(dir, 'does-not-exist'))).toEqual({ ports: [80, 443], ok: true });
  });
  it('the judge refuses a Listen-only port, and when the configuration could not be read only a recognised dev server passes on this machine', async () => {
    const info = readApachePorts(make('listenonly', { 'ports.conf': 'Listen 8480\n' }));
    const p = policy({ apacheInfo: () => info });
    expect((await judge('127.0.0.1', 'localhost', 8480, p)).error).toMatch(/Apache site listens/);
    expect((await judge('127.0.0.1', 'localhost', 8481, p)).error).toBeNull();
    const shut = policy({ apacheInfo: () => ({ ports: [80, 443], ok: false }), isDevServer: async (port) => port === 3000 });
    expect((await judge('127.0.0.1', 'localhost', 8481, shut)).error).toMatch(/could not be read in full/);
    expect((await judge('127.0.0.1', 'localhost', 3000, shut)).error).toBeNull();
    expect((await judge('93.184.216.34', 'example.test', 8481, shut)).error).toBeNull(); // outside the machine: unaffected
  });
  it('a name checked as this machine must still be this machine when the connection is made', async () => {
    const lookup = (host: string, mustBeOwn: boolean) => new Promise<Error | null>((resolve) => guardedLookup(policy(), 3000, mustBeOwn)(host, { all: true }, (e) => resolve(e)));
    expect(await lookup('93.184.216.34', false)).toBeNull();
    expect((await lookup('93.184.216.34', true))?.message).toMatch(/not this machine/);
    expect(await lookup('localhost', true)).toBeNull();
  });
});

describe('a real run', () => {
  it('sends a GET, lays the JSON out, and shows Set-Cookie and Authorization as bullets', async () => {
    const r = await run(req({ url: at('/json'), headers: [{ name: 'Authorization', value: 'Bearer {{TOKEN}}' }, { name: 'X-Mine', value: 'yes' }] }), { TOKEN });
    expect(r).toMatchObject({ status: 200, method: 'GET', body: { kind: 'json', truncated: false } });
    expect(r.body.text).toContain('"name": "Ann"');
    expect(r.responseHeaders.find((h) => h.name === 'set-cookie')?.value).toBe('••••');
    expect(r.responseHeaders.find((h) => h.name === 'x-note')?.value).toBe('hi');
    expect(r.requestHeaders.find((h) => h.name === 'Authorization')?.value).toBe('••••');
    expect(r.requestHeaders.find((h) => h.name === 'X-Mine')?.value).toBe('yes');
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(seen.at(-1)?.headers.authorization).toBe(`Bearer ${TOKEN}`); // the real request did carry it
    expect(seen.at(-1)?.headers['accept-encoding']).toBe('identity');
  });
  it('hides known values and key-shaped text everywhere in the answer, not only the headers', async () => {
    const r = await run(req({ url: at('/leak') }), { TOKEN: TOKEN });
    const all = JSON.stringify(r);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(KEY);
    expect(r.body.text).toContain('fine line');
    const echoed = await confirmed(req({ method: 'POST', url: at('/echo'), headers: [{ name: 'Authorization', value: 'Bearer {{TOKEN}}' }], body: { type: 'json', text: '{"t":"{{TOKEN}}"}' } }), { TOKEN });
    expect(JSON.stringify(echoed)).not.toContain(TOKEN);
    expect(echoed.body.text).toContain('••••');
  });
  it('a value in the address is hidden in what is shown, and a missing value is a 400 that names it', async () => {
    const r = await run(req({ url: `${at('/json')}?k={{TOKEN}}` }), { TOKEN });
    expect(r.url).not.toContain(TOKEN);
    await expect(run(req({ url: '{{BASE}}/json' }), {})).rejects.toMatchObject({ status: 400, message: expect.stringContaining('{{BASE}}') });
    expect((await run(req({ url: '{{BASE}}/json' }), { BASE: at('') })).status).toBe(200);
  });
  it('asks before a POST to this machine too, naming the address and port it goes to, and sends it once confirmed; a call to a public address asks first and sends nothing', async () => {
    const before = seen.length;
    const post = req({ method: 'POST', url: at('/created'), body: { type: 'json', text: '{"name":"Ann"}' } });
    const q = await run(post).catch((e: RunError) => e);
    expect(q).toMatchObject({ status: 409, extra: { needsConfirm: true, fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    expect((q as RunError).message).toContain(`(it goes to 127.0.0.1:${port})`);
    expect(seen.length).toBe(before);
    const ok = await run(post, {}, { confirm: (q as RunError).extra.fingerprint as string });
    expect(ok.status).toBe(201);
    expect(seen.at(-1)).toMatchObject({ method: 'POST', body: '{"name":"Ann"}' });
    expect(seen.at(-1)?.headers['content-type']).toBe('application/json');
    const asked = await run(req({ method: 'DELETE', url: 'https://93.184.216.34/users/1' })).catch((e: RunError) => e);
    expect(asked).toBeInstanceOf(RunError);
    expect(asked).toMatchObject({ status: 409, extra: { needsConfirm: true } });
    expect(seen.length).toBe(before + 1);
  });
  it('a confirmation is for the filled-in request: a value changed since asks again', async () => {
    const post = req({ method: 'POST', url: '{{BASE}}/created', headers: [{ name: 'X-Api-Key', value: '{{TOKEN}}' }], body: { type: 'text', text: 'x' } });
    const q = await run(post, { BASE: at(''), TOKEN }).catch((e: RunError) => e) as RunError;
    expect(q.status).toBe(409);
    const fp = q.extra.fingerprint as string;
    expect(JSON.stringify(q.extra)).not.toContain(TOKEN);
    await expect(run(post, { BASE: at(''), TOKEN: `${TOKEN}x` }, { confirm: fp })).rejects.toMatchObject({ status: 409 });
    await expect(run(post, { BASE: `http://localhost:${port}`, TOKEN }, { confirm: fp })).rejects.toMatchObject({ status: 409 });
    expect((await run(post, { BASE: at(''), TOKEN }, { confirm: fp })).status).toBe(201);
  });
  it('follows a GET redirect, never a POST one, refuses a hop to the metadata address or CodeWorks, and stops a loop', async () => {
    const f = await run(req({ url: at('/redir') }));
    expect(f).toMatchObject({ status: 200, redirects: [at('/json')] });
    const p = await confirmed(req({ method: 'POST', url: at('/redir') }));
    expect(p.status).toBe(302);
    expect(p.notes.join(' ')).toMatch(/not followed/);
    await expect(run(req({ url: at('/redir-meta') }))).rejects.toMatchObject({ status: 403, message: expect.stringContaining('never sent to') });
    await expect(run(req({ url: at('/redir-cw') }))).rejects.toMatchObject({ status: 403, message: expect.stringContaining('CodeWorks itself') });
    const loop = await run(req({ url: at('/loop') }));
    expect(loop.notes.join(' ')).toMatch(/More than 5 redirects/);
  });
  it('keeps the headers on a hop to the same site, and drops every header the person gave on a hop to another site', async () => {
    const hdrs = [{ name: 'Authorization', value: 'Bearer {{TOKEN}}' }, { name: 'X-Api-Key', value: '{{TOKEN}}' }, { name: 'X-Mine', value: 'plain' }];
    await run(req({ url: at('/redir'), headers: hdrs }), { TOKEN });
    const same = seen.filter((s) => s.url === '/json').at(-1)!;
    expect(same.headers['x-api-key']).toBe(TOKEN);
    const r = await run(req({ url: at('/redir-other'), headers: hdrs }), { TOKEN });
    const other = seen.filter((s) => s.url === '/json').at(-1)!;
    expect(other.headers.authorization).toBeUndefined();
    expect(other.headers['x-api-key']).toBeUndefined();
    expect(other.headers['x-mine']).toBeUndefined();
    expect(other.headers['user-agent']).toBe('CodeWorks-API-client');
    expect(r.notes.join(' ')).toMatch(/none of the headers you gave were sent there/);
  });
  it('on this machine only a dev server of this project is called (fail shut), and a change to it still asks; the same judge applies at connection time', async () => {
    const post = req({ method: 'POST', url: at('/created'), body: { type: 'text', text: 'x' } });
    await expect(run(post, {}, { policy: policy({ isDevServer: async () => false }) })).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/not a dev or preview server CodeWorks recognises as this project's/) });
    await expect(run(req({ url: at('/json') }), {}, { policy: policy({ isDevServer: async () => false }) })).rejects.toMatchObject({ status: 403 });
    const q = await run(post, {}, { policy: policy({ isDevServer: async () => true }) }).catch((e: RunError) => e) as RunError;
    expect(q).toMatchObject({ status: 409, extra: { needsConfirm: true } });
    expect((await run(post, {}, { policy: policy({ isDevServer: async () => true }), confirm: q.extra.fingerprint as string })).status).toBe(201);
    expect((await judge('127.0.0.1', 'localhost', 4321, policy({ isDevServer: async (n) => n === 4000 }))).error).toMatch(/not a dev or preview server/);
    expect((await judge('192.168.204.100', 'box.lan', 4321, policy({ isDevServer: async () => false }))).error).toMatch(/not a dev or preview server/);
    // guardedLookup judges what the name resolves to with the URL's port: loopback on a system or Apache port is refused whatever the name was
    const lookup = (host: string, port: number, p = policy()) => new Promise<Error | null>((resolve) => guardedLookup(p, port)(host, { all: true }, (e) => resolve(e)));
    expect((await lookup('localhost', 80))?.message).toMatch(/below 1024/);
    expect((await lookup('localhost', APACHE))?.message).toMatch(/Apache site listens/);
    expect((await lookup('localhost', 7907))?.message).toMatch(/test copy/);
    expect((await lookup('localhost', 7650))?.message).toMatch(/CodeWorks itself/);
    expect(await lookup('localhost', 3000)).toBeNull();
    expect((await judge('127.0.0.1', 'name.example', 22, policy())).error).toMatch(/service/);
    expect((await judge('10.1.1.1', 'name.example', 3000, policy())).error).toMatch(/private network/);
  });
  it('hides a value in its percent-encoded, JSON and base64 forms, and a value that straddles the cut', async () => {
    const SEC = 'p@ss word&x=1' + 'Z';
    const enc = encodeURIComponent(SEC);
    const b64 = Buffer.from(SEC).toString('base64').replace(/=+$/, '');
    const wrapped = await run(req({ url: at('/json') }), { SEC });
    expect(JSON.stringify(wrapped)).not.toContain(SEC);
    const r = await run(req({ url: at('/forms'), headers: [{ name: 'X-Secret', value: '{{SEC}}' }] }), { SEC });
    const all = JSON.stringify(r);
    for (const f of [SEC, enc, b64, enc.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())]) expect(all).not.toContain(f);
    expect(r.body.text).toContain('fine');
    const cut = await run(req({ url: at('/straddle') }), { SEC: TOKEN });
    expect(cut.body.text).not.toContain('tk_l');
    expect(cut.body.truncated).toBe(true);
    // an error message never carries a value either
    const ask = await run(req({ method: 'DELETE', url: 'https://93.184.216.34/{{SEC}}' }), { SEC: TOKEN }).catch((e: RunError) => e);
    expect(ask).toMatchObject({ status: 409 });
    expect((ask as Error).message).not.toContain(TOKEN);
  });
  it('caps what it reads and shows, shows binary as a size, handles an empty answer, and cuts off a server that never answers', async () => {
    const big = await run(req({ url: at('/big') }));
    expect(big.body.truncated).toBe(true);
    expect(big.body.text.length).toBeLessThanOrEqual(64 * 1024);
    expect(big.notes.join(' ')).toMatch(/longer than|first 64 KB/);
    const bin = await run(req({ url: at('/bin') }));
    expect(bin.body).toMatchObject({ kind: 'binary', text: '', bytes: 5 });
    expect((await run(req({ url: at('/empty') }))).body.kind).toBe('empty');
    const t0 = Date.now();
    await expect(run(req({ url: at('/hang') }), {}, { timeoutMs: 400 })).rejects.toMatchObject({ status: 504 });
    expect(Date.now() - t0).toBeLessThan(3000);
    const gone = http.createServer();
    await new Promise<void>((r) => gone.listen(0, '127.0.0.1', r));
    const closed = (gone.address() as AddressInfo).port;
    await new Promise((r) => gone.close(r));
    await expect(run(req({ url: `http://127.0.0.1:${closed}/x` }))).rejects.toMatchObject({ status: 502, message: expect.stringContaining('refused the connection') });
  });
  it('shows a 1 MB answer fast and over-long lines are hidden, never leaked', async () => {
    const started = Date.now();
    const big = await run(req({ url: at('/big') }));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(big.body.text.startsWith('line of text\nline of text')).toBe(true);
    const long = await run(req({ url: at('/longline') }));
    expect(long.body.text.split('\n')).toEqual(['short line', LONG_LINE, 'last line']);
    expect(long.body.text).not.toContain(TOKEN);
    expect(long.body.text).not.toContain('www');
  });
  it('a minified JSON answer over 256 KB, or cut off at 1 MB, is laid out, not hidden as one long line', async () => {
    const mid = await run(req({ url: at('/minified') }));
    expect(mid.body.kind).toBe('json');
    expect(mid.body.text).not.toContain(LONG_LINE);
    expect(mid.body.text).toContain('"name": "user0"');
    expect(mid.body.truncated).toBe(true);
    const huge = await run(req({ url: at('/minified-huge') }));
    expect(huge.notes.join(' ')).toMatch(/only the first part was read/);
    expect(huge.body.text).not.toContain(LONG_LINE);
    expect(huge.body.text).toContain('"name": "user0"');
    expect(huge.body.text.split('\n').every((l) => l.length <= 1000)).toBe(true);
  });
  it('a deeply nested answer cut off at 1 MB grows by a bounded amount per character, never by its depth', async () => {
    // Indentation stops at MAX_INDENT levels: a megabyte of '[' would otherwise grow quadratically before the size cut.
    const deep = '['.repeat(200_000);
    const laid = layOut(deep);
    expect(laid.length).toBeLessThanOrEqual(deep.length * (2 + 2 * MAX_INDENT));
    expect(laid.split('\n').every((l) => l.length <= 2 * MAX_INDENT + 1)).toBe(true);
    expect(layOut('{"a":{"b":[1,2]}}')).toBe('{\n  "a": {\n    "b": [\n      1,\n      2\n    ]\n  }\n}');
    const huge = await run(req({ url: at('/nested-huge') }));
    expect(huge.notes.join(' ')).toMatch(/only the first part was read/);
    expect(huge.body.truncated).toBe(true);
    expect(huge.body.text.length).toBeLessThanOrEqual(64 * 1024);
    expect(huge.body.text.split('\n').every((l) => l.length <= 1000)).toBe(true);
  });
  it('a several-MB minified answer cut off at 1 MB is laid out fast, only as far as it is shown, with no secret showing', async () => {
    const t0 = performance.now();
    const r = await run(req({ url: at('/secret-huge') }), { HUGE_SECRET });
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.notes.join(' ')).toMatch(/only the first part was read/);
    expect(r.body.truncated).toBe(true);
    expect(r.body.text.length).toBeLessThanOrEqual(64 * 1024);
    expect(r.body.text).toContain('"name": "user0"');
    expect(r.body.text).toContain('"name": "user879"'); // the shown part reaches the first secret row
    for (const leak of [HUGE_SECRET, 'sesame', KEY_SHAPE, KEY_SHAPE.slice(0, 12), KEY_SHAPE.slice(-12)]) expect(r.body.text).not.toContain(leak);
    // whole lines only: no line was cut (each laid-out row line is complete or absent)
    expect(r.body.text.split('\n').every((l) => l.length <= 1000)).toBe(true);
    expect(r.body.text.split('\n').filter((l) => /"note":/.test(l)).every((l) => /"note": "x{10}"/.test(l))).toBe(true);
  });
  it('a cut-off answer that escapes a known value (\\/ or \\uXXXX) still has it hidden', async () => {
    const r = await run(req({ url: at('/escaped-huge') }), { ESC: 'zq/Xv<Wy>&Kp9é' });
    expect(r.notes.join(' ')).toMatch(/only the first part was read/);
    expect(r.body.text).toContain('"name": "user0"');
    for (const leak of ['Xv', 'Kp9', 'zq\\/', 'u003c']) expect(r.body.text).not.toContain(leak);
  });
  it('a known value written with any JSON escapes (\\/, \\" or \\u0022, \\uXXXX in either case) is hidden on every path', async () => {
    for (const style of ['php', 'go', 'py', 'upper'] as const) {
      for (const mode of ['pass', 'passcut', 'lay'] as const) {
        const r = await run(req({ url: at(`/esc/${style}/${mode}`) }), { ESC: ESC_VALUE });
        for (const leak of ['Qz7', 'Mn4', 'Wv', 'Yp']) expect(r.body.text, `${style} ${mode}`).not.toContain(leak);
        if (mode !== 'pass') expect(r.notes.join(' '), `${style} ${mode}`).toMatch(/only the first part was read/);
      }
    }
  });
  it('a known value cut by the read limit never shows in part, laid out or not, escaped or not', async () => {
    for (const path of ['laid', 'laidesc', 'lines']) {
      const r = await run(req({ url: at(`/cut/${path}`) }), { CUT: CUT_VALUE }, { maxRead: 20_000 });
      expect(r.notes.join(' '), path).toMatch(/only the first part was read/);
      for (const leak of ['correct', 'horse', 'u0063', 'u006f']) expect(r.body.text, path).not.toContain(leak);
    }
  });
  it('known values are hidden in header names, whole header values and the status text', async () => {
    const r = await run(req({ url: at('/hdr') }), { LOW: LOWER_VALUE, CUT: CUT_VALUE.replace(/ /g, '-') });
    const all = JSON.stringify([r.statusText, r.responseHeaders]);
    for (const leak of [LOWER_VALUE, 'correct', 'xk7yp6']) expect(all).not.toContain(leak);
  });
  it('a known value written with JSON escapes in a text answer, as HTML entities or as base64url is hidden', async () => {
    const t = await run(req({ url: at('/plain-escaped') }), { CUT: CUT_VALUE });
    expect(t.body.text).not.toContain('u0063');
    expect(t.body.text).toContain('••••');
    const h = await run(req({ url: at('/html-echo') }), { HTML: HTML_VALUE });
    for (const leak of ['w0rd', Buffer.from(HTML_VALUE).toString('base64url').slice(0, 10)]) expect(h.body.text).not.toContain(leak);
  });
  it('in a cut-off answer only the over-long lines are laid out: a short line keeps its whole-line check', async () => {
    const r = await run(req({ url: at('/phpish-huge') }));
    expect(r.notes.join(' ')).toMatch(/only the first part was read/);
    expect(r.body.text.startsWith('[client]\n')).toBe(true);
    expect(r.body.text).not.toContain('Hunter2Secret9');
    expect(r.body.text).toContain('item,');
  });
  it('deeply nested JSON, many 1,000-character lines and one long run of a key-shape character are handled fast', async () => {
    const t0 = performance.now();
    const deep = await run(req({ url: at('/deep-valid') }));
    expect(deep.body.kind).toBe('json');
    expect(deep.body.text.length).toBeLessThanOrEqual(64 * 1024);
    expect(deep.body.text.split('\n').every((l) => l.length <= 2 * MAX_INDENT + 1)).toBe(true);
    const lines = await run(req({ url: at('/lines-huge') }));
    expect(lines.notes.join(' ')).toMatch(/only the first part was read/);
    expect(lines.body.text.split('\n').every((l) => l.length <= 1000)).toBe(true);
    // one long run a key-shape pattern would retry from every position (minutes on a megabyte): never masked whole
    const plus = await run(req({ url: at('/plus-huge') }));
    expect(plus.body.text).not.toContain('++'); // the one cut-off line is dropped or hidden whole
    expect(performance.now() - t0).toBeLessThan(2000);
  });
  it('a long non-JSON line that starts like JSON: a known value with a space or colon is hidden, and words stay apart', async () => {
    const known = { phrase: 'open sesame: please' };
    // Read whole and not cut off: shown as it came, so the long-line rule hides the line whole.
    const small = await run(req({ url: at('/dictish') }), known);
    expect(small.body.text).toBe(LONG_LINE);
    // Cut off at the read limit: laid out, with the known value hidden first and the spaces between words kept.
    const huge = await run(req({ url: at('/dictish-huge') }), known);
    expect(huge.notes.join(' ')).toMatch(/only the first part was read/);
    for (const leak of ['sesame', 'opensesame', 'please']) expect(huge.body.text).not.toContain(leak);
    expect(huge.body.text).toContain('login with');
    expect(huge.body.text).not.toContain(LONG_LINE);
  });
});

describe('the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string, proj: string;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwreqr-')));
    proj = path.join(root, 'api');
    fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
    t = makeCtx([root]);
    app = await buildApp(t.ctx, [async (a, c) => requestRoutes(() => policy(), { timeoutMs: 3000 })(a, c)]);
  }, 60_000);
  afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const call = async (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = browserHeaders(t)) => {
    const was = setViaApacheForTests(viaTestHeader);
    try { return await app.inject({ method, url, payload: payload as object, headers }); } finally { setViaApacheForTests(was); }
  };
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const shaOf = async (name: string) => (await call('GET', `/api/api-client/file?${q({ project: proj, name })}`)).json().sha as string;
  const runIt = async (name: string, extra: Record<string, unknown> = {}, headers?: Record<string, string>) => call('POST', '/api/api-client/run', { project: proj, name, sha: await shaOf(name).catch(() => 'x'), ...extra }, headers);
  const request = () => ({ method: 'GET', url: '{{BASE}}/json', headers: [{ name: 'Authorization', value: 'Bearer {{TOKEN}}' }] });

  it('saves only on the person\'s press, adds the secrets file to .gitignore, and lists values by name only', async () => {
    const noStamp = await call('POST', '/api/api-client/save', { project: proj, name: 'users', request: request() }, { cookie: t.cookie, 'x-csrf-token': t.csrf });
    expect(noStamp.statusCode).toBe(403);
    expect(fs.existsSync(path.join(proj, 'requests'))).toBe(false);
    const ok = await call('POST', '/api/api-client/save', { project: proj, name: 'users', request: request() });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ saved: 'requests/users.request.json', vars: ['BASE', 'TOKEN'], ignored: 'added' });
    expect(fs.readFileSync(path.join(proj, '.gitignore'), 'utf8')).toContain('requests/.secrets.env');
    expect((await call('POST', '/api/api-client/save', { project: proj, name: 'users', request: request() })).statusCode).toBe(409);
    expect((await call('POST', '/api/api-client/save', { project: proj, name: 'users', request: request(), overwrite: true })).statusCode).toBe(200);
    expect((await call('POST', '/api/api-client/save', { project: proj, name: 'Bad', request: request() })).statusCode).toBe(400);
    expect((await call('POST', '/api/api-client/save', { project: proj, name: 'x', request: { method: 'GET', url: 'ftp://x' } })).statusCode).toBe(400);
    fs.writeFileSync(path.join(proj, 'requests', '.secrets.env'), `TOKEN=${TOKEN}\nBASE=http://127.0.0.1:${port}\n`);
    const list = (await call('GET', `/api/api-client?${q({ project: proj })}`)).json();
    expect(list.requests).toEqual([{ name: 'users', method: 'GET', url: '{{BASE}}/json', sha: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(list.valueNames).toEqual(['TOKEN', 'BASE']);
    expect(JSON.stringify(list)).not.toContain(TOKEN);
    expect((await call('GET', `/api/api-client/file?${q({ project: proj, name: 'users' })}`)).json().vars).toEqual(['BASE', 'TOKEN']);
  });
  it('runs a saved request with the values filled in and answers masked data; needs the person\'s press', async () => {
    const r = await runIt('users');
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ status: 200, body: { kind: 'json' } });
    expect(r.body).not.toContain(TOKEN);
    expect((await runIt('users', {}, { cookie: t.cookie, 'x-csrf-token': t.csrf })).statusCode).toBe(403);
    expect((await runIt('nope')).statusCode).toBe(404);
  });
  it('answers a refusal in words: a missing value, a refused address, and a confirmation to ask for', async () => {
    fs.writeFileSync(path.join(proj, 'requests', '.secrets.env'), 'BASE=http://169.254.169.254\nTOKEN=abcdefgh\n');
    const meta = await runIt('users');
    expect(meta.statusCode).toBe(403);
    expect(meta.json().error).toMatch(/never sent to/);
    fs.rmSync(path.join(proj, 'requests', '.secrets.env'));
    const missing = await runIt('users');
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error).toMatch(/\{\{BASE\}\}/);
    await call('POST', '/api/api-client/save', { project: proj, name: 'del', request: { method: 'DELETE', url: 'https://93.184.216.34/u/1' } });
    const ask = await runIt('del');
    expect(ask.statusCode).toBe(409);
    expect(ask.json()).toMatchObject({ needsConfirm: true, code: 'needsConfirm' });
    const sha = await shaOf('del');
    expect(ask.json().sha).toBe(sha);
    // a confirmation is the fingerprint of the file that was shown: a plain true, or another file's, does not count
    for (const c of [true, 'yes', 'f'.repeat(64)]) expect((await runIt('del', { confirm: c })).statusCode).toBe(409);
  });
  it('the confirmation the route keeps is for the filled-in request it asked about: a .secrets.env changed since asks again, and it is used once', async () => {
    fs.writeFileSync(path.join(proj, 'requests', '.secrets.env'), `BASE=http://127.0.0.1:${port}\n`);
    await call('POST', '/api/api-client/save', { project: proj, name: 'mk', request: { method: 'POST', url: '{{BASE}}/created', body: { type: 'text', text: 'x' } } });
    const sha = await shaOf('mk');
    const ask = await runIt('mk');
    expect(ask.statusCode).toBe(409);
    expect(ask.json().fingerprint).toBeUndefined(); // kept by the server, never sent to the browser
    expect(ask.json().error).toContain(`(it goes to 127.0.0.1:${port})`);
    // the value changes between the question and the press: asked again, not sent
    fs.writeFileSync(path.join(proj, 'requests', '.secrets.env'), `BASE=http://localhost:${port}\n`);
    expect((await runIt('mk', { confirm: sha })).statusCode).toBe(409);
    fs.writeFileSync(path.join(proj, 'requests', '.secrets.env'), `BASE=http://127.0.0.1:${port}\n`);
    expect((await runIt('mk')).statusCode).toBe(409);
    const ok = await runIt('mk', { confirm: sha });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().status).toBe(201);
    expect((await runIt('mk', { confirm: sha })).statusCode).toBe(409); // one use
    fs.rmSync(path.join(proj, 'requests', '.secrets.env'));
  });
  it('runs only the file the person saw: a missing or old fingerprint is a 409 "changed", and the run adds .gitignore and warns about a tracked secrets file', async () => {
    fs.writeFileSync(path.join(proj, 'requests', '.secrets.env'), `TOKEN=${TOKEN}\nBASE=http://127.0.0.1:${port}\n`);
    const sha = await shaOf('users');
    for (const bad of [undefined, 'x', sha.replace(/./, (c) => (c === '0' ? '1' : '0'))]) {
      const r = await call('POST', '/api/api-client/run', { project: proj, name: 'users', ...(bad ? { sha: bad } : {}) });
      expect(r.statusCode).toBe(409);
      expect(r.json()).toMatchObject({ code: 'changed', changed: true });
    }
    fs.rmSync(path.join(proj, '.gitignore'), { force: true });
    fs.rmSync(path.join(proj, '.git'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: proj });
    execFileSync('git', ['add', '-f', 'requests/.secrets.env'], { cwd: proj });
    const ok = await runIt('users');
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().notes.join(' ')).toMatch(/added to \.gitignore/);
    expect(ok.json().notes.join(' ')).toMatch(/tracked by git/);
    expect(fs.readFileSync(path.join(proj, '.gitignore'), 'utf8')).toContain('requests/.secrets.env');
    execFileSync('git', ['rm', '-q', '--cached', 'requests/.secrets.env'], { cwd: proj });
    const clean = await runIt('users');
    expect(clean.json().notes.join(' ')).not.toMatch(/tracked by git/);
  });
  it('never runs more than three at once, even for a request with values (the git check between the count and the send)', async () => {
    await call('POST', '/api/api-client/save', { project: proj, name: 'slow', request: { method: 'GET', url: '{{BASE}}/hang' }, overwrite: true });
    fs.writeFileSync(path.join(proj, 'requests', '.secrets.env'), `BASE=http://127.0.0.1:${port}\n`);
    const sha = await shaOf('slow');
    const all = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/api/api-client/run', { project: proj, name: 'slow', sha })));
    const codes = all.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 429).length, codes.join(',')).toBe(2);
    fs.rmSync(path.join(proj, 'requests', '.secrets.env'));
  }, 20_000);
  it('refuses a folder outside the project roots, a project root, and no login', async () => {
    expect((await call('GET', `/api/api-client?${q({ project: os.tmpdir() })}`)).statusCode).toBe(400);
    expect((await call('GET', `/api/api-client?${q({ project: root })}`)).statusCode).toBe(400);
    const none = await app.inject({ method: 'GET', url: `/api/api-client?${q({ project: proj })}` });
    expect([401, 403]).toContain(none.statusCode);
  });
});
