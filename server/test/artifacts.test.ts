import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import artifactRoutes from '../src/routes/artifacts.js';
import { HOOK_TOKEN } from '../src/config.js';
import { LIMITS, StoreError, cleanPublishedPath, itemOf, listArtifacts, markSeen, normalisePublishedPath, pageTitle, parseArtifactUrl, queued, readRecord, readVersion, recordPublish } from '../src/services/artifacts.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { expectFast } from './helpers/timing.js';

// The Artifacts window's store (services/artifacts.ts) and routes (routes/artifacts.ts): a project's own artifacts,
// version by version, with what a publish leaves out carried forward.

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let outside: string;
const A = 'https://claude.ai/artifact/abc123XYZ';
const ID = 'abc123XYZ';
let projN = 0;
/** A fresh project folder under the test root. */
const project = () => { const p = path.join(root, `p${++projN}`); fs.mkdirSync(p); return p; };
const bytes = (s: string) => Buffer.from(s);
const store = (proj: string, ...more: string[]) => path.join(proj, '.codeworks', 'artifacts', ...more);
const limits = { ...LIMITS };
afterEach(() => { Object.assign(LIMITS, limits); });

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwart-')));
  outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(root, 'projects', 'alpha'), { recursive: true });
  fs.mkdirSync(path.join(root, 'projects', 'beta'), { recursive: true });
  t = makeCtx([path.join(root, 'projects')]);
  app = await buildApp(t.ctx, [artifactRoutes]);
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

describe('names', () => {
  it('parseArtifactUrl takes only claude.ai artifact links and stores them canonically', () => {
    expect(parseArtifactUrl(`${A}?x=1#y`)).toEqual({ id: ID, url: A });
    expect(parseArtifactUrl('https://claude.ai/code/artifact/abc123XYZ/')).toEqual({ id: ID, url: 'https://claude.ai/code/artifact/abc123XYZ' });
    for (const u of ['http://claude.ai/artifact/abc123XYZ', 'https://claude.ai/artifact/short', 'https://claude.ai.evil.test/artifact/abc123XYZ', 'https://claude.ai/artifact/abc123XYZ/../x', 'https://claude.ai/artifact/../../abc123XYZ', '', 7, null]) expect(parseArtifactUrl(u), String(u)).toBeNull();
  });
  it('cleanPublishedPath refuses unsafe paths', () => {
    for (const p of ['a.png', 'img/a.png', 'a b/c.css']) expect(cleanPublishedPath(p), p).toBe(p);
    for (const p of ['', '..', '../x', 'a/../x', '/abs', 'a\\b', 'a\0b', 'a\nb', 'a\u007fb', 'a//b', './a', 'a/./b', 'a/', 'x'.repeat(201), 'a/b/c/d/e/f/g/h/i', 5, null]) expect(cleanPublishedPath(p), String(p)).toBeNull();
  });
  it('normalisePublishedPath drops a leading ./ (repeated) and keeps cleanPublishedPath\'s checks', () => {
    expect(normalisePublishedPath('./img.png')).toBe('img.png');
    expect(normalisePublishedPath('././a/b.css')).toBe('a/b.css');
    for (const p of ['.', './', '/abs', './../x', 'a/./b', './/a', 'a\\b', 5, null]) expect(normalisePublishedPath(p), String(p)).toBeNull();
  });
  it('pageTitle reads the <title>, tags and spaces collapsed', () => {
    expect(pageTitle('<html><head><TITLE>  Hello\n <b>big</b> &amp; small </TITLE>')).toBe('Hello big & small');
    expect(pageTitle('<p>none</p>')).toBe('');
    expect(pageTitle(`<title>${'x'.repeat(300)}</title>`)).toHaveLength(200);
  });
  it('pageTitle reads the page the way a browser does: not a <title> in a comment or a script, nor one never closed by >', () => {
    expect(pageTitle('<!-- <title>No</title> --><title>Yes</title>')).toBe('Yes');
    expect(pageTitle('<script>"<title>No</title>"</script><title>Yes</title>')).toBe('Yes');
    expect(pageTitle('<title x=">">Yes</title>')).toBe('Yes');
    expect(pageTitle('<title>Runs to the end')).toBe('Runs to the end');
    expect(pageTitle('<title id="x')).toBe('');
    expect(pageTitle('<title>a < b</title>')).toBe('a < b');
  });
  it('pageTitle takes linear time on hostile pages of several MB', () => {
    for (const html of ['<title>'.repeat(600_000), '<title>' + '<'.repeat(4_000_000), '<title' + ' a'.repeat(2_000_000), '<title>' + '</titl'.repeat(700_000), '<a'.repeat(2_000_000)]) {
      // The best of up to 5 runs under 1 s (helpers/timing.ts): a busy box stalls one run, while a quadratic scan of
      // several MB takes seconds to minutes on every run.
      expectFast('pageTitle', () => pageTitle(html), 1000);
    }
  });
});

