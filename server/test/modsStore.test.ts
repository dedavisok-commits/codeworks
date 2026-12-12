import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Pin } from '../src/services/mods/types.js';
import { KEY_RE, commitOnRepo, downloadPinned, findPluginRoot, fingerprint, freeze, isSafeBranch, modKey, removeFrozen } from '../src/services/mods/store.js';

// The Mods window's store: what comes from GitHub is untrusted, so every archive that
// could write outside its folder (links, devices, pipes, absolute or '..' names) is refused before anything is unpacked,
// and what is frozen is plain files and folders, read-only. No network: the archives are made here with system tar (or,
// for names tar won't write, Python's tarfile) and handed over by a fake fetch.

const COMMIT = 'a'.repeat(20) + 'b'.repeat(20);
const TOP = `demo-${COMMIT}`;
let root: string;
let n = 0;
const fresh = (label: string) => { const d = path.join(root, `${label}-${++n}`); fs.mkdirSync(d); return d; };
const pin = (p: Partial<Pin> = {}): Pin => ({ repo: 'someone/demo', commit: COMMIT, path: '.', ...p });

/** Makes the folder tree described by `files` (path -> content) under <dir>/<TOP>, then a .tgz of it with system tar. */
function makeTgz(files: Record<string, string>, extra?: (top: string) => void): string {
  const src = fresh('src');
  const top = path.join(src, TOP);
  fs.mkdirSync(top);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(top, rel)), { recursive: true });
    fs.writeFileSync(path.join(top, rel), content);
  }
  extra?.(top);
  const out = path.join(fresh('tgz'), 'a.tgz');
  execFileSync('tar', ['-czf', out, '-C', src, TOP], { env: { PATH: process.env.PATH, LC_ALL: 'C' } });
  return out;
}

/** An archive tar won't write: entries given as [name, kind] built by Python's tarfile from a script file. */
function makeCrafted(entries: Array<[string, 'file' | 'dir' | 'fifo' | 'char']>): string {
  const dir = fresh('crafted');
  const script = path.join(dir, 'mk.py');
  fs.writeFileSync(script, [
    'import io, json, sys, tarfile',
    'with tarfile.open(sys.argv[1], "w:gz") as t:',
    '    for name, kind in json.loads(sys.argv[2]):',
    '        i = tarfile.TarInfo(name)',
    '        if kind == "dir": i.type = tarfile.DIRTYPE; t.addfile(i)',
    '        elif kind == "fifo": i.type = tarfile.FIFOTYPE; t.addfile(i)',
    '        elif kind == "char": i.type = tarfile.CHRTYPE; i.devmajor = 1; i.devminor = 3; t.addfile(i)',
    '        else: i.size = 2; t.addfile(i, io.BytesIO(b"hi"))',
  ].join('\n'));
  const out = path.join(dir, 'c.tgz');
  execFileSync('python3', ['-I', script, out, JSON.stringify(entries)]);
  return out;
}

/** A fake fetch that answers with the archive's bytes, recording the URLs and options asked for. */
function fakeFetch(tgz: string | null, status = 200) {
  const urls: string[] = [];
  const inits: Array<RequestInit | undefined> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(url));
    inits.push(init);
    return new Response(tgz ? fs.readFileSync(tgz) : 'nope', { status });
  }) as typeof fetch;
  return { f, urls, inits };
}

const modeOf = (p: string) => fs.lstatSync(p).mode & 0o777;
const allUnder = (d: string): string[] => fs.readdirSync(d, { recursive: true }).map(String).sort();

