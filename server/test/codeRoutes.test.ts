import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The proxy is another file's work (and has its own tests): here it only has to be asked to register.
const proxyCalls: unknown[][] = [];
vi.mock('../src/services/code/proxy.js', () => ({
  registerCodeProxy: async (...args: unknown[]) => { proxyCalls.push(args); },
}));
const { default: codeRoutes } = await import('../src/routes/code.js');

// The Code window's API routes (routes/code.ts), over a fake code-server program, a pins file of their own and a local
// web server standing in for Open VSX.

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const BASE = Buffer.from('test.base@1.0.0');
const MAIN = Buffer.from('test.main@2.0.0');

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let state: string;
let server: http.Server;
let port: number;
const saved: Record<string, string | undefined> = {};
const ENV = ['CODEWORKS_CODE_SERVER_BIN', 'CODEWORKS_CODE_SERVER_DATA', 'CODEWORKS_CODE_SERVER_PORT', 'CODEWORKS_CODE_PINS', 'CODEWORKS_CODE_VSIX_DIR'];

const ext = (id: string, version: string, buf: Buffer | null, over: Record<string, unknown> = {}) => ({
  id, name: id.split('.')[1], what: 'Does a thing.', version, platform: null,
  url: buf ? `https://open-vsx.org/api/${id}.vsix` : '', sha256: buf ? sha(buf) : '', licence: 'MIT', publisher: 'Test',
  publisherVerified: true, preinstall: false, dependsOn: [], checked: { on: '2026-10-30', notes: 'Fine.' }, ...over,
});

const call = (method: 'GET' | 'POST', url: string, o: { login?: boolean; csrf?: boolean } = {}) =>
  app.inject({ method, url, headers: o.login === false ? {} : { cookie: t.cookie, ...(o.csrf === false ? {} : { 'x-csrf-token': t.csrf }) } });

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwcoderoutes-')));
  state = path.join(root, 'state');
  fs.mkdirSync(state);
  const bin = path.join(root, 'fake-code-server');
  fs.writeFileSync(bin, `#!/bin/sh
S='${state}'
case " $* " in
  *" --version "*) echo "9.9.9 abc"; exit 0;;
  *" --list-extensions "*) [ -f "$S/list" ] && cat "$S/list"; exit 0;;
  *" --install-extension "*)
    next=0; file=''
    for a in "$@"; do if [ "$next" = 1 ]; then file="$a"; next=0; fi; [ "$a" = "--install-extension" ] && next=1; done
    c=$(cat "$file"); id=\${c%@*}
    touch "$S/list"; grep -v "^$id@" "$S/list" > "$S/list.new"; echo "$c" >> "$S/list.new"; mv "$S/list.new" "$S/list"; exit 0;;
  *" --uninstall-extension "*)
    next=0; id=''
    for a in "$@"; do if [ "$next" = 1 ]; then id="$a"; next=0; fi; [ "$a" = "--uninstall-extension" ] && next=1; done
    touch "$S/list"; grep -v "^$id@" "$S/list" > "$S/list.new"; mv "$S/list.new" "$S/list"; exit 0;;
esac
exit 2
`, { mode: 0o755 });
  const pinsFile = path.join(root, 'pins.json');
  fs.writeFileSync(pinsFile, JSON.stringify({
    codeServer: { version: '4.144.0', deb: { url: 'https://github.com/x/y.deb', sha256: 'a'.repeat(64) }, licence: 'MIT', copyright: 'c', home: 'https://github.com/coder/code-server' },
    extensions: [
      ext('test.base', '1.0.0', BASE),
      ext('test.main', '2.0.0', MAIN, { dependsOn: ['test.base'] }),
      ext('ms-vscode.cpptools', '1.0.0', BASE),
      ext('codeworks.codeworks-code', '0.0.0', null, { slot: 'repo' }),
    ],
  }));
  server = http.createServer((req, res) => {
    const f = req.url === '/test.base.vsix' ? BASE : req.url === '/test.main.vsix' ? MAIN : null;
    if (!f) { res.statusCode = 404; res.end('no'); return; }
    res.end(f);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;

  for (const k of ENV) saved[k] = process.env[k];
  process.env.CODEWORKS_CODE_SERVER_BIN = bin;
  process.env.CODEWORKS_CODE_SERVER_DATA = path.join(root, 'cs-data');
  process.env.CODEWORKS_CODE_SERVER_PORT = '1';
  process.env.CODEWORKS_CODE_PINS = pinsFile;
  // Its own download folder: another test file's installer clears the shared one at the start of each job.
  process.env.CODEWORKS_CODE_VSIX_DIR = path.join(root, 'vsix');
  // Open VSX's address goes to the local server (the installer uses the global fetch).
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', (u: unknown, init?: RequestInit) => real(String(u).replace('https://open-vsx.org/api/', `http://127.0.0.1:${port}/`), init));

  t = makeCtx();
  app = await buildApp(t.ctx, [codeRoutes]);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await app.close();
  await t.cleanup();
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(root, { recursive: true, force: true });
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});
beforeEach(() => { fs.rmSync(path.join(state, 'list'), { force: true }); });

