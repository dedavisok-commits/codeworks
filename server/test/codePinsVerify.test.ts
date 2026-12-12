import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMsOnly, main, readPins, recordUrl, report, under, verifyPins, type PinEntry, type PinsFile } from '../../scripts/code-pins-verify.ts';

/**
 * scripts/code-pins-verify.ts against a local stand-in for Open VSX (records, .sha256 files, packages, one redirect) and
 * for an author's release page. Nothing here reaches the internet.
 */

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const PKG_A = Buffer.from('package a, version 1.0.0');
const PKG_B = Buffer.from('package b, linux-x64, version 2.0.0');
const PKG_LLDB = Buffer.from('codelldb full package');
const DEB = Buffer.from('code-server deb');

let base = '';
let server: http.Server;
const hits: string[] = [];
/** Per-test overrides of what the stand-in answers. */
const over: { record?: Record<string, unknown>; sha?: Record<string, string>; body?: Record<string, Buffer>; redirect?: string } = {};

function rec(ns: string, name: string, version: string, platform: string | null, file: string, extra: Record<string, unknown> = {}) {
  const dir = `${base}/api/${ns}/${name}${platform ? `/${platform}` : ''}/${version}/file`;
  return {
    namespace: ns, name, version, targetPlatform: platform ?? 'universal', verified: true, preRelease: false, license: 'MIT',
    files: { download: `${dir}/${file}`, sha256: `${dir}/${file.replace(/\.vsix$/, '')}.sha256` },
    ...extra,
  };
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = req.url ?? '';
    hits.push(u);
    const send = (code: number, body: Buffer | string, type = 'application/octet-stream') => { res.writeHead(code, { 'content-type': type }); res.end(body); };
    const json = (o: unknown) => send(200, JSON.stringify(o), 'application/json');
    const records: Record<string, unknown> = {
      '/api/pub/a/1.0.0': rec('pub', 'a', '1.0.0', null, 'pub.a-1.0.0.vsix'),
      '/api/pub/b/linux-x64/2.0.0': rec('pub', 'b', '2.0.0', 'linux-x64', 'pub.b-2.0.0@linux-x64.vsix'),
      '/api/vadimcn/vscode-lldb/1.12.3': rec('vadimcn', 'vscode-lldb', '1.12.3', null, 'vadimcn.vscode-lldb-1.12.3.vsix'),
      ...over.record,
    };
    if (u in records) return records[u] ? json(records[u]) : send(404, 'no');
    const shas: Record<string, string> = {
      '/api/pub/a/1.0.0/file/pub.a-1.0.0.sha256': `${sha(PKG_A)}  pub.a-1.0.0.vsix\n`,
      '/api/pub/b/linux-x64/2.0.0/file/pub.b-2.0.0@linux-x64.sha256': sha(PKG_B),
      ...over.sha,
    };
    if (u in shas) return send(200, shas[u], 'text/plain');
    if (u === '/api/pub/a/1.0.0/file/pub.a-1.0.0.vsix') { res.writeHead(302, { location: over.redirect ?? '/storage/a.vsix' }); return res.end(); }
    const bodies: Record<string, Buffer> = {
      '/storage/a.vsix': PKG_A,
      '/api/pub/b/linux-x64/2.0.0/file/pub.b-2.0.0@linux-x64.vsix': PKG_B,
      '/gh/v1.12.3/codelldb-linux-x64.vsix': PKG_LLDB,
      '/cs/v4.144.0/code-server_4.144.0_amd64.deb': DEB,
      ...over.body,
    };
    if (u in bodies) return send(200, bodies[u]);
    send(404, 'not found');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

function entry(p: Partial<PinEntry> & { id: string }): PinEntry {
  return { version: '1.0.0', platform: null, url: '', sha256: '', licence: 'MIT', publisherVerified: true, dependsOn: [], ...p };
}
const A = () => entry({ id: 'pub.a', url: `${base}/api/pub/a/1.0.0/file/pub.a-1.0.0.vsix`, sha256: sha(PKG_A) });
const B = () => entry({ id: 'pub.b', version: '2.0.0', platform: 'linux-x64', url: `${base}/api/pub/b/linux-x64/2.0.0/file/pub.b-2.0.0@linux-x64.vsix`, sha256: sha(PKG_B), dependsOn: ['pub.a'] });
const pins = (exts: PinEntry[]): PinsFile => ({ codeServer: { version: '4.144.0', deb: { url: 'https://example.invalid/x.deb', sha256: '0'.repeat(64) } }, extensions: exts });
const run = (exts: PinEntry[], o: Parameters<typeof verifyPins>[1] = {}) =>
  verifyPins(pins(exts), { apiBase: base, authorReleases: { 'vadimcn.vscode-lldb': `${base.replace('127.0.0.1', 'localhost')}/gh/` }, ...o });

describe('code-pins-verify', () => {
  it('passes a good list: records, published sha256s and the downloads all match; a redirect is followed', async () => {
    const slot = entry({ id: 'codeworks.codeworks-editor', slot: 'repo' });
    const checks = await run([A(), B(), slot]);
    expect(checks.map((c) => [c.id, c.ok, c.problems])).toEqual([['pub.a', true, []], ['pub.b', true, []], ['codeworks.codeworks-editor', true, []]]);
    expect(checks[0].notes).toContain('download matches the pinned sha256');
    expect(checks[2].notes).toEqual(['slot entry, nothing to download yet']);
    expect(hits).toContain('/storage/a.vsix');
    expect(report(checks)).toMatch(/All 3 checked\.$/);
  });

  it('refuses an address that is not Open VSX (the Marketplace, or anyone else)', async () => {
    const market = entry({ id: 'pub.a', url: 'https://marketplace.visualstudio.com/_apis/public/gallery/publishers/pub/vsextensions/a/1.0.0/vspackage', sha256: sha(PKG_A) });
    const [c] = await run([market]);
    expect(c.ok).toBe(false);
    expect(c.problems[0]).toMatch(/not Open VSX's/);
  });

  it('refuses the Microsoft-only add-ons whatever the list says', async () => {
    expect(isMsOnly('ms-python.vscode-pylance')).toBe(true);
    expect(isMsOnly('ms-vscode.cpptools-extension-pack')).toBe(true);
    expect(isMsOnly('GitHub.copilot-chat')).toBe(true);
    expect(isMsOnly('ms-vscode-remote.remote-ssh')).toBe(true);
    expect(isMsOnly('ms-python.python')).toBe(false);
    const [c] = await run([entry({ id: 'ms-python.vscode-pylance', url: `${base}/api/x`, sha256: sha('x') })]);
    expect(c.ok).toBe(false);
    expect(c.problems[0]).toMatch(/Microsoft-only/);
  });

  it('fails a changed file: the served package is not the pinned one', async () => {
    over.body = { '/storage/a.vsix': Buffer.from('tampered') };
    try {
      const [c] = await run([A()]);
      expect(c.ok).toBe(false);
      expect(c.problems.join(' ')).toMatch(/downloaded file's sha256 is [0-9a-f]{64}, the list says/);
    } finally { over.body = undefined; }
  });

  it("fails when Open VSX's published sha256 is not the pinned one, and downloads nothing then", async () => {
    over.sha = { '/api/pub/a/1.0.0/file/pub.a-1.0.0.sha256': sha('other') };
    hits.length = 0;
    try {
      const [c] = await run([A()]);
      expect(c.ok).toBe(false);
      expect(c.problems.join(' ')).toMatch(/Open VSX's sha256 is/);
      expect(hits).not.toContain('/storage/a.vsix');
    } finally { over.sha = undefined; }
  });

  it('fails an unverified namespace, a pre-release, a different licence and a missing record', async () => {
    over.record = { '/api/pub/a/1.0.0': { ...rec('pub', 'a', '1.0.0', null, 'pub.a-1.0.0.vsix'), verified: false, preRelease: true, license: 'GPL-3.0' } };
    try {
      const [c] = await run([A()]);
      expect(c.ok).toBe(false);
      expect(c.problems).toEqual(expect.arrayContaining([
        expect.stringMatching(/publisher is verified; Open VSX says it is not/),
        'that version is a pre-release',
        expect.stringMatching(/licence on Open VSX is "GPL-3.0"/),
      ]));
    } finally { over.record = undefined; }
    const [gone] = await run([entry({ ...A(), version: '9.9.9' })]);
    expect(gone.problems[0]).toMatch(/Open VSX has no record of pub\.a 9\.9\.9 \(answered 404\)/);
  });

  it('fails a pinned address that is not the one Open VSX gives for that version', async () => {
    const [c] = await run([entry({ ...A(), url: `${base}/api/pub/a/1.0.0/file/other.vsix` })]);
    expect(c.ok).toBe(false);
    expect(c.problems.join(' ')).toMatch(/download address is .* not the pinned one/);
  });

  it('fails a dependency listed after the add-on that needs it, and an id listed twice', async () => {
    const checks = await run([B(), A(), A()], { download: false });
    expect(checks[0].problems).toContain('depends on pub.a, which is not listed earlier');
    expect(checks[2].problems).toContain('listed twice');
  });

  it("takes CodeLLDB's full package from its author's release page, and only that id from there", async () => {
    const lldb = entry({ id: 'vadimcn.vscode-lldb', version: '1.12.3', platform: 'linux-x64', url: `${base.replace('127.0.0.1', 'localhost')}/gh/v1.12.3/codelldb-linux-x64.vsix`, sha256: sha(PKG_LLDB) });
    const [ok] = await run([lldb]);
    expect([ok.ok, ok.problems]).toEqual([true, []]);
    expect(ok.notes.join(' ')).toMatch(/author's release page/);
    const [other] = await run([entry({ ...lldb, id: 'pub.a' })]);
    expect(other.ok).toBe(false);
    expect(other.problems[0]).toMatch(/not Open VSX's/);
  });

  it('with download off, checks the records and fetches no package', async () => {
    hits.length = 0;
    const checks = await run([A(), B()], { download: false });
    expect(checks.every((c) => c.ok)).toBe(true);
    expect(hits.some((h) => h.endsWith('.vsix'))).toBe(false);
  });

  it('builds record addresses and reads only a pins-shaped file', () => {
    expect(recordUrl('https://open-vsx.org', { id: 'ms-python.debugpy', version: '2026.6.0', platform: 'linux-x64' }))
      .toBe('https://open-vsx.org/api/ms-python/debugpy/linux-x64/2026.6.0');
    expect(recordUrl('https://open-vsx.org', { id: 'xdebug.php-debug', version: '1.40.2', platform: null }))
      .toBe('https://open-vsx.org/api/xdebug/php-debug/1.40.2');
    expect(() => readPins('{"extensions": []}')).toThrow(/not a pins file/);
    expect(readPins(JSON.stringify(pins([]))).extensions).toEqual([]);
  });

  it("with the .deb on, checks code-server's own package and only from its release page", async () => {
    const debPins = (url: string, sum: string): PinsFile => ({ codeServer: { version: '4.144.0', deb: { url, sha256: sum } }, extensions: [] });
    const o = { apiBase: base, withDeb: true, codeServerReleases: `${base}/cs/` };
    const good = await verifyPins(debPins(`${base}/cs/v4.144.0/code-server_4.144.0_amd64.deb`, sha(DEB)), o);
    expect([good[0].id, good[0].ok, good[0].problems]).toEqual(["code-server 4.144.0", true, []]);
    const changed = await verifyPins(debPins(`${base}/cs/v4.144.0/code-server_4.144.0_amd64.deb`, sha('other')), o);
    expect(changed[0].problems[0]).toMatch(/downloaded \.deb's sha256 is/);
    const elsewhere = await verifyPins(debPins(`${base}/storage/a.vsix`, sha(PKG_A)), o);
    expect(elsewhere[0].problems[0]).toMatch(/not code-server's own release page/);
  });

  it('reads an address the way it will be fetched: no climbing out of a release page, no lookalike host', () => {
    const gh = 'https://github.com/vadimcn/codelldb/releases/download/';
    expect(under(`${gh}v1.12.3/codelldb-linux-x64.vsix`, gh)).toBe(true);
    expect(under(`${gh}%2e%2e/%2e%2e/%2e%2e/%2e%2e/evil/r/releases/download/x.vsix`, gh)).toBe(false);
    expect(under(`${gh}%2E%2E/x.vsix`, gh)).toBe(false);
    expect(under(`${gh}../../evil/x.vsix`, gh)).toBe(false);
    expect(under(`${gh}v1%2fx.vsix`, gh)).toBe(false);
    expect(under('https://github.com.evil.com/vadimcn/codelldb/releases/download/x.vsix', gh)).toBe(false);
    expect(under('https://user@github.com/vadimcn/codelldb/releases/download/x.vsix', gh)).toBe(false);
    expect(under('https://open-vsx.org.evil.com/api/x', 'https://open-vsx.org/')).toBe(false);
    expect(under('not a url', gh)).toBe(false);
  });

  it('refuses a climb out of the release page in a real entry and in the .deb', async () => {
    const gh = `${base.replace('127.0.0.1', 'localhost')}/gh/`;
    const [c] = await run([entry({ id: 'vadimcn.vscode-lldb', version: '1.12.3', url: `${gh}%2e%2e/storage/a.vsix`, sha256: sha(PKG_A) })]);
    expect(c.problems[0]).toMatch(/not Open VSX's/);
    const deb = await verifyPins({ codeServer: { version: '4.144.0', deb: { url: `${base}/cs/%2e%2e/storage/a.vsix`, sha256: sha(PKG_A) } }, extensions: [] }, { apiBase: base, withDeb: true, codeServerReleases: `${base}/cs/` });
    expect(deb[0].problems[0]).toMatch(/not code-server's own release page/);
  });

  it('holds slot entries to the known slot id, the value "repo" and an https address', async () => {
    const [plain] = await run([entry({ id: 'codeworks.codeworks-editor', slot: 'repo', url: 'http://example.com/x.vsix', sha256: sha('x') })]);
    expect(plain.problems[0]).toMatch(/slot entry's address must be https/);
    const [other] = await run([entry({ id: 'pub.x', slot: 'repo', url: 'https://example.com/x.vsix', sha256: sha('x') })]);
    expect(other.problems).toContain('only codeworks.codeworks-editor may be a slot entry');
    const [odd] = await run([entry({ id: 'pub.a', slot: 'mirror', url: 'https://example.com/x.vsix', sha256: sha('x') })]);
    expect(odd.problems).toContain('slot, when given, must be "repo"');
  });

  it('refuses a redirect to plain http', async () => {
    over.redirect = 'http://example.invalid/a.vsix';
    try {
      const [c] = await run([A()]);
      expect(c.problems.join(' ')).toMatch(/download failed: not an https address: http:\/\/example\.invalid/);
    } finally { over.redirect = undefined; }
  });

  it('fails one entry, not the run, on a missing field, a bad version or a network error', async () => {
    const noLicence = { ...A() } as Partial<PinEntry>;
    delete noLicence.licence;
    const broken: typeof fetch = async (u) => { if (String(u).includes('/pub/b/')) throw new Error('connection reset'); return fetch(u); };
    const checks = await run([noLicence as PinEntry, entry({ ...A(), id: 'pub.c', version: '../1' }), B(), entry({ ...A(), id: 'pub.d' })], { fetch: broken, download: false });
    expect(checks[0].problems).toContain('licence must be text');
    expect(checks[1].problems).toContain('version must be a plain version like 1.2.3');
    expect(checks[2].problems).toEqual(['could not be checked: connection reset']);
    expect(checks.length).toBe(4);
    const deb = await verifyPins({ codeServer: { version: '4.144.0' }, extensions: [] } as unknown as PinsFile, { apiBase: base, withDeb: true });
    expect(deb[0].problems).toEqual(['codeServer.deb needs a url and a 64-hex sha256']);
  });

  it('exits 0 when every check passes, 1 when one fails, 2 when the file is not a pins file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-'));
    const file = (name: string, body: string) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
    const out: string[] = [];
    const o = { apiBase: base, authorReleases: {} };
    expect(await main([file('good.json', JSON.stringify(pins([A()])))], o, (s) => out.push(s))).toBe(0);
    expect(await main([file('bad.json', JSON.stringify(pins([entry({ ...A(), sha256: sha('other') })])))], o, (s) => out.push(s))).toBe(1);
    expect(await main([file('broken.json', '{ not json')], o, (s) => out.push(s))).toBe(2);
    expect(await main([file('shape.json', '{"extensions": []}')], o, (s) => out.push(s))).toBe(2);
    expect(await main([path.join(dir, 'missing.json')], o, (s) => out.push(s))).toBe(2);
    expect(out[0]).toMatch(/All 1 checked\./);
  });
});
