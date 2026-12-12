import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { PinsError, loadPins, type PinnedExtension, type Pins } from '../src/services/code/pins.js';
import { CodeExtError, MS_ONLY, installExtension, isMsOnly, listExtensions, uninstallExtension } from '../src/services/code/extensions.js';
import { codeStatus } from '../src/services/code/status.js';

// The Code window's pins file loader, add-on installer and status (services/code/*), against a fake code-server program
// (a small script that records what it was asked) and a local web server standing in for Open VSX.

const sha = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest('hex');
const GOOD_SHA = 'a'.repeat(64);

let root: string;
let state: string;
let bin: string;
let server: http.Server;
let base: string;
let hits: string[] = [];
const saved = { vsix: process.env.CODEWORKS_CODE_VSIX_DIR, data: process.env.CODEWORKS_CODE_SERVER_DATA, port: process.env.CODEWORKS_CODE_SERVER_PORT, bin: process.env.CODEWORKS_CODE_SERVER_BIN };

/** What the fake Open VSX serves: the "package" is just the text "id@version", which the fake program reads back. */
const FILES: Record<string, Buffer> = {
  '/base.vsix': Buffer.from('test.base@1.0.0'),
  '/main.vsix': Buffer.from('test.main@2.0.0'),
  '/broken.vsix': Buffer.from('FAIL test.broken@1.0.0'),
  '/big.vsix': Buffer.alloc(5000, 1),
};

const entry = (id: string, file: string, over: Partial<PinnedExtension> = {}): PinnedExtension => ({
  id, name: id.split('.')[1], what: 'Does a thing.', version: id === 'test.main' ? '2.0.0' : '1.0.0', platform: null,
  url: `https://open-vsx.org/api${file}`, sha256: FILES[file] ? sha(FILES[file]) : GOOD_SHA, licence: 'MIT',
  publisher: 'Test', publisherVerified: true, preinstall: false, dependsOn: [], checked: { on: '2026-10-30', notes: 'Fine.' }, ...over,
});

const pins = (extensions: PinnedExtension[]): Pins => ({
  codeServer: { version: '4.144.0', deb: { url: 'https://github.com/x/y.deb', sha256: GOOD_SHA }, licence: 'MIT', copyright: 'c', home: 'https://github.com/coder/code-server' },
  extensions,
});

const LIST: PinnedExtension[] = [
  entry('test.base', '/base.vsix'),
  entry('test.main', '/main.vsix', { dependsOn: ['test.base'] }),
  entry('test.badsha', '/base.vsix', { sha256: 'b'.repeat(64) }),
  entry('test.gone', '/missing.vsix'),
  entry('test.broken', '/broken.vsix'),
  entry('test.big', '/big.vsix'),
  entry('ms-python.vscode-pylance', '/base.vsix'),
  entry('codeworks.codeworks-editor', '', { slot: 'repo', url: '', sha256: '' }),
];

/** fetch that sends the Open VSX address to the local server, and records what was asked. */
const localFetch: typeof fetch = (input, init) => {
  const u = String(input);
  hits.push(u);
  return fetch(u.replace('https://open-vsx.org/api', base), init);
};