beforeAll(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwmodsstore-'))); });
afterAll(() => {
  // Frozen folders are read-only: give every folder write permission back before removing them.
  const writable = (d: string) => {
    try { fs.chmodSync(d, 0o755); } catch { return; }
    for (const name of fs.readdirSync(d)) {
      const a = path.join(d, name);
      if (fs.lstatSync(a).isDirectory()) writable(a);
    }
  };
  if (root) { writable(root); fs.rmSync(root, { recursive: true, force: true }); }
});

describe('downloadPinned', () => {
  it('downloads the whole repo (".") from codeload and unpacks it to workDir/x', async () => {
    const tgz = makeTgz({ '.claude-plugin/plugin.json': '{"name":"demo"}', 'hooks/a.ts': 'export {}', 'README.md': 'hi' });
    const { f, urls, inits } = fakeFetch(tgz);
    const work = fresh('work');
    const x = await downloadPinned(pin(), work, { fetch: f });
    expect(x).toBe(path.join(work, 'x'));
    expect(urls).toEqual([`https://codeload.github.com/someone/demo/tar.gz/${COMMIT}`]);
    // codeload answers directly: a redirect is refused, never followed.
    expect(inits[0]?.redirect).toBe('error');
    expect(allUnder(x)).toEqual(['.claude-plugin', '.claude-plugin/plugin.json', 'README.md', 'hooks', 'hooks/a.ts']);
    expect(fs.readFileSync(path.join(x, 'README.md'), 'utf8')).toBe('hi');
    expect(fs.existsSync(path.join(work, 'src.tar.gz'))).toBe(false);
  });

  it('unpacks only the wanted subfolder, with its files directly inside x', async () => {
    const tgz = makeTgz({ 'plugins/one/.claude-plugin/plugin.json': '{}', 'plugins/one/x.ts': '1', 'plugins/two/y.ts': '2', 'top.txt': 't' },
      // A link outside the wanted folder is not unpacked, so it doesn't stop the download.
      (top) => fs.symlinkSync('/etc/passwd', path.join(top, 'plugins', 'two', 'link')));
    const work = fresh('work');
    const x = await downloadPinned(pin({ path: 'plugins/one' }), work, { fetch: fakeFetch(tgz).f });
    expect(allUnder(x)).toEqual(['.claude-plugin', '.claude-plugin/plugin.json', 'x.ts']);
  });

  it('says so when the folder is not in the download, or is a file', async () => {
    const tgz = makeTgz({ 'a/b.txt': 'x' });
    await expect(downloadPinned(pin({ path: 'nope' }), fresh('work'), { fetch: fakeFetch(tgz).f })).rejects.toThrow("That folder isn't in the download");
    await expect(downloadPinned(pin({ path: 'a/b.txt' }), fresh('work'), { fetch: fakeFetch(tgz).f })).rejects.toThrow("That folder isn't in the download");
  });

  it('refuses a symlink under the wanted folder, and unpacks nothing', async () => {
    const tgz = makeTgz({ 'p/a.txt': 'a' }, (top) => fs.symlinkSync('../../../../etc/passwd', path.join(top, 'p', 'evil')));
    const work = fresh('work');
    await expect(downloadPinned(pin({ path: 'p' }), work, { fetch: fakeFetch(tgz).f })).rejects.toThrow(/link \(symlink\)/);
    expect(fs.readdirSync(work)).toEqual([]);
  });

  it('refuses a hard link under the wanted folder', async () => {
    const tgz = makeTgz({ 'a.txt': 'a' }, (top) => fs.linkSync(path.join(top, 'a.txt'), path.join(top, 'b.txt')));
    await expect(downloadPinned(pin(), fresh('work'), { fetch: fakeFetch(tgz).f })).rejects.toThrow(/hard link/);
  });

  it("refuses an entry with a '..' part or an absolute name, anywhere in the archive", async () => {
    const dots = makeCrafted([[TOP, 'dir'], [`${TOP}/ok.txt`, 'file'], [`${TOP}/../evil.txt`, 'file']]);
    await expect(downloadPinned(pin(), fresh('work'), { fetch: fakeFetch(dots).f })).rejects.toThrow(/points outside its folder/);
    const abs = makeCrafted([[TOP, 'dir'], [`${TOP}/ok.txt`, 'file'], ['/tmp/cwmodsstore-evil.txt', 'file']]);
    await expect(downloadPinned(pin(), fresh('work'), { fetch: fakeFetch(abs).f })).rejects.toThrow(/points outside its folder/);
    expect(fs.existsSync('/tmp/cwmodsstore-evil.txt')).toBe(false);
  });

  it('refuses a fifo or a device under the wanted folder', async () => {
    const fifo = makeCrafted([[TOP, 'dir'], [`${TOP}/ok.txt`, 'file'], [`${TOP}/pipe`, 'fifo']]);
    await expect(downloadPinned(pin(), fresh('work'), { fetch: fakeFetch(fifo).f })).rejects.toThrow(/pipe/);
    const dev = makeCrafted([[TOP, 'dir'], [`${TOP}/ok.txt`, 'file'], [`${TOP}/null`, 'char']]);
    await expect(downloadPinned(pin(), fresh('work'), { fetch: fakeFetch(dev).f })).rejects.toThrow(/device/);
  });

  it('refuses an archive without one top folder', async () => {
    const two = makeCrafted([['one/a.txt', 'file'], ['two/b.txt', 'file']]);
    await expect(downloadPinned(pin(), fresh('work'), { fetch: fakeFetch(two).f })).rejects.toThrow(/one top folder/);
  });

  it('refuses a download over the byte cap, and leaves no partial file', async () => {
    const tgz = makeTgz({ 'a.txt': 'x'.repeat(5000) + Math.random() });
    const work = fresh('work');
    await expect(downloadPinned(pin(), work, { fetch: fakeFetch(tgz).f, maxBytes: 100 })).rejects.toThrow(/too big/);
    expect(fs.readdirSync(work)).toEqual([]);
  });

  it('refuses a folder of more than 5000 files before unpacking it', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i <= 5000; i++) files[`f/${i}.txt`] = '';
    const tgz = makeTgz(files);
    const work = fresh('work');
    await expect(downloadPinned(pin(), work, { fetch: fakeFetch(tgz).f })).rejects.toThrow(/too big/);
    expect(fs.existsSync(path.join(work, 'x'))).toBe(false);
  });

  it('refuses a folder that would unpack to more than 100 MB (a small archive of zeros)', async () => {
    const tgz = makeTgz({ 'a.txt': 'a' }, (top) => {
      const big = path.join(top, 'zeros.bin');
      fs.writeFileSync(big, '');
      fs.truncateSync(big, 101 * 1024 * 1024);
    });
    expect(fs.statSync(tgz).size).toBeLessThan(5 * 1024 * 1024);
    const work = fresh('work');
    await expect(downloadPinned(pin(), work, { fetch: fakeFetch(tgz).f })).rejects.toThrow(/too big/);
    expect(fs.existsSync(path.join(work, 'x'))).toBe(false);
  });

  it('refuses an answer that came through a redirect or from another host, and unpacks nothing', async () => {
    const tgz = makeTgz({ '.claude-plugin/plugin.json': '{}' });
    const answer = (over: { url?: string; redirected?: boolean }) => (async () => {
      const res = new Response(fs.readFileSync(tgz), { status: 200 });
      for (const [k, v] of Object.entries(over)) Object.defineProperty(res, k, { value: v });
      return res;
    }) as unknown as typeof fetch;
    for (const over of [{ url: 'https://evil.example/x.tgz' }, { url: '', redirected: true }, { url: `https://codeload.github.com/someone/demo/tar.gz/${COMMIT}`, redirected: true }]) {
      const work = fresh('work');
      await expect(downloadPinned(pin(), work, { fetch: answer(over) }), JSON.stringify(over)).rejects.toThrow(/somewhere other than GitHub/);
      expect(fs.readdirSync(work)).toEqual([]);
    }
    // A redirect the fetch itself refuses (redirect: 'error') is a plain failure.
    const refusing = (async () => { throw new TypeError('fetch failed: unexpected redirect'); }) as unknown as typeof fetch;
    await expect(downloadPinned(pin(), fresh('work'), { fetch: refusing })).rejects.toThrow(/GitHub couldn't be reached/);
  });

  it('says what GitHub answered when it is not 200', async () => {
    await expect(downloadPinned(pin(), fresh('work'), { fetch: fakeFetch(null, 404).f }))
      .rejects.toThrow(`GitHub answered 404 for someone/demo at ${COMMIT.slice(0, 12)}`);
  });

  it('refuses something that is not an archive', async () => {
    const dir = fresh('junk');
    fs.writeFileSync(path.join(dir, 'j.tgz'), 'this is not gzip');
    await expect(downloadPinned(pin(), fresh('work'), { fetch: fakeFetch(path.join(dir, 'j.tgz')).f })).rejects.toThrow(/isn't an archive/);
  });

  it('refuses bad pins before anything is fetched', async () => {
    const { f, urls } = fakeFetch(null);
    const bad: Pin[] = [
      pin({ repo: 'noslash' }), pin({ repo: 'a/b/c' }), pin({ repo: '../x' }), pin({ repo: 'a/..' }), pin({ repo: 'a/.' }),
      pin({ repo: 'a b/c' }), pin({ repo: `a/${'x'.repeat(101)}` }), pin({ repo: 'a/b?x=1' }),
      pin({ commit: 'main' }), pin({ commit: COMMIT.toUpperCase() }), pin({ commit: COMMIT.slice(1) }),
      pin({ path: '' }), pin({ path: '../x' }), pin({ path: 'a/../b' }), pin({ path: '/abs' }), pin({ path: 'a/' }),
      pin({ path: 'a//b' }), pin({ path: './a' }), pin({ path: 'a\\b' }),
    ];
    for (const p of bad) await expect(downloadPinned(p, fresh('work'), { fetch: f }), JSON.stringify(p)).rejects.toThrow();
    expect(urls).toEqual([]);
  });
});

describe('findPluginRoot', () => {
  it('finds the root by .claude-plugin/plugin.json', () => {
    const d = fresh('root');
    fs.mkdirSync(path.join(d, '.claude-plugin'));
    fs.writeFileSync(path.join(d, '.claude-plugin', 'plugin.json'), '{}');
    expect(findPluginRoot(d)).toEqual({ rootRel: '' });
  });

  it('follows a marketplace.json with one plugin whose source is a relative path inside', () => {
    const d = fresh('root');
    fs.mkdirSync(path.join(d, '.claude-plugin'));
    fs.writeFileSync(path.join(d, '.claude-plugin', 'marketplace.json'), JSON.stringify({ plugins: [{ name: 'x', source: './plugins/x' }] }));
    fs.mkdirSync(path.join(d, 'plugins', 'x', '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(d, 'plugins', 'x', '.claude-plugin', 'plugin.json'), '{}');
    expect(findPluginRoot(d)).toEqual({ rootRel: 'plugins/x' });
  });

  it('refuses a marketplace source that escapes the folder (by path or through a link)', () => {
    const d = fresh('root');
    const outside = fresh('outside');
    fs.mkdirSync(path.join(outside, 'hooks'));
    fs.mkdirSync(path.join(d, '.claude-plugin'));
    fs.mkdirSync(path.join(d, 'hooks'));
    const market = path.join(d, '.claude-plugin', 'marketplace.json');
    fs.writeFileSync(market, JSON.stringify({ plugins: [{ source: `../${path.basename(outside)}` }] }));
    expect(findPluginRoot(d)).toEqual({ error: expect.stringMatching(/outside/) });
    fs.symlinkSync(outside, path.join(d, 'sneaky'));
    fs.writeFileSync(market, JSON.stringify({ plugins: [{ source: './sneaky' }] }));
    expect(findPluginRoot(d)).toEqual({ error: expect.stringMatching(/outside/) });
    fs.writeFileSync(market, JSON.stringify({ plugins: [{ source: outside }] }));
    expect(findPluginRoot(d)).toEqual({ error: expect.stringMatching(/outside/) });
  });

  it("falls back to hooks/ or register.ts, else says there's no plugin", () => {
    const a = fresh('root');
    fs.mkdirSync(path.join(a, 'hooks'));
    expect(findPluginRoot(a)).toEqual({ rootRel: '' });
    const b = fresh('root');
    fs.writeFileSync(path.join(b, 'register.tsx'), '');
    expect(findPluginRoot(b)).toEqual({ rootRel: '' });
    const c = fresh('root');
    fs.mkdirSync(path.join(c, '.claude-plugin'));
    fs.writeFileSync(path.join(c, '.claude-plugin', 'marketplace.json'), JSON.stringify({ plugins: [{ source: './a' }, { source: './b' }] }));
    expect(findPluginRoot(c)).toEqual({ error: expect.stringMatching(/No Claude Code plugin/) });
  });
});

describe('fingerprint', () => {
  it('is stable, matches the documented lines, and changes when a byte changes', () => {
    const d = fresh('fp');
    fs.mkdirSync(path.join(d, 'b'));
    fs.writeFileSync(path.join(d, 'b', 'z.txt'), 'zz');
    fs.writeFileSync(path.join(d, 'a.txt'), 'aa');
    fs.writeFileSync(path.join(d, 'B.txt'), 'B');
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const lines = ['B.txt', 'a.txt', 'b/z.txt'].map((rel) => `${rel}\0${sha(fs.readFileSync(path.join(d, rel), 'utf8'))}\n`).join('');
    const one = fingerprint(d);
    expect(one).toEqual({ hash: sha(lines), files: 3, bytes: 5 });
    expect(fingerprint(d)).toEqual(one);
    fs.writeFileSync(path.join(d, 'b', 'z.txt'), 'zy');
    expect(fingerprint(d).hash).not.toBe(one.hash);
  });

  it('throws on a link', () => {
    const d = fresh('fp');
    fs.writeFileSync(path.join(d, 'a.txt'), 'a');
    fs.symlinkSync('a.txt', path.join(d, 'l'));
    expect(() => fingerprint(d)).toThrow(/link/);
  });
});

describe('freeze and removeFrozen', () => {
  const key = modKey('Demo Mod', pin());
  const staged = () => {
    const d = fresh('staged');
    fs.mkdirSync(path.join(d, 'hooks', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(d, 'hooks', 'deep', 'a.ts'), 'a');
    fs.writeFileSync(path.join(d, 'top.txt'), 't');
    return d;
  };

  it('moves the folder into the store, files 0444 and folders 0555, and refuses an existing target', () => {
    const store = fresh('store');
    const s = staged();
    const before = fingerprint(s);
    const target = freeze(s, store, key);
    expect(target).toBe(path.join(store, key));
    expect(fs.existsSync(s)).toBe(false);
    expect(fingerprint(target)).toEqual(before);
    expect(modeOf(target)).toBe(0o555);
    expect(modeOf(path.join(target, 'hooks'))).toBe(0o555);
    expect(modeOf(path.join(target, 'hooks', 'deep'))).toBe(0o555);
    expect(modeOf(path.join(target, 'hooks', 'deep', 'a.ts'))).toBe(0o444);
    expect(modeOf(path.join(target, 'top.txt'))).toBe(0o444);
    const again = staged();
    expect(() => freeze(again, store, key)).toThrow(/already holds/);
    expect(fs.existsSync(again)).toBe(true);
    expect(() => freeze(staged(), store, 'Not A Key')).toThrow(/isn't a mod key/);
  });

  it('refuses to freeze a folder holding a link', () => {
    const s = staged();
    fs.symlinkSync('/etc', path.join(s, 'l'));
    const store = fresh('store');
    expect(() => freeze(s, store, key)).toThrow(/link/);
    expect(fs.existsSync(path.join(store, key))).toBe(false);
  });

  it('removes a frozen mod, does nothing when it is missing, and refuses a bad key, a link or a path outside', () => {
    const store = fresh('store');
    const target = freeze(staged(), store, key);
    removeFrozen(store, key);
    expect(fs.existsSync(target)).toBe(false);
    expect(() => removeFrozen(store, key)).not.toThrow();
    for (const bad of ['../x', '..', '', 'a/b', `../${key}`, key.toUpperCase()]) expect(() => removeFrozen(store, bad), bad).toThrow(/isn't a mod key/);
    // A link in the store named like a key is never followed.
    const victim = fresh('victim');
    fs.writeFileSync(path.join(victim, 'keep.txt'), 'k');
    fs.symlinkSync(victim, path.join(store, key));
    expect(() => removeFrozen(store, key)).toThrow(/link/);
    expect(fs.existsSync(path.join(victim, 'keep.txt'))).toBe(true);
  });
});

describe('modKey', () => {
  it('is slug-commit-where, and matches KEY_RE', () => {
    const where = createHash('sha256').update('someone/demo:plugins/x').digest('hex').slice(0, 8);
    expect(modKey('My Cool Mod!', pin({ path: 'plugins/x' }))).toBe(`my-cool-mod-${COMMIT.slice(0, 12)}-${where}`);
    expect(modKey('***', pin())).toMatch(/^mod-/);
    const long = modKey('x'.repeat(39) + ' yyyy', pin());
    // Cut to 40 leaves a trailing '-', which is trimmed.
    expect(long.startsWith(`${'x'.repeat(39)}-${COMMIT.slice(0, 12)}-`)).toBe(true);
    expect(long).toMatch(KEY_RE);
    expect(modKey('Über—Tool', pin())).toMatch(/^ber-tool-/);
    // Same name and commit, another folder of the repo: another key.
    expect(modKey('a', pin({ path: 'one' }))).not.toBe(modKey('a', pin({ path: 'two' })));
    expect(() => modKey('a', pin({ commit: 'main' }))).toThrow();
  });
});

describe('commitOnRepo', () => {
  const API = 'https://api.github.com/repos/someone/demo';
  type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | Error;
  /** Answers each GitHub API call in turn from `answers`, recording the URLs and options asked for. */
  const api = (...answers: Answer[]) => {
    const urls: string[] = [];
    const inits: Array<RequestInit | undefined> = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      urls.push(String(url));
      inits.push(init);
      const a = answers.shift();
      if (!a) throw new Error('no more answers');
      if (a instanceof Error) throw a;
      return new Response(a.body === undefined ? '' : JSON.stringify(a.body), { status: a.status, headers: a.headers });
    }) as typeof fetch;
    return { f, urls, inits };
  };
  const repoOk = { status: 200, body: { full_name: 'someone/demo', default_branch: 'main' } };
  const cmp = (status: string, mergeBase = COMMIT) => ({ status: 200, body: { status, merge_base_commit: { sha: mergeBase } } });
  const compareUrl = (branch = 'main') => `${API}/compare/${branch}...${COMMIT}?per_page=1`;

  it('looks up the default branch, then compares it with the commit: behind or identical is ok', async () => {
    for (const s of ['behind', 'identical']) {
      const { f, urls, inits } = api(repoOk, cmp(s));
      expect(await commitOnRepo(pin(), { fetch: f })).toEqual({ ok: true });
      expect(urls).toEqual([API, compareUrl()]);
      for (const i of inits) {
        expect(i?.headers).toEqual({ Accept: 'application/vnd.github+json', 'User-Agent': 'CodeWorks' });
        expect(i?.redirect).toBe('error');
        expect(i?.signal).toBeInstanceOf(AbortSignal);
        // No token, ever.
        expect(JSON.stringify(i?.headers).toLowerCase()).not.toContain('authorization');
      }
    }
  });

  it('uses a given branch without asking for the repo, and encodes it', async () => {
    const { f, urls } = api(cmp('behind'));
    expect(await commitOnRepo(pin(), { fetch: f, branch: 'release/v1.x' })).toEqual({ ok: true });
    expect(urls).toEqual([compareUrl('release/v1.x')]);
  });

  it('refuses a commit that is ahead of or diverged from the default branch (a fork-only commit)', async () => {
    for (const s of ['ahead', 'diverged']) {
      const { f } = api(repoOk, cmp(s, 'c'.repeat(40)));
      const r = await commitOnRepo(pin(), { fetch: f });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.why).toContain("isn't on someone/demo's main branch");
    }
  });

  it("refuses behind/identical when the merge base isn't the commit", async () => {
    const { f } = api(repoOk, cmp('behind', 'c'.repeat(40)));
    expect(await commitOnRepo(pin(), { fetch: f })).toEqual({ ok: false, why: expect.stringContaining("didn't add up") });
  });

  it('says what GitHub answered: 404 on the repo, 404 or 422 on the compare', async () => {
    let r = await commitOnRepo(pin(), { fetch: api({ status: 404, body: { message: 'Not Found' } }).f });
    expect(r).toEqual({ ok: false, why: "Couldn't confirm that this version is part of someone/demo's own history (GitHub answered 404: not found). Try again later." });
    r = await commitOnRepo(pin(), { fetch: api(repoOk, { status: 404 }).f });
    expect(!r.ok && r.why).toContain('GitHub answered 404');
    r = await commitOnRepo(pin(), { fetch: api(repoOk, { status: 422 }).f });
    expect(!r.ok && r.why).toContain('GitHub answered 422');
  });

  it('says plainly when GitHub rate limits it (403 or 429)', async () => {
    const r = await commitOnRepo(pin(), { fetch: api({ status: 403, body: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0' } }).f });
    expect(r).toEqual({ ok: false, why: "Couldn't confirm that this version is part of someone/demo's own history (GitHub answered 403: rate limited). Try again later." });
    const r2 = await commitOnRepo(pin(), { fetch: api(repoOk, { status: 429, headers: { 'retry-after': '60' } }).f });
    expect(!r2.ok && r2.why).toContain('GitHub answered 429: rate limited');
  });

  it('a network error, a timeout or an odd answer is ok false in plain words, never a throw', async () => {
    let r = await commitOnRepo(pin(), { fetch: api(new TypeError('fetch failed')).f });
    expect(!r.ok && r.why).toContain("GitHub couldn't be reached: fetch failed");
    r = await commitOnRepo(pin(), { fetch: api(Object.assign(new Error('t'), { name: 'TimeoutError' })).f });
    expect(!r.ok && r.why).toContain("didn't answer within 20 seconds");
    r = await commitOnRepo(pin(), { fetch: api({ status: 200, body: { default_branch: 'x:evil' } }).f });
    expect(!r.ok && r.why).toContain("didn't name the repo's main branch");
    r = await commitOnRepo(pin(), { fetch: api(repoOk, { status: 200, body: { status: 'weird' } }).f });
    expect(r.ok).toBe(false);
  });

  it('refuses a bad pin or an unsafe branch before anything is fetched', async () => {
    const { f, urls } = api();
    for (const p of [pin({ repo: '../x' }), pin({ commit: 'main' }), pin({ path: '../x' }), pin({ repo: 'a/b?x=1' })]) {
      expect((await commitOnRepo(p, { fetch: f })).ok, JSON.stringify(p)).toBe(false);
    }
    for (const branch of ['attacker:main', COMMIT, 'abc1234', '../x', 'refs/heads/main', 'pull/1/head', 'a b', 'HEAD', '-x', 'a?b']) {
      expect((await commitOnRepo(pin(), { fetch: f, branch })).ok, branch).toBe(false);
    }
    expect(urls).toEqual([]);
  });

  it('isSafeBranch keeps plain branch names only', () => {
    for (const b of ['main', 'master', 'dev', 'release/v1.x', 'feature_2']) expect(isSafeBranch(b), b).toBe(true);
    for (const b of ['', 'a:b', 'deadbeef', 'x..y', '/a', 'a/', 'a//b', '.x', 'x.lock', 'tags/v1', 5, null]) expect(isSafeBranch(b), String(b)).toBe(false);
  });
});