describe('the store', () => {
  it('saves a first version with its page and files, and a title from the page', async () => {
    const p = project();
    const r = await recordPublish(p, { url: `${A}?q=1`, sessionId: 's1', sessionName: 'main', toolUseId: 'tu1', page: { name: 'index.html', text: '<title>My page</title><img src="a.png">' }, files: [{ path: 'a.png', data: bytes('PNG') }], at: 1000 });
    expect(r).toMatchObject({ ok: true, id: ID, n: 1, title: 'My page' });
    const rec = readRecord(p, ID)!;
    expect(rec).toMatchObject({ id: ID, url: A, title: 'My page', createdAt: 1000, updatedAt: 1000, seenAt: 0 });
    expect(rec.versions[0]).toMatchObject({ n: 1, source: 'publish', linkOnly: false, sessionName: 'main', title: 'My page', page: { kind: 'html', from: 1 }, files: [{ path: 'a.png', from: 1, bytes: 3, contentType: 'image/png' }] });
    expect(fs.readFileSync(store(p, ID, 'v1', 'page.html'), 'utf8')).toContain('My page');
    expect(fs.readFileSync(store(p, ID, 'v1', 'files', 'a.png'), 'utf8')).toBe('PNG');
    // Private folders, and no temp files left.
    expect(fs.statSync(path.join(p, '.codeworks')).mode & 0o077).toBe(0);
    expect(fs.statSync(store(p, ID)).mode & 0o077).toBe(0);
    expect(fs.readdirSync(store(p, ID, 'v1')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('a page the mod named but could not read leaves the version without a page (never the one before); typed is kept', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'a', page: { name: 'i.html', text: '<title>One</title>' } });
    await recordPublish(p, { url: A, toolUseId: 'b', pageSkipped: true, skipped: [{ path: 'i.html', why: 'over 4 MiB' }] });
    const two = readRecord(p, ID)!.versions[1];
    expect(two).toMatchObject({ linkOnly: true, page: null, skipped: [{ path: 'i.html', why: 'over 4 MiB' }] });
    await recordPublish(p, { url: A, toolUseId: 'c', linkOnly: true, typed: true, skipped: [{ path: 'slides.json', why: 'data file of a typed artifact' }] });
    const three = readRecord(p, ID)!.versions[2];
    expect(three.typed).toBe(true);
    expect(two.typed).toBeUndefined();
  });

  it('carries the page and files forward across versions, and drops removed files', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'a', page: { name: 'i.html', text: '<link href="s.css"><img src="a.png">' }, files: [{ path: 's.css', data: bytes('css1') }, { path: 'a.png', data: bytes('png') }] });
    // Version 2 brings only a changed style sheet and a new nested file.
    const v2 = await recordPublish(p, { url: A, toolUseId: 'b', files: [{ path: 's.css', data: bytes('css2') }, { path: 'deep/er/x.js', data: bytes('js') }] });
    expect(v2.n).toBe(2);
    let rec = readRecord(p, ID)!;
    const two = rec.versions[1];
    expect(two.page).toMatchObject({ kind: 'html', from: 1 });
    expect(two.files.map((f) => [f.path, f.from]).sort()).toEqual([['a.png', 1], ['deep/er/x.js', 2], ['s.css', 2]]);
    // Version 3 removes a file and sends nothing else.
    await recordPublish(p, { url: A, toolUseId: 'c', removed: ['a.png', '../ignored'] });
    rec = readRecord(p, ID)!;
    expect(rec.versions[2].files.map((f) => f.path).sort()).toEqual(['deep/er/x.js', 's.css']);
    expect(rec.versions[2].page?.from).toBe(1);
    // Reading: each version has the bytes it had, none copied.
    const r1 = readVersion(p, ID, 1)!;
    expect(r1.files.map((x) => x.data.toString()).sort()).toEqual(['css1', 'png']);
    const r2 = readVersion(p, ID, 2)!;
    expect(r2.files.find((x) => x.path === 's.css')!.data.toString()).toBe('css2');
    expect(r2.files.find((x) => x.path === 'a.png')!.data.toString()).toBe('png');
    expect(readVersion(p, ID, 3)!.files.find((x) => x.path === 'a.png')).toBeUndefined();
    expect(readVersion(p, ID, 3)!.text).toContain('s.css');
    expect(fs.existsSync(store(p, ID, 'v3'))).toBe(false); // nothing new was stored for it
    expect(readVersion(p, ID, 9)).toBeNull();
  });

  it('a later page replaces the carried one, and a later file with the same path wins', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'a', page: { name: 'i.html', text: 'one' }, files: [{ path: 'x', data: bytes('1') }, { path: 'x', data: bytes('2') }] });
    expect(readVersion(p, ID, 1)!.files.map((x) => x.data.toString())).toEqual(['2']);
    await recordPublish(p, { url: A, toolUseId: 'b', page: { name: 'notes.md', text: '# two' } });
    const v2 = readVersion(p, ID, 2)!;
    expect(v2.kind).toBe('md');
    expect(v2.text).toBe('# two');
    expect(fs.existsSync(store(p, ID, 'v2', 'page.md'))).toBe(true);
  });

  it('ignores a publish it has seen already (same tool call) and writes nothing', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'same', page: { text: 'x' } });
    const again = await recordPublish(p, { url: A, toolUseId: 'same', page: { text: 'y' }, files: [{ path: 'f', data: bytes('f') }] });
    expect(again).toMatchObject({ ok: true, duplicate: true, n: 1 });
    expect(readRecord(p, ID)!.versions).toHaveLength(1);
    expect(fs.existsSync(store(p, ID, 'v2'))).toBe(false);
    // Calls with no tool id are never taken for duplicates.
    await recordPublish(p, { url: A, page: { text: 'a' } });
    await recordPublish(p, { url: A, page: { text: 'b' } });
    expect(readRecord(p, ID)!.versions).toHaveLength(3);
  });

  it('leaves an unsafe file out with a reason and saves the rest of the publish', async () => {
    const p = project();
    const bad = ['../evil', '/etc/x', 'a\\b', 'a\0b', 'a\tb', 'a/../../b', 'a//b', '', 'a/b/c/d/e/f/g/h/i', 'x'.repeat(201)];
    const r = await recordPublish(p, { url: A, page: { text: '<title>T</title>' }, files: [{ path: 'ok.png', data: bytes('1') }, ...bad.map((path) => ({ path, data: bytes('2') })), { path: './img.png', data: bytes('3') }, { path: '././deep/a.css', data: bytes('4') }] });
    expect(r.n).toBe(1);
    const v = readRecord(p, ID)!.versions[0];
    expect(v.page).toMatchObject({ kind: 'html', from: 1 });
    expect(v.files.map((f) => f.path).sort()).toEqual(['deep/a.css', 'img.png', 'ok.png']);
    expect(v.skipped).toHaveLength(bad.length);
    for (const s of v.skipped) expect(s.why).toMatch(/not a safe relative file name/);
    expect(fs.readFileSync(store(p, ID, 'v1', 'files', 'img.png'), 'utf8')).toBe('3');
    expect(fs.readFileSync(store(p, ID, 'v1', 'files', 'deep', 'a.css'), 'utf8')).toBe('4');
    expect(fs.existsSync(path.join(root, 'evil'))).toBe(false);
    // Only a bad address still refuses the call.
    const e = await recordPublish(p, { url: 'https://example.test/artifact/abc123XYZ' }).catch((x) => x);
    expect((e as StoreError).statusCode).toBe(400);
  });

  it('a ./ file name counts as the same path: it replaces a carried file and honours removed', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'a', page: { text: 'x' }, files: [{ path: 'a.png', data: bytes('old') }, { path: 'b.png', data: bytes('b') }] });
    await recordPublish(p, { url: A, toolUseId: 'b', files: [{ path: './a.png', data: bytes('new') }], removed: ['./b.png'] });
    const v = readRecord(p, ID)!.versions[1];
    expect(v.files).toMatchObject([{ path: 'a.png', from: 2 }]);
  });

  it('leaves a file out whose name clashes with another (a file where a folder is needed), and keeps the rest', async () => {
    const p = project();
    await recordPublish(p, { url: A, files: [{ path: 'a', data: bytes('1') }, { path: 'a/b', data: bytes('2') }, { path: 'c/d', data: bytes('3') }, { path: 'c', data: bytes('4') }] });
    const v = readRecord(p, ID)!.versions[0];
    expect(v.files.map((f) => f.path).sort()).toEqual(['a', 'c/d']);
    expect(v.skipped.map((s) => s.path).sort()).toEqual(['a/b', 'c']);
    expect(fs.readFileSync(store(p, ID, 'v1', 'files', 'a'), 'utf8')).toBe('1');
    expect(fs.readdirSync(store(p, ID, 'v1')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('never goes through a link planted in the store folders', async () => {
    // .codeworks itself a link
    const p1 = project();
    fs.symlinkSync(outside, path.join(p1, '.codeworks'));
    expect(((await recordPublish(p1, { url: A, page: { text: 'x' } }).catch((x) => x)) as StoreError).statusCode).toBe(409);
    // artifacts a link
    const p2 = project();
    fs.mkdirSync(path.join(p2, '.codeworks'));
    fs.symlinkSync(outside, path.join(p2, '.codeworks', 'artifacts'));
    expect(((await recordPublish(p2, { url: A, page: { text: 'x' } }).catch((x) => x)) as StoreError).statusCode).toBe(409);
    // the artifact's own folder a link
    const p3 = project();
    fs.mkdirSync(store(p3), { recursive: true });
    fs.symlinkSync(outside, store(p3, ID));
    expect(((await recordPublish(p3, { url: A, page: { text: 'x' } }).catch((x) => x)) as StoreError).statusCode).toBe(409);
    // a version folder planted as a link: passed over (the next number is past it), never written through or removed
    const p4 = project();
    await recordPublish(p4, { url: A, toolUseId: 'a', page: { text: 'one' } });
    fs.symlinkSync(outside, store(p4, ID, 'v2'));
    expect((await recordPublish(p4, { url: A, toolUseId: 'b', page: { text: 'two' }, files: [{ path: 'f.txt', data: bytes('F') }] })).n).toBe(3);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.lstatSync(store(p4, ID, 'v2')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(store(p4, ID, 'v3')).isDirectory()).toBe(true);
    expect(readVersion(p4, ID, 3)).toMatchObject({ kind: 'html', text: 'two' });
    // a record that is a link is not read
    const p5 = project();
    await recordPublish(p5, { url: A, page: { text: 'x' } });
    fs.writeFileSync(path.join(outside, 'rec.json'), fs.readFileSync(store(p5, ID, 'artifact.json')));
    fs.rmSync(store(p5, ID, 'artifact.json'));
    fs.symlinkSync(path.join(outside, 'rec.json'), store(p5, ID, 'artifact.json'));
    expect(readRecord(p5, ID)).toBeNull();
    fs.rmSync(path.join(outside, 'rec.json'));
  });

  it('does not read a stored page or file through a link planted after the write', async () => {
    const p = project();
    await recordPublish(p, { url: A, page: { text: '<img src="d/f.txt"><img src="g.txt">' }, files: [{ path: 'd/f.txt', data: bytes('IN') }, { path: 'g.txt', data: bytes('G') }] });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET');
    fs.rmSync(store(p, ID, 'v1', 'files', 'd'), { recursive: true });
    fs.symlinkSync(outside, store(p, ID, 'v1', 'files', 'd'));
    fs.rmSync(store(p, ID, 'v1', 'files', 'g.txt'));
    fs.symlinkSync(path.join(outside, 'secret.txt'), store(p, ID, 'v1', 'files', 'g.txt'));
    const v = readVersion(p, ID, 1)!;
    expect(v.files).toEqual([]);
    fs.rmSync(path.join(outside, 'secret.txt'));
    fs.rmSync(store(p, ID, 'v1', 'page.html'));
    fs.symlinkSync(path.join(outside, 'nowhere'), store(p, ID, 'v1', 'page.html'));
    expect(readVersion(p, ID, 1)!.kind).toBe('none');
  });

  it('refuses a tampered record that names a file outside its folder', async () => {
    const p = project();
    await recordPublish(p, { url: A, page: { text: 'x' }, files: [{ path: 'ok.txt', data: bytes('1') }] });
    const f = store(p, ID, 'artifact.json');
    const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
    rec.versions[0].files.push({ path: '../../../../x', from: 1, bytes: 1, contentType: 'text/plain' });
    fs.writeFileSync(f, JSON.stringify(rec));
    expect(readRecord(p, ID)!.versions[0].files.map((x) => x.path)).toEqual(['ok.txt']);
  });

  it('keeps what fits when a cap is hit: a big page, big files, too many files and the 12 MB total go to skipped', async () => {
    const p = project();
    // A page over 4 MB is dropped; the link and the files stay.
    const r1 = await recordPublish(p, { url: A, toolUseId: 'a', title: 'Big', page: { name: 'i.html', text: 'x'.repeat(LIMITS.page + 1) }, files: [{ path: 'ok', data: bytes('1') }] });
    expect(r1.n).toBe(1);
    let v = readRecord(p, ID)!.versions[0];
    expect(v).toMatchObject({ linkOnly: true, page: null, title: 'Big', files: [{ path: 'ok' }], skipped: [{ path: 'i.html', why: expect.stringContaining('over 4 MB') }] });
    expect(fs.existsSync(store(p, ID, 'v1', 'page.html'))).toBe(false);
    // A file over 4 MB is dropped alone.
    await recordPublish(p, { url: A, toolUseId: 'b', page: { text: 'two' }, files: [{ path: 'big', data: Buffer.alloc(LIMITS.file + 1) }, { path: 'small', data: bytes('s') }] });
    v = readRecord(p, ID)!.versions[1];
    expect(v.page).toMatchObject({ from: 2 });
    expect(v.files.map((f) => f.path).sort()).toEqual(['ok', 'small']);
    expect(v.skipped).toMatchObject([{ path: 'big', why: expect.stringContaining('over 4 MB') }]);
    // More than 100 files: the first 100 stay.
    const r3 = await recordPublish(p, { url: A, toolUseId: 'c', files: Array.from({ length: LIMITS.files + 3 }, (_, i) => ({ path: `f${i}`, data: bytes('x') })) });
    v = readRecord(p, ID)!.versions[2];
    expect(v.files).toHaveLength(LIMITS.files); // the carried ok and small are in it, so 98 new ones fit
    expect(v.files.some((f) => f.path === 'f0')).toBe(true);
    expect(v.skipped.length).toBeGreaterThan(0);
    for (const s of v.skipped) expect(s.why).toMatch(/files/);
    expect(r3.n).toBe(3);
    // Over 12 MB in all (page counted first, then the files in order): the file that passes it is left out, a later small one fits.
    const q = project();
    LIMITS.publish = 100;
    await recordPublish(q, { url: A, page: { text: 'x'.repeat(60) }, files: [{ path: 'a', data: Buffer.alloc(30) }, { path: 'b', data: Buffer.alloc(30) }, { path: 'c', data: Buffer.alloc(5) }] });
    v = readRecord(q, ID)!.versions[0];
    expect(v.page).toMatchObject({ bytes: 60 });
    expect(v.files.map((f) => f.path)).toEqual(['a', 'c']);
    expect(v.skipped).toMatchObject([{ path: 'b', why: expect.stringContaining('12 MB') }]);
    // A page that alone passes the total is dropped; a link-only version stays.
    const q2 = project();
    LIMITS.publish = 10;
    await recordPublish(q2, { url: A, title: 'Only a link', page: { text: 'x'.repeat(60) }, files: [{ path: 'a', data: Buffer.alloc(30) }] });
    v = readRecord(q2, ID)!.versions[0];
    expect(v).toMatchObject({ linkOnly: true, page: null, files: [], title: 'Only a link' });
    expect(v.skipped.map((s) => s.path).sort()).toEqual(['a', 'page']);
    LIMITS.publish = limits.publish;
    // A file dropped for its size also drops the older copy carried under that name.
    await recordPublish(q, { url: A, toolUseId: 'z', files: [{ path: 'a', data: Buffer.alloc(LIMITS.file + 1) }] });
    expect(readRecord(q, ID)!.versions[1].files.map((f) => f.path)).toEqual(['c']);
  });

  it('refuses to publish over a record it cannot read, and changes nothing', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'a', page: { text: 'one' } });
    const rec = store(p, ID, 'artifact.json');
    const status = async () => ((await recordPublish(p, { url: A, toolUseId: 'b', page: { text: 'two' } }).catch((x) => x)) as StoreError).statusCode;
    for (const bad of ['{not json', JSON.stringify({ id: 'someoneelse', versions: [] }), '[]']) {
      fs.writeFileSync(rec, bad);
      expect(await status(), bad).toBe(409);
      expect(fs.readFileSync(rec, 'utf8')).toBe(bad);
      expect(fs.readFileSync(store(p, ID, 'v1', 'page.html'), 'utf8')).toBe('one');
      expect(fs.readdirSync(store(p, ID)).sort()).toEqual(['artifact.json', 'v1']);
    }
    // Too big to read is unreadable too.
    fs.writeFileSync(rec, JSON.stringify({ id: ID, versions: [], pad: 'x'.repeat(200) }));
    LIMITS.record = 100;
    expect(await status()).toBe(409);
    expect(fs.readFileSync(store(p, ID, 'v1', 'page.html'), 'utf8')).toBe('one');
  });

  it('numbers a version past every version folder on disk and never removes one', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'a', page: { text: 'one' } });
    // A version folder the record doesn't know (a write that stopped before its record was saved, or a damaged record).
    fs.mkdirSync(store(p, ID, 'v4'));
    fs.writeFileSync(store(p, ID, 'v4', 'page.html'), 'four');
    expect((await recordPublish(p, { url: A, toolUseId: 'b', page: { text: 'five' } })).n).toBe(5);
    expect(fs.readFileSync(store(p, ID, 'v4', 'page.html'), 'utf8')).toBe('four');
    expect(fs.readFileSync(store(p, ID, 'v1', 'page.html'), 'utf8')).toBe('one');
  });

  it('refuses to publish over a record with a malformed version entry, so no history is dropped silently', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'a', page: { text: 'one' } });
    await recordPublish(p, { url: A, toolUseId: 'b', page: { text: 'two' } });
    const f = store(p, ID, 'artifact.json');
    const good = fs.readFileSync(f, 'utf8');
    const damage: Array<(r: { versions: Array<Record<string, unknown>> }) => void> = [
      (r) => { r.versions[0].n = 'x'; },
      (r) => { r.versions[0].n = 1e300; },
      (r) => { (r.versions as unknown[])[0] = 7; },
      (r) => { r.versions[1].page = { kind: 'exe', from: 2 }; },
      (r) => { r.versions[1].files = [{ path: '../x', from: 2 }]; },
      (r) => { r.versions[1].skipped = 'no'; },
    ];
    for (const [i, d] of damage.entries()) {
      const r = JSON.parse(good);
      d(r);
      const bad = JSON.stringify(r);
      fs.writeFileSync(f, bad);
      const e = await recordPublish(p, { url: A, toolUseId: `n${i}`, page: { text: 'three' } }).catch((x) => x);
      expect((e as StoreError).statusCode, String(i)).toBe(409);
      expect(fs.readFileSync(f, 'utf8')).toBe(bad);
      expect(fs.readdirSync(store(p, ID)).sort()).toEqual(['artifact.json', 'v1', 'v2']);
      // Marking it seen would write the record back without the entry, so that is refused too; reading still works.
      expect(((await markSeen(p, ID).catch((x) => x)) as StoreError).statusCode, String(i)).toBe(409);
      expect(fs.readFileSync(f, 'utf8')).toBe(bad);
      expect(readRecord(p, ID)).not.toBeNull();
    }
    fs.writeFileSync(f, good);
    expect((await recordPublish(p, { url: A, toolUseId: 'fine', page: { text: 'three' } })).n).toBe(3);
  });

  it("caps a record's growth: versions per artifact, carried files per version, skipped notes, the record's size", async () => {
    const p = project();
    const status = async (input: Parameters<typeof recordPublish>[1]) => ((await recordPublish(p, input).catch((x) => x)) as StoreError).statusCode;
    LIMITS.versions = 3;
    for (const k of ['a', 'b', 'c']) await recordPublish(p, { url: A, toolUseId: k, page: { text: k } });
    expect(await status({ url: A, toolUseId: 'd', page: { text: 'd' } })).toBe(413);
    expect((await recordPublish(p, { url: A, toolUseId: 'b' })).duplicate).toBe(true); // a repeat is still known
    expect(readRecord(p, ID)!.versions).toHaveLength(3);
    expect(fs.existsSync(store(p, ID, 'v4'))).toBe(false);

    const u = 'https://claude.ai/artifact/carried123';
    LIMITS.files = 3;
    await recordPublish(p, { url: u, toolUseId: 'a', files: [{ path: 'f1', data: bytes('1') }, { path: 'f2', data: bytes('2') }] });
    // With the carried files the version would pass the cap: the new file that doesn't fit is left out, not the publish.
    expect((await recordPublish(p, { url: u, toolUseId: 'b', files: [{ path: 'f3', data: bytes('3') }, { path: 'f4', data: bytes('4') }] })).n).toBe(2);
    const v2 = readRecord(p, 'carried123')!.versions[1];
    expect(v2.files.map((f) => f.path).sort()).toEqual(['f1', 'f2', 'f3']);
    expect(v2.skipped).toMatchObject([{ path: 'f4', why: expect.stringContaining('files one version keeps') }]);
    // Replacing and removing keep it under the cap.
    expect((await recordPublish(p, { url: u, toolUseId: 'c', removed: ['f1'], files: [{ path: 'f2', data: bytes('2b') }, { path: 'f4', data: bytes('4') }] })).n).toBe(3);

    const many = Array.from({ length: 80 }, (_, i) => ({ path: `s${i}`, why: 'too big' }));
    await recordPublish(p, { url: 'https://claude.ai/artifact/skipped123', skipped: many });
    expect(readRecord(p, 'skipped123')!.versions[0].skipped).toHaveLength(LIMITS.skipped);
    LIMITS.project = 1;
    await recordPublish(p, { url: 'https://claude.ai/artifact/skipped456', page: { text: 'xx' }, skipped: many });
    const sk = readRecord(p, 'skipped456')!.versions[0].skipped;
    expect(sk).toHaveLength(LIMITS.skipped);
    expect(sk[sk.length - 1]).toEqual({ path: '*', why: 'project artifact space full' });
    LIMITS.project = limits.project;

    LIMITS.record = 2000;
    const r = 'https://claude.ai/artifact/bigrecord1';
    let refused = 0;
    for (let i = 0; i < 20 && !refused; i++) if (await status({ url: r, toolUseId: `r${i}`, label: 'l'.repeat(150) }) === 413) refused = i;
    expect(refused).toBeGreaterThan(0);
    expect(fs.statSync(store(p, 'bigrecord1', 'artifact.json')).size).toBeLessThanOrEqual(2000);
    expect(readRecord(p, 'bigrecord1')!.versions).toHaveLength(refused);
  });

  it('gives the store a .gitignore holding *, never through a link, and lists nothing for it', async () => {
    const p = project();
    await recordPublish(p, { url: A, page: { text: 'x' } });
    expect(fs.readFileSync(store(p, '.gitignore'), 'utf8')).toBe('*\n');
    expect(listArtifacts(p).map((a) => a.id)).toEqual([ID]);
    // One the project has already is left as it is.
    const p2 = project();
    fs.mkdirSync(store(p2), { recursive: true });
    fs.writeFileSync(store(p2, '.gitignore'), 'mine\n');
    await recordPublish(p2, { url: A, page: { text: 'x' } });
    expect(fs.readFileSync(store(p2, '.gitignore'), 'utf8')).toBe('mine\n');
    // A link there is never written through (nor replaced).
    const p3 = project();
    fs.mkdirSync(store(p3), { recursive: true });
    fs.symlinkSync(path.join(outside, 'gi'), store(p3, '.gitignore'));
    await recordPublish(p3, { url: A, page: { text: 'x' } });
    expect(fs.existsSync(path.join(outside, 'gi'))).toBe(false);
    expect(fs.lstatSync(store(p3, '.gitignore')).isSymbolicLink()).toBe(true);
    expect(listArtifacts(p3).map((a) => a.id)).toEqual([ID]);
  });

  it('keeps a version link-only when the project space is full', async () => {
    const p = project();
    LIMITS.project = 50;
    await recordPublish(p, { url: A, toolUseId: 'a', page: { text: 'x'.repeat(40) } });
    const r = await recordPublish(p, { url: 'https://claude.ai/artifact/zzzzzz111', toolUseId: 'b', title: 'Second', page: { text: 'y'.repeat(40) }, files: [{ path: 'f', data: bytes('f') }] });
    expect(r.n).toBe(1);
    const rec = readRecord(p, 'zzzzzz111')!;
    expect(rec.versions[0]).toMatchObject({ linkOnly: true, page: null, files: [], skipped: [{ path: '*', why: 'project artifact space full' }] });
    expect(fs.existsSync(store(p, 'zzzzzz111', 'v1'))).toBe(false);
    expect(rec.title).toBe('Second');
  });

  it('a second version that would not fit is link-only with no page of its own, and does not show the one it carries', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'a', title: 'Mine', page: { text: 'x'.repeat(40) }, files: [{ path: 'f', data: bytes('f') }] });
    LIMITS.project = 50;
    const r = await recordPublish(p, { url: A, toolUseId: 'b', page: { text: 'y'.repeat(40) }, files: [{ path: 'g', data: bytes('g') }] });
    expect(r.n).toBe(2);
    const rec = readRecord(p, ID)!;
    expect(rec.versions[0].page).toMatchObject({ from: 1 });
    expect(rec.versions[1]).toMatchObject({ linkOnly: true, page: null, files: [], skipped: [{ path: '*', why: 'project artifact space full' }] });
    expect(fs.existsSync(store(p, ID, 'v2'))).toBe(false);
    expect(readVersion(p, ID, 2)).toMatchObject({ kind: 'none', text: '', files: [] });
    expect(readVersion(p, ID, 1)!.text).toBe('x'.repeat(40));
    // A files-only publish that does not fit does not carry the first page either.
    const r3 = await recordPublish(p, { url: A, toolUseId: 'c', files: [{ path: 'h', data: Buffer.alloc(60) }] });
    expect(readRecord(p, ID)!.versions[2]).toMatchObject({ n: r3.n, page: null, files: [], linkOnly: true });
  });

  it('works out the title: given, else the page <title>, else the file name, else the id', async () => {
    const p = project();
    const u = (s: string) => `https://claude.ai/artifact/${s}`;
    await recordPublish(p, { url: u('titled1111'), title: '  Given\ntitle ', page: { name: 'a.html', text: '<title>Page</title>' } });
    await recordPublish(p, { url: u('fromtitle1'), page: { name: 'a.html', text: '<title>Page</title>' } });
    await recordPublish(p, { url: u('fromfile11'), page: { name: 'report.md', text: '# hi' } });
    await recordPublish(p, { url: u('onlyid1111'), linkOnly: true });
    const titles = Object.fromEntries(listArtifacts(p).map((a) => [a.id, a.title]));
    expect(titles).toEqual({ titled1111: 'Given title', fromtitle1: 'Page', fromfile11: 'report.md', onlyid1111: 'onlyid1111' });
    // The tool's result title, then the page's <title>, then the title the tool was called with, then the file name, then the id.
    await recordPublish(p, { url: u('order11111'), title: 'Result', inputTitle: 'Input', page: { name: 'o.html', text: '<title>Page</title>' } });
    await recordPublish(p, { url: u('order22222'), inputTitle: 'Input', page: { name: 'o.html', text: '<title>Page</title>' } });
    await recordPublish(p, { url: u('order33333'), inputTitle: 'Input', page: { name: 'o.html', text: 'no title here' } });
    await recordPublish(p, { url: u('order44444'), page: { name: 'o.html', text: 'no title here' } });
    await recordPublish(p, { url: u('order55555'), title: 'Result', linkOnly: true });
    await recordPublish(p, { url: u('order66666'), inputTitle: 'Input', page: { name: 'o.md', text: '# not a <title>' } });
    const byId = Object.fromEntries(listArtifacts(p).map((a) => [a.id, a.title]));
    expect(byId).toMatchObject({ order11111: 'Result', order22222: 'Page', order33333: 'Input', order44444: 'o.html', order55555: 'Result', order66666: 'Input' });
    // A later link-only publish keeps the title; a later given title replaces it.
    await recordPublish(p, { url: u('fromtitle1'), linkOnly: true });
    expect(readRecord(p, 'fromtitle1')!.title).toBe('Page');
    await recordPublish(p, { url: u('fromtitle1'), title: 'Renamed' });
    expect(readRecord(p, 'fromtitle1')!.title).toBe('Renamed');
  });

  it('marks publishes newer than the last look as new, until seen', async () => {
    const p = project();
    await recordPublish(p, { url: A, toolUseId: 'a', page: { text: 'x' } });
    expect(listArtifacts(p)[0].isNew).toBe(true);
    expect(await markSeen(p, ID)).toBe(true);
    expect(listArtifacts(p)[0].isNew).toBe(false);
    await new Promise((r) => setTimeout(r, 5));
    await recordPublish(p, { url: A, toolUseId: 'b', page: { text: 'y' } });
    const s = listArtifacts(p)[0];
    expect(s).toMatchObject({ isNew: true, versions: 2, latest: { n: 2, source: 'publish', linkOnly: false } });
    // Copies from the transcripts are never new.
    await recordPublish(p, { url: 'https://claude.ai/artifact/old1234567', toolUseId: 'o', source: 'transcript', linkOnly: true, at: 5 });
    expect(listArtifacts(p).find((x) => x.id === 'old1234567')).toMatchObject({ isNew: false, latest: { source: 'transcript', linkOnly: true } });
    expect(await markSeen(p, 'nothere123')).toBe(false);
  });

  it('lists newest first and gives the record with versions newest first, after publishes made at the same moment', async () => {
    const p = project();
    await Promise.all([1, 2, 3, 4, 5].map((i) => recordPublish(p, { url: A, toolUseId: `t${i}`, at: 1000 + i, page: { text: `page ${i}` } })));
    expect(itemOf(p, ID)!.versions.map((v) => v.n)).toEqual([5, 4, 3, 2, 1]);
    expect(new Set(readRecord(p, ID)!.versions.map((v) => v.n)).size).toBe(5);
    for (const v of readRecord(p, ID)!.versions) expect(readVersion(p, ID, v.n)!.text).toBe(`page ${v.toolUseId.slice(1)}`);
    await recordPublish(p, { url: 'https://claude.ai/artifact/newer12345', at: 99999, linkOnly: true });
    expect(listArtifacts(p).map((a) => a.id)).toEqual(['newer12345', ID]);
  });

  it('the queue runs one job per artifact at a time, in arrival order, even when a job awaits; other artifacts run alongside', async () => {
    const log: string[] = [];
    const gate = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const job = (name: string, ms: number) => async () => { log.push(`${name} start`); await gate(ms); log.push(`${name} end`); return name; };
    const out = await Promise.all([queued('k1', job('a', 30)), queued('k1', job('b', 1)), queued('k1', job('c', 1)), queued('k2', job('x', 1))]);
    expect(out).toEqual(['a', 'b', 'c', 'x']);
    const of = (k: string) => log.filter((l) => l.startsWith(k));
    expect(of('a')).toEqual(['a start', 'a end']);
    // k1's jobs never overlap: each one ends before the next starts.
    const k1 = log.filter((l) => /^[abc] /.test(l));
    expect(k1).toEqual(['a start', 'a end', 'b start', 'b end', 'c start', 'c end']);
    // A failing job does not hold the ones behind it.
    const bad = queued('k3', async () => { throw new Error('boom'); });
    const after = queued('k3', async () => 'ok');
    await expect(bad).rejects.toThrow('boom');
    await expect(after).resolves.toBe('ok');
  });
});