describe('the Code routes', () => {
  it('register the proxy', async () => {
    await app.ready();
    expect(proxyCalls).toHaveLength(1);
    expect(proxyCalls[0][1]).toBe(t.ctx);
  });

  it('need a login, and a CSRF token to change anything', async () => {
    expect((await call('GET', '/api/code/status', { login: false })).statusCode).toBe(401);
    expect((await call('GET', '/api/code/extensions', { login: false })).statusCode).toBe(401);
    expect((await call('POST', '/api/code/extensions/test.base/install', { login: false })).statusCode).toBe(401);
    expect((await call('POST', '/api/code/extensions/test.base/install', { csrf: false })).statusCode).toBe(403);
    expect((await call('POST', '/api/code/extensions/test.base/uninstall', { csrf: false })).statusCode).toBe(403);
    expect(fs.existsSync(path.join(state, 'list'))).toBe(false);
  });

  it('GET /api/code/status has the contract shape', async () => {
    const r = await call('GET', '/api/code/status');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ installed: true, running: false, version: '9.9.9', pinnedVersion: '4.144.0', path: '/code-server/' });
  });

  it('GET /api/code/extensions lists items, others and busy; slot entries without a package are left out', async () => {
    fs.writeFileSync(path.join(state, 'list'), 'test.base@1.0.0\nelse.where@0.2.0\n');
    const r = await call('GET', '/api/code/extensions');
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.items.map((i: { id: string }) => i.id)).toEqual(['test.base', 'test.main', 'ms-vscode.cpptools']);
    expect(j.items[0]).toMatchObject({ id: 'test.base', version: '1.0.0', licence: 'MIT', installed: '1.0.0', dependsOn: [] });
    expect(j.items[1].installed).toBeNull();
    expect(j.others).toEqual([{ id: 'else.where', version: '0.2.0' }]);
    expect(j.busy).toBeNull();
  });

  it('install puts the dependency in first and answers { ok, items, others }', async () => {
    const r = await call('POST', '/api/code/extensions/test.main/install');
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.ok).toBe(true);
    expect(j.items.filter((i: { installed: string | null }) => i.installed).map((i: { id: string }) => i.id)).toEqual(['test.base', 'test.main']);
    expect(j.others).toEqual([]);
    expect(fs.readFileSync(path.join(state, 'list'), 'utf8').trim().split('\n')).toEqual(['test.base@1.0.0', 'test.main@2.0.0']);
  });

  it('uninstall answers the same shape, and refuses while something depends on it', async () => {
    fs.writeFileSync(path.join(state, 'list'), 'test.base@1.0.0\ntest.main@2.0.0\n');
    const no = await call('POST', '/api/code/extensions/test.base/uninstall');
    expect(no.statusCode).toBe(409);
    expect(no.json().error).toMatch(/needs it/);
    const ok = await call('POST', '/api/code/extensions/test.main/uninstall');
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, others: [] });
    expect(ok.json().items.find((i: { id: string }) => i.id === 'test.main').installed).toBeNull();
  });

  it('fits the error code to the problem, as { error }', async () => {
    const bad = await call('POST', '/api/code/extensions/not-an-id/install');
    expect(bad.statusCode).toBe(400);
    expect(typeof bad.json().error).toBe('string');
    expect((await call('POST', '/api/code/extensions/..%2Fetc.passwd/install')).statusCode).toBe(400);
    expect((await call('POST', '/api/code/extensions/nobody.here/install')).statusCode).toBe(404);
    expect((await call('POST', '/api/code/extensions/codeworks.codeworks-code/install')).statusCode).toBe(404);
    const ms = await call('POST', '/api/code/extensions/ms-vscode.cpptools/install');
    expect(ms.statusCode).toBe(403);
    expect(ms.json().error).toMatch(/never installs/);
    expect((await call('POST', '/api/code/extensions/nobody.here/uninstall')).statusCode).toBe(404);
    expect(fs.existsSync(path.join(state, 'list'))).toBe(false);
  });
});
