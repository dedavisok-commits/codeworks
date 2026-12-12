import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import boardAssetsRoutes, { imageMime, looksLike, uploadName, nameFragment, existingUploadDir, MAX_LISTED } from '../src/routes/boardAssets.js';
import { makeCtx, type TestCtx } from './testctx.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png-body')]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpg-body')]);
const GIF = Buffer.from('GIF89a-gif-body');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBPVP8 body')]);
const SECRET = Buffer.concat([PNG, Buffer.from('TOP-SECRET-OUTSIDE')]);

let tmp: string, root: string, proj: string, up: string, outside: string;
let t: TestCtx, app: FastifyInstance;

const q = encodeURIComponent;
const get = (url: string, auth = true) => app.inject({ method: 'GET', url, headers: auth ? { cookie: t.cookie } : {} });
const list = (project = proj) => get(`/api/boards/uploads?project=${q(project)}`);
const file = (name: string, project = proj) => get(`/api/boards/uploads/file?project=${q(project)}&name=${q(name)}`);
const put = (name: string, data: Buffer, mtimeSec: number, dir = up) => {
  const f = path.join(dir, name);
  fs.writeFileSync(f, data);
  fs.utimesSync(f, mtimeSec, mtimeSec);
  return f;
};

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwassets-'));
  root = path.join(tmp, 'projects');
  proj = path.join(root, 'demo');
  up = path.join(proj, '.codeworks', 'uploads');
  outside = path.join(tmp, 'outside');
  fs.mkdirSync(up, { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.png'), SECRET);
  t = makeCtx([root]);
  app = await buildApp(t.ctx, [boardAssetsRoutes]);

  put('phone-2026-10-10-09-00-00.png', PNG, 1_000_100);
  put('browser-2026-10-10-09-05-00.png', PNG, 1_000_300);
  put('photo.jpg', JPG, 1_000_050);
  put('Scan.JPEG', JPG, 1_000_040);
  put('anim.gif', GIF, 1_000_030);
  put('pic.webp', WEBP, 1_000_200);
  put('notes.txt', Buffer.from('hello'), 1_000_400);
  put('evil.svg', Buffer.from('<svg onload="alert(1)"/>'), 1_000_400);
  put('fake.png', Buffer.from('<html>not an image</html>'), 1_000_400);
  put('.hidden.png', PNG, 1_000_400);
  put('half.png.part-123', PNG, 1_000_400);
  fs.mkdirSync(path.join(up, 'folder.png'));
  fs.symlinkSync(path.join(outside, 'secret.png'), path.join(up, 'link.png'));
  fs.symlinkSync(path.join(up, 'photo.jpg'), path.join(up, 'inner-link.jpg'));
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('board asset helpers', () => {
  it('maps image extensions to mime types, case-insensitively, and nothing else', () => {
    expect(imageMime('a.png')).toBe('image/png');
    expect(imageMime('a.JPG')).toBe('image/jpeg');
    expect(imageMime('a.jpeg')).toBe('image/jpeg');
    expect(imageMime('a.gif')).toBe('image/gif');
    expect(imageMime('a.WebP')).toBe('image/webp');
    for (const n of ['a.svg', 'a.txt', 'a', 'a.png.part-1', 'png', 'a.heic', 'a.html']) expect(imageMime(n), n).toBeNull();
  });

  it('sniffs the real content type', () => {
    expect(looksLike('image/png', PNG)).toBe(true);
    expect(looksLike('image/png', JPG)).toBe(false);
    expect(looksLike('image/jpeg', JPG)).toBe(true);
    expect(looksLike('image/gif', GIF)).toBe(true);
    expect(looksLike('image/gif', Buffer.from('GIF8'))).toBe(false);
    expect(looksLike('image/webp', WEBP)).toBe(true);
    expect(looksLike('image/webp', Buffer.from('RIFF....AVI '))).toBe(false);
    expect(looksLike('image/png', Buffer.alloc(0))).toBe(false);
    expect(looksLike('image/svg+xml', PNG)).toBe(false);
  });

  it('accepts only bare file names', () => {
    expect(uploadName('phone-1.png')).toBe('phone-1.png');
    expect(uploadName('my shot (2).png')).toBe('my shot (2).png');
    for (const n of ['', '..', '.', '../x.png', 'a/b.png', '/etc/passwd', '..\\x.png', 'a\\b.png', 'x\0.png', '.hidden.png', 'x'.repeat(256), 42, null, undefined]) {
      expect(() => uploadName(n), JSON.stringify(n)).toThrow();
    }
  });

  it('makes file-name fragments', () => {
    expect(nameFragment('Login screen')).toBe('Login-screen');
    expect(nameFragment('../../etc/passwd')).toBe('etc-passwd');
    expect(nameFragment('   ')).toBe('frame');
    expect(nameFragment('x'.repeat(80))).toHaveLength(40);
  });

  it('does not create a missing uploads folder', () => {
    const p = path.join(root, 'fresh-helper');
    fs.mkdirSync(p);
    expect(existingUploadDir(fs.realpathSync(p))).toBeNull();
    expect(fs.existsSync(path.join(p, '.codeworks'))).toBe(false);
  });
});

describe('GET /api/boards/uploads', () => {
  it('requires login', async () => {
    expect((await get(`/api/boards/uploads?project=${q(proj)}`, false)).statusCode).toBe(401);
    expect((await get(`/api/boards/uploads/file?project=${q(proj)}&name=photo.jpg`, false)).statusCode).toBe(401);
  });

  it('lists only real images, newest first, with size, time and type', async () => {
    const r = await list();
    expect(r.statusCode).toBe(200);
    const body = r.json() as Array<{ name: string; bytes: number; mtime: number; mime: string }>;
    expect(body.map((x) => x.name)).toEqual([
      'browser-2026-10-10-09-05-00.png', 'pic.webp', 'phone-2026-10-10-09-00-00.png', 'photo.jpg', 'Scan.JPEG', 'anim.gif',
    ]);
    expect(body[0]).toEqual({ name: 'browser-2026-10-10-09-05-00.png', bytes: PNG.length, mtime: 1_000_300_000, mime: 'image/png' });
    expect(body.find((x) => x.name === 'Scan.JPEG')?.mime).toBe('image/jpeg');
    expect(body.find((x) => x.name === 'pic.webp')?.mime).toBe('image/webp');
  });

  it('returns [] when the project has no uploads yet, without creating the folder', async () => {
    const p = path.join(root, 'empty');
    fs.mkdirSync(p);
    const r = await list(p);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual([]);
    expect(fs.existsSync(path.join(p, '.codeworks'))).toBe(false);
  });

  it('caps the list and keeps the newest', async () => {
    const p = path.join(root, 'many');
    const d = path.join(p, '.codeworks', 'uploads');
    fs.mkdirSync(d, { recursive: true });
    for (let i = 0; i < MAX_LISTED + 12; i++) put(`shot-${String(i).padStart(4, '0')}.png`, PNG, 2_000_000 + i, d);
    const body = (await list(p)).json() as Array<{ name: string }>;
    expect(body).toHaveLength(MAX_LISTED);
    expect(body[0].name).toBe(`shot-${String(MAX_LISTED + 11).padStart(4, '0')}.png`);
    expect(body.at(-1)!.name).toBe('shot-0012.png');
  });

  it('refuses projects outside the roots and relative paths', async () => {
    expect((await list(outside)).statusCode).toBe(400);
    expect((await list('/etc')).statusCode).toBe(400);
    expect((await get('/api/boards/uploads?project=demo')).statusCode).toBe(400);
    expect((await get('/api/boards/uploads')).statusCode).toBe(400);
    expect((await list(`${proj}/../../outside`)).statusCode).toBe(400);
  });

  it('refuses an uploads folder (or .codeworks) that is a symlink', async () => {
    const a = path.join(root, 'linked-uploads');
    fs.mkdirSync(path.join(a, '.codeworks'), { recursive: true });
    fs.symlinkSync(outside, path.join(a, '.codeworks', 'uploads'));
    expect((await list(a)).statusCode).toBe(400);
    expect((await file('secret.png', a)).statusCode).toBe(400);

    const b = path.join(root, 'linked-codeworks');
    fs.mkdirSync(b);
    fs.mkdirSync(path.join(outside, 'cw', 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'cw', 'uploads', 'x.png'), SECRET);
    fs.symlinkSync(path.join(outside, 'cw'), path.join(b, '.codeworks'));
    expect((await list(b)).statusCode).toBe(400);
    const r = await file('x.png', b);
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain('TOP-SECRET');
  });
});

describe('GET /api/boards/uploads/file', () => {
  it('serves each image type with the right content type', async () => {
    const cases: Array<[string, string, Buffer]> = [
      ['phone-2026-10-10-09-00-00.png', 'image/png', PNG], ['photo.jpg', 'image/jpeg', JPG], ['Scan.JPEG', 'image/jpeg', JPG],
      ['anim.gif', 'image/gif', GIF], ['pic.webp', 'image/webp', WEBP],
    ];
    for (const [name, mime, bytes] of cases) {
      const r = await file(name);
      expect(r.statusCode, name).toBe(200);
      expect(r.headers['content-type']).toBe(mime);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['content-security-policy']).toBe("default-src 'none'");
      expect(r.rawPayload.equals(bytes)).toBe(true);
    }
  });

  it('refuses path traversal', async () => {
    for (const name of ['../secret.png', '../../outside/secret.png', '..', '.', 'a/b.png', '/etc/passwd', '..\\secret.png', '.hidden.png', 'x\0.png', '']) {
      const r = await file(name);
      expect(r.statusCode, JSON.stringify(name)).toBe(400);
      expect(r.body).not.toContain('TOP-SECRET');
    }
    // Encoded traversal in the raw query string is decoded first and refused the same way.
    const r = await get(`/api/boards/uploads/file?project=${q(proj)}&name=%2e%2e%2f%2e%2e%2foutside%2fsecret.png`);
    expect(r.statusCode).toBe(400);
  });

  it('refuses symlinks, inside or out', async () => {
    const r = await file('link.png');
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain('TOP-SECRET');
    expect((await file('inner-link.jpg')).statusCode).toBe(400);
  });

  it('refuses non-images, fakes, folders and missing files', async () => {
    expect((await file('notes.txt')).statusCode).toBe(415);
    expect((await file('evil.svg')).statusCode).toBe(415);
    expect((await file('half.png.part-123')).statusCode).toBe(415);
    expect((await file('fake.png')).statusCode).toBe(415);
    expect((await file('folder.png')).statusCode).toBe(404);
    expect((await file('nope.png')).statusCode).toBe(404);
    expect((await file('nope.png', path.join(root, 'empty'))).statusCode).toBe(404);
  });
});

describe('POST /api/boards/uploads (frame snapshot for Claude)', () => {
  const post = (body: unknown, csrf = true) => app.inject({ method: 'POST', url: '/api/boards/uploads', payload: body as object, headers: { cookie: t.cookie, ...(csrf ? { 'x-csrf-token': t.csrf } : {}) } });

  it('saves a PNG in the project uploads folder and returns its path', async () => {
    const p = path.join(root, 'snap');
    fs.mkdirSync(p);
    const r = await post({ project: p, name: 'Login flow', frame: 'Step 1: sign in', png: `data:image/png;base64,${PNG.toString('base64')}` });
    expect(r.statusCode).toBe(200);
    const { path: saved, bytes } = r.json() as { path: string; bytes: number };
    expect(bytes).toBe(PNG.length);
    expect(path.dirname(saved)).toBe(path.join(fs.realpathSync(p), '.codeworks', 'uploads'));
    expect(path.basename(saved)).toMatch(/^board-Login-flow-Step-1-sign-in-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.png$/);
    expect(fs.readFileSync(saved).equals(PNG)).toBe(true);
    // A second snapshot in the same second gets its own file.
    const r2 = await post({ project: p, name: 'Login flow', frame: 'Step 1: sign in', png: PNG.toString('base64') });
    expect(r2.json().path).not.toBe(saved);
    // And it shows up in the list.
    expect(((await list(p)).json() as Array<{ name: string }>).map((x) => x.name)).toContain(path.basename(saved));
  });

  it('validates the request', async () => {
    expect((await post({ project: proj, name: 'b', png: PNG.toString('base64') }, false)).statusCode).toBe(403);
    expect((await post({ project: proj, name: 'b', png: Buffer.from('not a png').toString('base64') })).statusCode).toBe(400);
    expect((await post({ project: proj, name: 'b' })).statusCode).toBe(400);
    expect((await post({ project: proj, png: PNG.toString('base64') })).statusCode).toBe(400);
    expect((await post({ project: outside, name: 'b', png: PNG.toString('base64') })).statusCode).toBe(400);
    expect(fs.readdirSync(outside).filter((f) => f.startsWith('board-'))).toEqual([]);
  });
});