// ---------------------------------------------------------------------------------------------------------------------

const call = (method: 'GET' | 'POST', url: string, payload?: unknown, o: { login?: boolean; csrf?: boolean } = {}) =>
  app.inject({ method, url, payload: payload as object, headers: o.login === false ? {} : { cookie: t.cookie, ...(o.csrf === false ? {} : { 'x-csrf-token': t.csrf }) } });
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
const mod = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: '/api/mod/artifacts/publish', payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}`, ...headers }, remoteAddress: '127.0.0.1' });
const alpha = () => path.join(root, 'projects', 'alpha');
const beta = () => path.join(root, 'projects', 'beta');
/** A session CodeWorks started, working in `cwd`, optionally on another box or already ended. */
function session(cwd: string, o: { host?: string; ended?: boolean; plain?: boolean } = {}): string {
  const id = crypto.randomUUID();
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: path.basename(cwd), agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  const v = t.ctx.sessions.get(id)!;
  if (!o.plain) v.tmux = `cw-x-${id.slice(0, 4)}`;
  if (o.host) v.host = o.host;
  if (o.ended) v.status = 'done';
  return id;
}

describe('POST /api/mod/artifacts/publish', () => {
  it('takes the hook key from this box only', async () => {
    const sid = session(alpha());
    const body = { sessionId: sid, url: A, page: { name: 'i.html', text: 'x' } };
    expect((await mod(body, { authorization: 'Bearer wrong' })).statusCode).toBe(401);
    expect((await mod(body, { 'x-forwarded-for': '192.168.200.103' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/mod/artifacts/publish', payload: body })).statusCode).toBe(401);
    expect(listArtifacts(alpha())).toEqual([]);
  });

  it('refuses unknown, ended, not-started-here and box sessions, and folder sessions with 409', async () => {
    const body = (sessionId: string) => ({ sessionId, url: A, page: { text: 'x' } });
    expect((await mod(body('nope'))).statusCode).toBe(404);
    expect((await mod(body(''))).statusCode).toBe(404);
    expect((await mod(body(session(alpha(), { ended: true })))).statusCode).toBe(403);
    expect((await mod(body(session(alpha(), { plain: true })))).statusCode).toBe(403);
    expect((await mod(body(session(alpha(), { host: 'box1' })))).statusCode).toBe(409);
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'cwart-folder-'));
    const folder = await mod(body(session(elsewhere)));
    expect(folder.statusCode).toBe(409);
    expect(folder.json().error).toMatch(/isn't in a CodeWorks project/);
    fs.rmSync(elsewhere, { recursive: true, force: true });
    expect(listArtifacts(alpha())).toEqual([]);
  });

  it('files the publish under the session\'s project, tells the timeline and the window, and answers { ok, id, n }', async () => {
    const sid = session(path.join(alpha()));
    const seen: Array<Record<string, unknown>> = [];
    const on = (m: Record<string, unknown>) => { if (m.t === 'artifacts') seen.push(m); };
    t.ctx.bus.on('broadcast', on);
    const r = await mod({
      sessionId: sid, toolUseId: 'tu-1', url: A, title: 'Hello', label: 'first', description: 'd', version: 3,
      page: { name: 'index.html', text: '<img src="a.png">' }, files: [{ path: 'a.png', base64: Buffer.from('PNG').toString('base64'), contentType: 'image/png' }],
      skipped: [{ path: 'big.bin', why: 'over 4 MiB' }],
    });
    t.ctx.bus.off('broadcast', on);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, id: ID, n: 1 });
    expect(seen).toEqual([{ t: 'artifacts', project: alpha() }]);
    const rec = readRecord(alpha(), ID)!;
    expect(rec.versions[0]).toMatchObject({ sessionId: sid, toolUseId: 'tu-1', label: 'first', version: 3, title: 'Hello', files: [{ path: 'a.png', bytes: 3 }], skipped: [{ path: 'big.bin', why: 'over 4 MiB' }] });
    expect(rec.description).toBe('d');
    const row = t.ctx.db.prepare("SELECT summary FROM events WHERE kind = 'artifact_published' AND session_id = ?").get(sid) as { summary: string } | undefined;
    expect(row?.summary).toBe('Published artifact "Hello" (version 1)');
    // The same tool call again: kept once, no second broadcast of a new version.
    const again = await mod({ sessionId: sid, toolUseId: 'tu-1', url: A, page: { text: 'other' } });
    expect(again.json()).toEqual({ ok: true, id: ID, n: 1, duplicate: true });
    expect(readRecord(alpha(), ID)!.versions).toHaveLength(1);
  });

  it('files under the launch folder, not a project the session has looked into', async () => {
    const sid = session(alpha());
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'alpha', agent: 'main', kind: 'cwd_changed', summary: '', payload: { cwd: beta() } });
    t.ctx.sessions.get(sid)!.cwd = beta();
    t.ctx.sessions.get(sid)!.taskFile = path.join(alpha(), '.codeworks', 'task-1.md');
    const r = await mod({ sessionId: sid, url: 'https://claude.ai/artifact/launch12345', page: { text: 'x' } });
    expect(r.statusCode).toBe(200);
    expect(readRecord(alpha(), 'launch12345')).not.toBeNull();
    expect(readRecord(beta(), 'launch12345')).toBeNull();
  });

  it('publishes at once through the route get distinct numbers and every version is kept', async () => {
    const sid = session(alpha());
    const id = 'https://claude.ai/artifact/concurrent1';
    const rs = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => mod({ sessionId: sid, toolUseId: `c${i}`, url: id, page: { text: `page ${i}` } })));
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200, 200, 200, 200, 200]);
    const ns = rs.map((r) => (r.json() as { n: number }).n);
    expect(new Set(ns).size).toBe(6);
    expect([...ns].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    const rec = readRecord(alpha(), 'concurrent1')!;
    expect(rec.versions).toHaveLength(6);
    for (const v of rec.versions) expect(readVersion(alpha(), 'concurrent1', v.n)!.text).toBe(`page ${v.toolUseId.slice(1)}`);
  });

  it('takes the tool\'s result title and its input title, and an older body with only a title', async () => {
    const sid = session(alpha());
    const u = (s: string) => `https://claude.ai/artifact/${s}`;
    await mod({ sessionId: sid, url: u('tt11111111'), title: 'Result', inputTitle: 'Input', page: { text: '<title>Page</title>' } });
    await mod({ sessionId: sid, url: u('tt22222222'), inputTitle: 'Input', page: { text: '<title>Page</title>' } });
    await mod({ sessionId: sid, url: u('tt33333333'), inputTitle: 'Input', page: { text: 'plain' } });
    await mod({ sessionId: sid, url: u('tt44444444'), title: 'Only title' }); // an older mod's body
    const title = (id: string) => readRecord(alpha(), id)!.title;
    expect([title('tt11111111'), title('tt22222222'), title('tt33333333'), title('tt44444444')]).toEqual(['Result', 'Page', 'Input', 'Only title']);
  });

  it('answers unchanged: true with the latest number and makes no version, no timeline event and no broadcast', async () => {
    const sid = session(alpha());
    const id = 'https://claude.ai/artifact/unchanged11';
    await mod({ sessionId: sid, toolUseId: 'u1', url: id, page: { text: 'one' } });
    await mod({ sessionId: sid, toolUseId: 'u2', url: id, page: { text: 'two' } });
    const seen: Array<Record<string, unknown>> = [];
    const on = (m: Record<string, unknown>) => { if (m.t === 'artifacts') seen.push(m); };
    t.ctx.bus.on('broadcast', on);
    const r = await mod({ sessionId: sid, toolUseId: 'u3', url: id, unchanged: true, title: 'Ignored' });
    t.ctx.bus.off('broadcast', on);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, id: 'unchanged11', n: 2, unchanged: true });
    expect(seen).toEqual([]);
    const rec = readRecord(alpha(), 'unchanged11')!;
    expect(rec.versions).toHaveLength(2);
    expect(rec.title).not.toBe('Ignored');
    expect(fs.existsSync(store(alpha(), 'unchanged11', 'v3'))).toBe(false);
    const row = t.ctx.db.prepare("SELECT COUNT(*) AS c FROM events WHERE kind = 'artifact_published' AND session_id = ?").get(sid) as { c: number };
    expect(row.c).toBe(2);
  });

  it('keeps what it can: a bad file name or an oversize file or page is skipped, not the whole publish', async () => {
    const sid = session(beta());
    const send = (extra: Record<string, unknown>) => mod({ sessionId: sid, url: 'https://claude.ai/artifact/partial1234', ...extra });
    const r1 = await send({ toolUseId: 'p1', title: 'Partial', files: [{ path: '../x', base64: 'AA==' }, { path: './ok.png', base64: 'AA==' }] });
    expect(r1.statusCode).toBe(200);
    const r2 = await send({ toolUseId: 'p2', page: { text: 'x'.repeat(LIMITS.page + 1) } });
    expect(r2.statusCode).toBe(200);
    const r3 = await send({ toolUseId: 'p3', files: Array.from({ length: 101 }, (_, i) => ({ path: `f${i}`, base64: 'AA==' })) });
    expect(r3.statusCode).toBe(200);
    const vs = readRecord(beta(), 'partial1234')!.versions;
    expect(vs).toHaveLength(3);
    expect(vs[0].files.map((f) => f.path)).toEqual(['ok.png']);
    expect(vs[0].skipped).toMatchObject([{ path: '../x' }]);
    expect(vs[1]).toMatchObject({ linkOnly: true, page: null });
    expect(vs[2].files).toHaveLength(LIMITS.files);
  });

  it('answers 400 for a bad address or a file or page that is not the right shape, saving nothing', async () => {
    const sid = session(beta());
    const send = (extra: Record<string, unknown>) => mod({ sessionId: sid, url: 'https://claude.ai/artifact/limits1234', ...extra });
    expect((await send({ url: 'https://example.test/x' })).statusCode).toBe(400);
    expect((await send({ files: [{ path: 'x' }] })).statusCode).toBe(400);
    expect((await send({ files: 'x' })).statusCode).toBe(400);
    expect((await send({ page: { name: 'a.html' } })).statusCode).toBe(400);
    expect(readRecord(beta(), 'limits1234')).toBeNull();
  });
});