const argv = () => (fs.existsSync(path.join(state, 'argv.log')) ? fs.readFileSync(path.join(state, 'argv.log'), 'utf8').trim().split('\n').filter(Boolean) : []);
const setInstalled = (...lines: string[]) => fs.writeFileSync(path.join(state, 'list'), lines.map((l) => l + '\n').join(''));
const vsixLeft = () => { const d = path.join(root, 'vsix'); return fs.existsSync(d) ? fs.readdirSync(d) : []; };

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwcode-')));
  state = path.join(root, 'state');
  fs.mkdirSync(state);
  bin = path.join(root, 'fake-code-server');
  fs.writeFileSync(bin, `#!/bin/sh
S='${state}'
echo "$@" >> "$S/argv.log"
echo "gallery=$EXTENSIONS_GALLERY" >> "$S/env.log"
case " $* " in
  *" --version "*) echo "9.9.9 abc123 with Code 1.9.9"; exit 0;;
  *" --list-extensions "*) [ -f "$S/list" ] && cat "$S/list"; exit 0;;
  *" --install-extension "*)
    next=0; file=''
    for a in "$@"; do if [ "$next" = 1 ]; then file="$a"; next=0; fi; [ "$a" = "--install-extension" ] && next=1; done
    c=$(cat "$file")
    case "$c" in FAIL*) echo "boom: cannot install" >&2; exit 1;; esac
    id=\${c%@*}
    touch "$S/list"; grep -v "^$id@" "$S/list" > "$S/list.new"; echo "$c" >> "$S/list.new"; mv "$S/list.new" "$S/list"
    exit 0;;
  *" --uninstall-extension "*)
    next=0; id=''
    for a in "$@"; do if [ "$next" = 1 ]; then id="$a"; next=0; fi; [ "$a" = "--uninstall-extension" ] && next=1; done
    touch "$S/list"; grep -v "^$id@" "$S/list" > "$S/list.new"; mv "$S/list.new" "$S/list"
    exit 0;;
esac
exit 2
`, { mode: 0o755 });
  server = http.createServer((req, res) => {
    const f = FILES[req.url ?? ''];
    if (!f) { res.statusCode = 404; res.end('no'); return; }
    res.setHeader('content-length', f.length);
    res.end(f);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.CODEWORKS_CODE_SERVER_DATA = path.join(root, 'cs-data');
  // Its own download folder: another test file's installer clears the shared one at the start of each job.
  process.env.CODEWORKS_CODE_VSIX_DIR = path.join(root, 'vsix');
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(root, { recursive: true, force: true });
  for (const [k, v] of [['CODEWORKS_CODE_VSIX_DIR', saved.vsix], ['CODEWORKS_CODE_SERVER_DATA', saved.data], ['CODEWORKS_CODE_SERVER_PORT', saved.port], ['CODEWORKS_CODE_SERVER_BIN', saved.bin]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
beforeEach(() => {
  hits = [];
  for (const f of ['list', 'argv.log', 'env.log']) fs.rmSync(path.join(state, f), { force: true });
});

describe('the pins file loader', () => {
  const write = (name: string, j: unknown) => { const f = path.join(root, name); fs.writeFileSync(f, typeof j === 'string' ? j : JSON.stringify(j)); return f; };
  const good = () => JSON.parse(JSON.stringify(pins([entry('test.base', '/base.vsix'), entry('test.main', '/main.vsix', { dependsOn: ['test.base'] }), entry('codeworks.codeworks-editor', '', { slot: 'repo', url: '', sha256: '' })])));
  const withExt = (i: number, over: Record<string, unknown>) => { const p = good(); Object.assign(p.extensions[i], over); return p; };

  it('reads a good file, a slot entry with empty url and sha256 included', () => {
    const p = loadPins(write('good.json', good()));
    expect(p.codeServer.version).toBe('4.144.0');
    expect(p.extensions.map((e) => e.id)).toEqual(['test.base', 'test.main', 'codeworks.codeworks-editor']);
    expect(p.extensions[2].slot).toBe('repo');
  });
  it('takes CodeLLDB from its author\'s release page, that id only', () => {
    const p = loadPins(write('lldb.json', withExt(1, { id: 'vadimcn.vscode-lldb', dependsOn: [], url: 'https://github.com/vadimcn/codelldb/releases/download/v1.12.3/codelldb-linux-x64.vsix' })));
    expect(p.extensions[1].url).toContain('codelldb-linux-x64.vsix');
  });
  it('says in plain words what is wrong', () => {
    const bad: Array<[string, unknown, RegExp]> = [
      ['not json', '{nope', /not valid JSON/],
      ['not an object', [], /must be an object/],
      ['no codeServer', { extensions: [] }, /"codeServer" is missing/],
      ['bad deb sha', (() => { const p = good(); p.codeServer.deb.sha256 = 'xyz'; return p; })(), /deb\.sha256 must be 64 hex/],
      ['extensions not a list', { ...good(), extensions: {} }, /"extensions" must be a list/],
      ['uppercase id', withExt(0, { id: 'Test.Base' }), /id must be "publisher\.name"/],
      ['id without publisher', withExt(0, { id: 'base' }), /id must be "publisher\.name"/],
      ['duplicate id', withExt(1, { id: 'test.base', dependsOn: [] }), /listed twice/],
      ['short sha', withExt(0, { sha256: 'abc' }), /sha256 must be 64 hex/],
      ['upper-case sha', withExt(0, { sha256: 'A'.repeat(64) }), /sha256 must be 64 hex/],
      ['non-Open-VSX url', withExt(0, { url: 'https://example.com/a.vsix' }), /url must start with https:\/\/open-vsx\.org\//],
      ['http url', withExt(0, { url: 'http://open-vsx.org/a.vsix' }), /url must start with/],
      ['empty url on a normal entry', withExt(0, { url: '' }), /url must start with/],
      ['dependency listed later', (() => { const p = good(); p.extensions.reverse(); return p; })(), /must be listed earlier/],
      ['dependency not listed', withExt(1, { dependsOn: ['nobody.here'] }), /nobody\.here/],
      ['missing name', withExt(0, { name: '' }), /name must be some text/],
      ['a version that is a path', withExt(0, { version: '../1.0' }), /version may hold only/],
      ['the author release page, for another id', withExt(0, { url: 'https://github.com/vadimcn/codelldb/releases/download/v1/a.vsix' }), /url must start with/],
      ['climbing out of the author release page', withExt(0, { id: 'vadimcn.vscode-lldb', url: 'https://github.com/vadimcn/codelldb/releases/download/%2e%2e/%2e%2e/evil.vsix' }), /url must start with/],
      ['the same, with plain dots', withExt(0, { id: 'vadimcn.vscode-lldb', url: 'https://github.com/vadimcn/codelldb/releases/download/../evil.vsix' }), /url must start with/],
      ['bad platform', withExt(0, { platform: 5 }), /platform/],
      ['bad boolean', withExt(0, { preinstall: 'yes' }), /preinstall must be true or false/],
      ['bad slot', withExt(0, { slot: 'other' }), /slot, when given/],
      ['no review', withExt(0, { checked: { on: '2026-10-30' } }), /checked must hold/],
    ];
    for (const [name, j, re] of bad) {
      let err: unknown;
      try { loadPins(write('bad.json', j as object)); } catch (e) { err = e; }
      expect(err, name).toBeInstanceOf(PinsError);
      expect((err as Error).message, name).toMatch(re);
    }
    expect(() => loadPins(path.join(root, 'missing.json'))).toThrow(/can't be read/);
  });
});

describe('Microsoft-only add-ons', () => {
  it('are recognised by id, in any letter case', () => {
    for (const id of ['ms-vscode.cpptools', 'MS-VSCODE.cpptools-extension-pack', 'ms-python.vscode-pylance', 'ms-dotnettools.csdevkit', 'ms-vscode-remote.remote-ssh', 'ms-vsliveshare.vsliveshare', 'GitHub.copilot', 'github.copilot-chat', 'ms-vscode.remote-explorer']) expect(isMsOnly(id), id).toBe(true);
    for (const id of ['ms-python.python', 'ms-python.debugpy', 'llvm-vs-code-extensions.vscode-clangd', 'xdebug.php-debug', 'anthropic.claude-code']) expect(isMsOnly(id), id).toBe(false);
    expect(MS_ONLY.length).toBeGreaterThanOrEqual(7);
  });
});

describe('the installer', () => {
  const o = () => ({ pins: pins(LIST), bin, fetch: localFetch });

  it('installs a listed add-on: downloads, checks, runs the program with the contract flags, removes the file', async () => {
    const r = await installExtension('test.base', o());
    expect(argv().filter((l) => l.includes('--install-extension'))).toHaveLength(1);
    // Never the open store: an add-on's extension pack is not followed, and every run names a config, so none is written.
    expect(new Set(fs.readFileSync(path.join(state, 'env.log'), 'utf8').trim().split('\n'))).toEqual(new Set(['gallery={}']));
    for (const l of argv()) expect(l).toMatch(/^--config \/dev\/null /);
    const line = argv().find((l) => l.includes('--install-extension'))!;
    expect(line).toContain(`--extensions-dir ${path.join(root, 'cs-data', 'extensions')}`);
    expect(line).toContain(`--user-data-dir ${path.join(root, 'cs-data')}`);
    expect(line).toMatch(/--install-extension \S+test\.base-1\.0\.0\.vsix --force$/);
    expect(line).toContain(path.join(root, 'vsix') + path.sep);
    expect(r.items.find((i) => i.id === 'test.base')!.installed).toBe('1.0.0');
    expect(r.items.find((i) => i.id === 'test.main')!.installed).toBeNull();
    expect(r.busy).toBeNull();
    expect(vsixLeft()).toEqual([]);
  });

  it('installs dependencies first, recursively, and leaves a dependency that is already there alone', async () => {
    await installExtension('test.main', o());
    const installs = argv().filter((l) => l.includes('--install-extension')).map((l) => (l.match(/(test\.\w+)-/) ?? [])[1]);
    expect(installs).toEqual(['test.base', 'test.main']);
    expect(vsixLeft()).toEqual([]);

    fs.rmSync(path.join(state, 'argv.log'));
    setInstalled('test.base@1.0.0');
    await installExtension('test.main', o());
    expect(argv().filter((l) => l.includes('--install-extension')).map((l) => (l.match(/(test\.\w+)-/) ?? [])[1])).toEqual(['test.main']);
  });

  it('does nothing again for an add-on already at its pinned version', async () => {
    setInstalled('test.base@1.0.0');
    await installExtension('test.base', o());
    expect(hits).toEqual([]);
  });

  it('refuses a sha256 mismatch, naming both values, and leaves nothing behind', async () => {
    const err = await installExtension('test.badsha', o()).catch((e) => e);
    expect(err).toBeInstanceOf(CodeExtError);
    expect(err.status).toBe(502);
    expect(err.message).toContain(sha(FILES['/base.vsix']));
    expect(err.message).toContain('b'.repeat(64));
    expect(argv().some((l) => l.includes('--install-extension'))).toBe(false);
    expect(vsixLeft()).toEqual([]);
  });

  it('reports a failed download (404) and a failed install, and cleans up after both', async () => {
    const gone = await installExtension('test.gone', o()).catch((e) => e);
    expect(gone.status).toBe(502);
    expect(gone.message).toMatch(/404/);
    const broken = await installExtension('test.broken', o()).catch((e) => e);
    expect(broken.status).toBe(502);
    expect(broken.message).toContain('boom: cannot install');
    expect(vsixLeft()).toEqual([]);
  });

  it('stops a download over the size cap', async () => {
    const err = await installExtension('test.big', { ...o(), maxBytes: 1000 }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/200 MB/);
    expect(vsixLeft()).toEqual([]);
  });

  it('stops a download that takes too long', async () => {
    const hang: typeof fetch = (_u, init) => new Promise((_res, rej) => { init?.signal?.addEventListener('abort', () => rej(init.signal!.reason)); });
    const err = await installExtension('test.base', { ...o(), fetch: hang, downloadMs: 50 }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/took too long/);
    expect(vsixLeft()).toEqual([]);
  });

  it('refuses ids that are not listed (404) and Microsoft-only ones even though listed (403), without downloading', async () => {
    const no = await installExtension('nobody.here', o()).catch((e) => e);
    expect(no.status).toBe(404);
    const ms = await installExtension('ms-python.vscode-pylance', o()).catch((e) => e);
    expect(ms.status).toBe(403);
    const ms2 = await installExtension('GitHub.Copilot', o()).catch((e) => e);
    expect(ms2.status).toBe(403);
    const slot = await installExtension('codeworks.codeworks-editor', o()).catch((e) => e);
    expect(slot.status).toBe(404);
    expect(hits).toEqual([]);
  });

  it('refuses an add-on that depends on a Microsoft-only one', async () => {
    const p = pins([LIST[6], entry('test.needsms', '/base.vsix', { dependsOn: ['ms-python.vscode-pylance'] })]);
    const err = await installExtension('test.needsms', { ...o(), pins: p }).catch((e) => e);
    expect(err.status).toBe(403);
    expect(hits).toEqual([]);
  });

  it('takes one job at a time: a second call while one runs is a 409, then work resumes', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const slow: typeof fetch = async (u, init) => { await gate; return localFetch(u, init); };
    const first = installExtension('test.base', { ...o(), fetch: slow });
    await new Promise((r) => setTimeout(r, 20));
    expect((await listExtensions(o())).busy).toBe('test.base');
    const second = await installExtension('test.main', o()).catch((e) => e);
    expect(second).toBeInstanceOf(CodeExtError);
    expect(second.status).toBe(409);
    const third = await uninstallExtension('test.base', o()).catch((e) => e);
    expect(third.status).toBe(409);
    release();
    await first;
    expect((await listExtensions(o())).busy).toBeNull();
    await expect(installExtension('test.main', o())).resolves.toBeTruthy();
  });

  it('lists the checked add-ons with what is installed, others apart, slot entries without a package hidden', async () => {
    setInstalled('test.base@1.0.0', 'Other.Thing@3.1.4', 'some.thing-else@0.1.0');
    const r = await listExtensions(o());
    expect(r.items.map((i) => i.id)).not.toContain('codeworks.codeworks-editor');
    expect(r.items.find((i) => i.id === 'test.base')!.installed).toBe('1.0.0');
    expect(r.items.find((i) => i.id === 'test.main')!.installed).toBeNull();
    expect(r.others).toEqual([{ id: 'other.thing', version: '3.1.4' }, { id: 'some.thing-else', version: '0.1.0' }]);
    expect(r.busy).toBeNull();
  });

  it('shows a slot entry once it has a package', async () => {
    const p = pins([entry('codeworks.codeworks-editor', '/base.vsix', { slot: 'repo' })]);
    expect((await listExtensions({ ...o(), pins: p })).items.map((i) => i.id)).toEqual(['codeworks.codeworks-editor']);
  });

  it('lists nothing installed when the program is not there', async () => {
    const r = await listExtensions({ ...o(), bin: path.join(root, 'nope') });
    expect(r.items.every((i) => i.installed === null)).toBe(true);
    expect(r.others).toEqual([]);
    const err = await installExtension('test.base', { ...o(), bin: path.join(root, 'nope') }).catch((e) => e);
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/not installed/);
  });

  it('uninstalls with --uninstall-extension, but not while another installed listed add-on needs it', async () => {
    setInstalled('test.base@1.0.0', 'test.main@2.0.0');
    const refused = await uninstallExtension('test.base', o()).catch((e) => e);
    expect(refused.status).toBe(409);
    expect(refused.message).toMatch(/needs it/);
    expect(argv().some((l) => l.includes('--uninstall-extension'))).toBe(false);

    const r = await uninstallExtension('test.main', o());
    expect(argv().find((l) => l.includes('--uninstall-extension'))).toMatch(/--uninstall-extension test\.main$/);
    expect(r.items.find((i) => i.id === 'test.main')!.installed).toBeNull();
    const r2 = await uninstallExtension('test.base', o());
    expect(r2.items.find((i) => i.id === 'test.base')!.installed).toBeNull();
  });

  it('refuses to uninstall an unlisted or Microsoft-only id', async () => {
    expect((await uninstallExtension('other.thing', o()).catch((e) => e)).status).toBe(404);
    expect((await uninstallExtension('ms-vsliveshare.vsliveshare', o()).catch((e) => e)).status).toBe(403);
  });
});

describe('the status', () => {
  it('says not installed and not running when there is no program and nothing answers', async () => {
    process.env.CODEWORKS_CODE_SERVER_BIN = path.join(root, 'nope');
    process.env.CODEWORKS_CODE_SERVER_PORT = '1';
    const s = await codeStatus();
    expect(s).toMatchObject({ installed: false, running: false, version: null, path: '/code-server/' });
    expect(typeof s.pinnedVersion).toBe('string');
  });

  it('reads the version (first word) once per change of the program and sees a healthy service', async () => {
    const up = http.createServer((req, res) => { res.statusCode = req.url === '/healthz' ? 200 : 404; res.end('ok'); });
    await new Promise<void>((r) => up.listen(0, '127.0.0.1', r));
    process.env.CODEWORKS_CODE_SERVER_BIN = bin;
    process.env.CODEWORKS_CODE_SERVER_PORT = String((up.address() as AddressInfo).port);
    try {
      const s = await codeStatus();
      expect(s).toMatchObject({ installed: true, running: true, version: '9.9.9' });
      const before = argv().filter((l) => l.includes('--version')).length;
      await codeStatus();
      expect(argv().filter((l) => l.includes('--version')).length).toBe(before);
    } finally {
      await new Promise<void>((r) => up.close(() => r()));
    }
  });

  it('is not running when the service answers something other than 200', async () => {
    const up = http.createServer((_req, res) => { res.statusCode = 503; res.end('no'); });
    await new Promise<void>((r) => up.listen(0, '127.0.0.1', r));
    process.env.CODEWORKS_CODE_SERVER_PORT = String((up.address() as AddressInfo).port);
    try { expect((await codeStatus()).running).toBe(false); } finally { await new Promise<void>((r) => up.close(() => r())); }
  });
});
