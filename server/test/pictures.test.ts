import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import pictureRoutes from '../src/routes/pictures.js';
import { markedName, earlierVersions } from '../src/services/markup.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The feature "Mark up pictures before they go to Claude": the editor reads pictures from the session's uploads folder
// and saves the marked copy beside them; after a blur the unblurred original (and every earlier version) is removed.

const PNG = (tail: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(tail)]);

function multipart(parts: Array<{ name: string; value?: string; filename?: string; type?: string; data?: Buffer }>) {
  const b = '----cwmarkup';
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${p.name}"${p.filename ? `; filename="${p.filename}"` : ''}\r\n${p.type ? `Content-Type: ${p.type}\r\n` : ''}\r\n`));
    chunks.push(p.data ?? Buffer.from(p.value ?? ''));
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${b}--\r\n`));
  return { type: `multipart/form-data; boundary=${b}`, payload: Buffer.concat(chunks) };
}

describe('pictures: thumbnails, the Mark up editor and saving the marked copy', () => {
  let t: TestCtx;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let root = '';
  let uploads = '';
  let otherUploads = '';
  const SID = '11111111-2222-3333-4444-555555555555';
  const SID2 = '66666666-7777-8888-9999-000000000000';
  const H = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
  const get = (session: string, p: string) => app.inject({ method: 'GET', url: `/api/pictures?${new URLSearchParams({ session, path: p })}`, headers: H() });
  const save = (session: string, from: string, png: Buffer, removeOriginal = false) => {
    const m = multipart([{ name: 'session', value: session }, { name: 'from', value: from }, { name: 'removeOriginal', value: removeOriginal ? '1' : '0' },
      { name: 'file', filename: 'marked.png', type: 'image/png', data: png }]);
    return app.inject({ method: 'POST', url: '/api/pictures/markup', headers: { ...H(), 'content-type': m.type }, payload: m.payload });
  };
  const put = (dir: string, name: string, data: Buffer | string = PNG('original')) => { const f = path.join(dir, name); fs.writeFileSync(f, data); return f; };

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-pictures-')));
    for (const p of ['demo', 'other']) fs.mkdirSync(path.join(root, p));
    t = makeCtx([root]);
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: SID, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: path.join(root, 'demo') } });
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: SID2, project: 'other', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: path.join(root, 'other') } });
    uploads = path.join(root, 'demo', '.codeworks', 'uploads');
    otherUploads = path.join(root, 'other', '.codeworks', 'uploads');
    fs.mkdirSync(uploads, { recursive: true });
    fs.mkdirSync(otherUploads, { recursive: true });
    app = await buildApp(t.ctx, [pictureRoutes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });

  it('needs a login', async () => {
    expect((await app.inject({ method: 'GET', url: `/api/pictures?session=${SID}&path=/x.png` })).statusCode).toBe(401);
  });

  it('serves a picture from the session\'s uploads folder, never cached', async () => {
    const f = put(uploads, 'phone-1.png');
    const r = await get(SID, f);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.rawPayload.equals(PNG('original'))).toBe(true);
    const j = put(uploads, 'shot.JPG', 'jpeg bytes');
    expect((await get(SID, j)).headers['content-type']).toBe('image/jpeg');
  });

  it('refuses anything outside that folder: another session\'s uploads, the project, a subfolder, a link, a non-picture', async () => {
    const theirs = put(otherUploads, 'theirs.png');
    expect((await get(SID, theirs)).statusCode).toBe(403);
    expect((await get(SID2, theirs)).statusCode).toBe(200);
    const inProject = put(path.join(root, 'demo'), 'secret.png');
    expect((await get(SID, inProject)).statusCode).toBe(403);
    expect((await get(SID, path.join(uploads, '..', 'secret.png'))).statusCode).toBe(403);
    fs.mkdirSync(path.join(uploads, 'sub'), { recursive: true });
    expect((await get(SID, put(path.join(uploads, 'sub'), 'deep.png'))).statusCode).toBe(403);
    fs.symlinkSync(inProject, path.join(uploads, 'link.png'));
    expect((await get(SID, path.join(uploads, 'link.png'))).statusCode).toBe(404);
    expect((await get(SID, put(uploads, 'notes.txt', 'text'))).statusCode).toBe(415);
    expect((await get(SID, 'relative.png')).statusCode).toBe(400);
    expect((await get(SID, path.join(uploads, 'gone.png'))).statusCode).toBe(404);
    expect((await get('99999999-0000-0000-0000-000000000000', put(uploads, 'x.png'))).statusCode).toBe(404);
  });

  it('Save without a blur: the marked copy goes beside the original, which stays', async () => {
    const f = put(uploads, 'browser-a.png');
    const r = await save(SID, f, PNG('marked'));
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toEqual({ path: path.join(uploads, 'browser-a-marked.png'), bytes: PNG('marked').length, removed: [] });
    expect(fs.readFileSync(path.join(uploads, 'browser-a-marked.png')).equals(PNG('marked'))).toBe(true);
    expect(fs.existsSync(f)).toBe(true);
    // A second marked copy of the same picture gets a number, as every upload does.
    expect((await save(SID, f, PNG('again'))).json().path).toBe(path.join(uploads, 'browser-a-marked-1.png'));
    expect(fs.readdirSync(uploads).filter((n) => n.includes('.part-'))).toEqual([]);
  });

  it('Save after a blur removes the original from the uploads folder', async () => {
    const f = put(uploads, 'paste-key.png', PNG('the api key'));
    const r = await save(SID, f, PNG('blurred'), true);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().removed).toEqual([f]);
    expect(fs.existsSync(f)).toBe(false);
    expect(fs.readFileSync(r.json().path).equals(PNG('blurred'))).toBe(true);
    // Nothing in the folder still holds the unblurred picture.
    for (const n of fs.readdirSync(uploads)) if (fs.statSync(path.join(uploads, n)).isFile()) expect(fs.readFileSync(path.join(uploads, n)).includes('the api key'), n).toBe(false);
  });

  it('marking a marked copy again with a blur removes every earlier version too', async () => {
    const f = put(uploads, 'phone-chain.png', PNG('unblurred v0'));
    const first = (await save(SID, f, PNG('arrow v1'))).json().path;
    expect(first).toBe(path.join(uploads, 'phone-chain-marked.png'));
    expect(earlierVersions(t.ctx.kv, first)).toEqual([f]);
    const second = (await save(SID, first, PNG('circle v2'))).json().path;
    expect(second).toBe(path.join(uploads, 'phone-chain-marked-1.png')); // never -marked-marked
    expect(earlierVersions(t.ctx.kv, second)).toEqual([first, f]);
    const last = await save(SID, second, PNG('blurred v3'), true);
    expect(last.json().removed).toEqual([second, first, f]);
    for (const x of [f, first, second]) expect(fs.existsSync(x), x).toBe(false);
    expect(fs.existsSync(last.json().path)).toBe(true);
    expect(earlierVersions(t.ctx.kv, last.json().path)).toEqual([]);
  });

  it('a blur also removes the copies marked earlier from the same picture, and the copies made from those', async () => {
    const a = put(uploads, 'phone-sib.png', PNG('the key, unblurred'));
    // Marked without a blur: the arrow copy still shows the key.
    const a1 = (await save(SID, a, PNG('arrow, key still showing'))).json().path;
    const a1b = (await save(SID, a1, PNG('circle too, key still showing'))).json().path;
    const keep = put(uploads, 'phone-other.png');
    const keepMarked = (await save(SID, keep, PNG('unrelated arrow'))).json().path;
    // Then he blurs the key from the original (the Phone window still showed it).
    const r = await save(SID, a, PNG('blurred'), true);
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().removed).toEqual([a, a1, a1b]);
    for (const x of [a, a1, a1b]) expect(fs.existsSync(x), x).toBe(false);
    expect(fs.existsSync(r.json().path)).toBe(true);
    // An unrelated picture and its marked copy stay, and so does what CodeWorks remembers about them.
    expect(fs.existsSync(keep) && fs.existsSync(keepMarked)).toBe(true);
    expect(earlierVersions(t.ctx.kv, keepMarked)).toEqual([keep]);
    for (const x of [a1, a1b, r.json().path]) expect(earlierVersions(t.ctx.kv, x)).toEqual([]);
    for (const n of fs.readdirSync(uploads)) if (fs.statSync(path.join(uploads, n)).isFile()) expect(fs.readFileSync(path.join(uploads, n)).includes('key still showing'), n).toBe(false);
  });

  it('a copy in another folder that remembers a removed picture is never removed', async () => {
    const a = put(uploads, 'cross.png');
    const elsewhere = put(otherUploads, 'cross-marked.png');
    t.ctx.kv.set('markupSources', { ...t.ctx.kv.get('markupSources', {}), [elsewhere]: [a] });
    const r = await save(SID, a, PNG('blurred'), true);
    expect(r.json().removed).toEqual([a]);
    expect(fs.existsSync(elsewhere)).toBe(true);
  });

  it('an earlier version recorded outside the folder is never removed', async () => {
    const outside = put(path.join(root, 'demo'), 'keep-me.png');
    const f = put(uploads, 'planted.png');
    t.ctx.kv.set('markupSources', { ...t.ctx.kv.get('markupSources', {}), [f]: [outside, path.join(otherUploads, 'theirs.png')] });
    const r = await save(SID, f, PNG('blurred'), true);
    expect(r.json().removed).toEqual([f]);
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.existsSync(path.join(otherUploads, 'theirs.png'))).toBe(true);
  });

  it('refuses a marked copy that is not a PNG, or one for a picture outside the folder; nothing saved or removed', async () => {
    const f = put(uploads, 'bad.png');
    const before = fs.readdirSync(uploads).sort();
    const notPng = await save(SID, f, Buffer.from('<svg>not a png</svg>'), true);
    expect(notPng.statusCode).toBe(415);
    expect(notPng.json().error).toBe('The marked picture must be a PNG.');
    const theirs = await save(SID, path.join(otherUploads, 'theirs.png'), PNG('x'), true);
    expect(theirs.statusCode).toBe(403);
    expect(fs.existsSync(path.join(otherUploads, 'theirs.png'))).toBe(true);
    // A link in the uploads folder to a picture elsewhere is never marked up (or removed).
    const linked = await save(SID, path.join(uploads, 'link.png'), PNG('x'), true);
    expect(linked.statusCode).toBe(404);
    expect(fs.lstatSync(path.join(uploads, 'link.png')).isSymbolicLink()).toBe(true);
    const none = multipart([{ name: 'session', value: SID }, { name: 'from', value: f }]);
    expect((await app.inject({ method: 'POST', url: '/api/pictures/markup', headers: { ...H(), 'content-type': none.type }, payload: none.payload })).statusCode).toBe(400);
    expect(fs.readdirSync(uploads).sort()).toEqual(before);
  });

  it('names the marked copy after the picture', () => {
    expect(markedName('/u/phone-2026.jpg')).toBe('phone-2026-marked.png');
    expect(markedName('/u/x-marked.png')).toBe('x-marked.png');
    expect(markedName('/u/x-marked-3.png')).toBe('x-marked.png');
    expect(markedName('/u/.png')).toBe('.png-marked.png');
  });
});