describe("the window's routes", () => {
  it('need a login, and a CSRF token to change anything', async () => {
    expect((await call('GET', `/api/artifacts?${q({ project: alpha() })}`, undefined, { login: false })).statusCode).toBe(401);
    expect((await call('POST', '/api/artifacts/seen', { project: alpha(), id: ID }, { login: false })).statusCode).toBe(401);
    expect((await call('POST', '/api/artifacts/seen', { project: alpha(), id: ID }, { csrf: false })).statusCode).toBe(403);
  });

  it("list a project's own artifacts only, newest first, with isNew and the transcript pass state", async () => {
    await recordPublish(beta(), { url: 'https://claude.ai/artifact/onlybeta123', title: 'Beta only', page: { text: 'b' } });
    const a = (await call('GET', `/api/artifacts?${q({ project: alpha() })}`)).json();
    const ids = a.artifacts.map((x: { id: string }) => x.id);
    expect(ids).toContain(ID);
    expect(ids).not.toContain('onlybeta123');
    expect(a.artifacts[0]).toEqual(expect.objectContaining({ id: expect.any(String), url: expect.any(String), title: expect.any(String), versions: expect.any(Number), isNew: expect.any(Boolean), latest: expect.objectContaining({ n: expect.any(Number) }) }));
    expect(['running', 'done']).toContain(a.backfill.state);
    const b = (await call('GET', `/api/artifacts?${q({ project: beta() })}`)).json();
    expect(b.artifacts.map((x: { id: string }) => x.id)).toContain('onlybeta123');
    expect(b.artifacts.map((x: { id: string }) => x.id)).not.toContain(ID);
  });

  it('refuse a project that is not an absolute folder under the project roots', async () => {
    expect((await call('GET', `/api/artifacts?${q({ project: 'alpha' })}`)).statusCode).toBe(400);
    expect((await call('GET', `/api/artifacts?${q({ project: outside })}`)).statusCode).toBe(400);
  });

  it('refuse any folder that is not a project itself: a project root, a folder inside a project; a nested project and a sibling named alike are their own', async () => {
    const projects = path.join(root, 'projects');
    fs.mkdirSync(path.join(beta(), 'src'), { recursive: true });
    // A nested project: an app in the Android apps folder, inside the apps folder's own project.
    const dev = path.join(projects, 'apphub');
    const app1 = path.join(dev, 'app1');
    fs.mkdirSync(app1, { recursive: true });
    fs.writeFileSync(path.join(app1, 'CLAUDE.md'), '## This app\n- Package id: com.example.app1\n');
    const before = t.ctx.settings.get().androidRoot;
    t.ctx.settings.update({ androidRoot: dev });
    try {
      await recordPublish(app1, { url: 'https://claude.ai/artifact/nestedapp1', page: { text: 'n' } });
      fs.mkdirSync(path.join(projects, 'beta-x'), { recursive: true });
      await recordPublish(path.join(projects, 'beta-x'), { url: 'https://claude.ai/artifact/siblingbx1', page: { text: 's' } });
      for (const folder of [projects, path.join(beta(), 'src'), path.join(app1, 'src')]) {
        fs.mkdirSync(folder, { recursive: true });
        const r = await call('GET', `/api/artifacts?${q({ project: folder })}`);
        expect(r.statusCode, folder).toBe(400);
        expect(r.json().error).toMatch(/isn't a project folder/);
        expect((await call('GET', `/api/artifacts/item?${q({ project: folder, id: 'onlybeta123' })}`)).statusCode).toBe(400);
        expect((await call('GET', `/api/artifacts/page?${q({ project: folder, id: 'onlybeta123', n: '1' })}`)).statusCode).toBe(400);
        expect((await call('POST', '/api/artifacts/seen', { project: folder, id: 'onlybeta123' })).statusCode).toBe(400);
      }
      expect(fs.existsSync(path.join(projects, '.codeworks'))).toBe(false); // the root never got a store
      const ids = async (folder: string) => (await call('GET', `/api/artifacts?${q({ project: folder })}`)).json().artifacts.map((x: { id: string }) => x.id);
      expect(await ids(app1)).toEqual(['nestedapp1']);
      expect(await ids(dev)).toEqual([]);
      expect(await ids(path.join(projects, 'beta-x'))).toEqual(['siblingbx1']);
      expect(await ids(beta())).not.toContain('siblingbx1');
    } finally { t.ctx.settings.update({ androidRoot: before }); }
    expect((await call('GET', '/api/artifacts')).statusCode).toBe(400);
    expect((await call('GET', `/api/artifacts/item?${q({ project: alpha(), id: '../x' })}`)).statusCode).toBe(400);
  });

  it('item gives the record with versions newest first; 404 for another project\'s artifact', async () => {
    const r = await call('GET', `/api/artifacts/item?${q({ project: beta(), id: 'onlybeta123' })}`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: 'onlybeta123', title: 'Beta only', versions: [{ n: 1 }] });
    expect((await call('GET', `/api/artifacts/item?${q({ project: alpha(), id: 'onlybeta123' })}`)).statusCode).toBe(404);
  });

  it('page assembles a version with its files inlined, lists what is missing, and is never cached', async () => {
    const p = path.join(root, 'projects', 'gamma');
    fs.mkdirSync(p);
    await recordPublish(p, { url: A, toolUseId: 'p1', page: { name: 'i.html', text: '<link href="s.css"><img src="a.png"><img src="gone.png"><img src="https://x.test/c.png">' }, files: [{ path: 's.css', data: bytes('b{}') }, { path: 'a.png', data: bytes('PNG') }] });
    await recordPublish(p, { url: A, toolUseId: 'p2', page: { name: 'n.md', text: '# note <b>' } });
    await recordPublish(p, { url: 'https://claude.ai/artifact/linkonly123', linkOnly: true });
    const r = await call('GET', `/api/artifacts/page?${q({ project: p, id: ID, n: '1' })}`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const j = r.json();
    expect(j.kind).toBe('html');
    expect(j.html).toContain(`src="data:image/png;base64,${Buffer.from('PNG').toString('base64')}"`);
    expect(j.html).toContain('href="data:text/css;base64,');
    expect(j.html).toContain('src="https://x.test/c.png"');
    expect(j.missing).toEqual(['gone.png']);
    expect(j.bytes).toBe(Buffer.byteLength(j.html));
    const md = (await call('GET', `/api/artifacts/page?${q({ project: p, id: ID, n: '2' })}`)).json();
    expect(md).toEqual({ kind: 'md', html: '# note <b>', missing: [], bytes: 10 });
    const none = (await call('GET', `/api/artifacts/page?${q({ project: p, id: 'linkonly123', n: '1' })}`)).json();
    expect(none).toEqual({ kind: 'none', html: '', missing: [], bytes: 0 });
    expect((await call('GET', `/api/artifacts/page?${q({ project: p, id: ID, n: '9' })}`)).statusCode).toBe(404);
    expect((await call('GET', `/api/artifacts/page?${q({ project: p, id: ID, n: 'x' })}`)).statusCode).toBe(400);
    expect((await call('GET', `/api/artifacts/page?${q({ project: alpha(), id: 'linkonly123', n: '1' })}`)).statusCode).toBe(404);
  });

  it('seen clears isNew and tells the windows', async () => {
    const before = (await call('GET', `/api/artifacts?${q({ project: beta() })}`)).json().artifacts.find((x: { id: string }) => x.id === 'onlybeta123');
    expect(before.isNew).toBe(true);
    const seen: Array<Record<string, unknown>> = [];
    const on = (m: Record<string, unknown>) => { if (m.t === 'artifacts') seen.push(m); };
    t.ctx.bus.on('broadcast', on);
    const r = await call('POST', '/api/artifacts/seen', { project: beta(), id: 'onlybeta123' });
    t.ctx.bus.off('broadcast', on);
    expect(r.json()).toEqual({ ok: true });
    expect(seen).toEqual([{ t: 'artifacts', project: beta() }]);
    const after = (await call('GET', `/api/artifacts?${q({ project: beta() })}`)).json().artifacts.find((x: { id: string }) => x.id === 'onlybeta123');
    expect(after.isNew).toBe(false);
    expect((await call('POST', '/api/artifacts/seen', { project: beta(), id: 'nothere123' })).statusCode).toBe(404);
  });
});
