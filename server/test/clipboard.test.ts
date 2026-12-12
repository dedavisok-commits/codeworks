import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import clipboardRoutes, { KEEP, MAX_PINS } from '../src/routes/clipboard.js';
import { looksSecret } from '../src/lib/secretish.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { expectFast } from './helpers/timing.js';

let t: TestCtx;
let app: FastifyInstance;
const broadcasts: unknown[] = [];
const call = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: unknown, login = true) =>
  app.inject({ method, url, payload: payload as object, headers: login ? { cookie: t.cookie, 'x-csrf-token': t.csrf } : {} });
const copy = (text: string, source = 'conversation') => call('POST', '/api/clipboard', { text, source });
const list = async (q = '') => (await call('GET', `/api/clipboard${q ? `?q=${encodeURIComponent(q)}` : ''}`)).json().items as Array<{ id: number; preview: string; secret: boolean; pinned: boolean; source: string; length: number }>;

beforeAll(async () => {
  t = makeCtx();
  t.ctx.bus.on('broadcast', (m: unknown) => broadcasts.push(m));
  app = await buildApp(t.ctx, [clipboardRoutes]);
});
afterAll(async () => { await app.close(); await t.cleanup(); });

describe('clipboard history', () => {
  it('requires login, and the CSRF token to record', async () => {
    expect((await call('GET', '/api/clipboard', undefined, false)).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/clipboard', payload: { text: 'x' }, headers: { cookie: t.cookie } })).statusCode).toBe(403);
  });

  it('records copies newest first, moves a repeat to the top, and tells every window without sending the text', async () => {
    broadcasts.length = 0;
    await copy('npm run build');
    await copy('git status', 'terminal');
    await copy('npm run build', 'message-box');
    const items = await list();
    expect(items.map((i) => i.preview)).toEqual(['npm run build', 'git status']);
    expect(items[0].source).toBe('message-box');
    expect(broadcasts).toContainEqual({ t: 'clipboard' });
    expect(JSON.stringify(broadcasts)).not.toContain('npm run build');
  });

  it('skips empty copies and unknown sources become "other"', async () => {
    expect((await copy('   ')).json().saved).toBe(false);
    await copy('odd source', 'Bad Source!');
    expect((await list())[0].source).toBe('other');
  });

  it('keeps the last 50 unpinned items plus pinned ones', async () => {
    const first = (await list()).at(-1)!;
    expect((await call('PUT', `/api/clipboard/${first.id}`, { pinned: true })).statusCode).toBe(200);
    for (let i = 0; i < KEEP + 5; i++) await copy(`item ${i}`);
    const items = await list();
    expect(items.filter((i) => !i.pinned)).toHaveLength(KEEP);
    expect(items[0]).toMatchObject({ id: first.id, pinned: true }); // pinned first, never dropped
    expect(items.some((i) => i.preview === 'item 0')).toBe(false);
    expect(items[1].preview).toBe(`item ${KEEP + 4}`);
  });

  it('hides anything that looks like a key or password, in the list and in search, until fetched on purpose', async () => {
    const key = 'sk-' + 'abcdefghijklmnopqrstuvwxyz123456';
    await copy(`export OPENAI_API_KEY=${key}`);
    await copy('Hunter2!xq');
    const items = (await list()).filter((i) => !i.pinned);
    for (const i of items.slice(0, 2)) { expect(i.secret).toBe(true); expect(i.preview).toBe(''); }
    expect(JSON.stringify(await list())).not.toContain('Hunter2');
    expect(await list('Hunter2')).toHaveLength(0); // search never matches hidden text
    const full = await call('GET', `/api/clipboard/${items[1].id}`);
    expect(full.headers['cache-control']).toBe('no-store');
    expect(full.json().text).toContain(key);
  });

  it('searches the text of normal items', async () => {
    const hits = (await list('item 5')).map((i) => i.preview);
    expect(hits[0]).toBe('item 54');
    expect(hits.length).toBeGreaterThan(3);
    expect(hits.every((p) => p.startsWith('item 5'))).toBe(true);
  });

  it('caps pins, unpins and deletes', async () => {
    const items = await list();
    const unpinned = items.filter((i) => !i.pinned);
    for (const i of unpinned.slice(0, MAX_PINS - 1)) expect((await call('PUT', `/api/clipboard/${i.id}`, { pinned: true })).statusCode).toBe(200);
    const extra = (await list()).find((i) => !i.pinned)!;
    expect((await call('PUT', `/api/clipboard/${extra.id}`, { pinned: true })).statusCode).toBe(409);
    expect((await call('PUT', `/api/clipboard/${items[0].id}`, { pinned: false })).statusCode).toBe(200);
    expect((await call('DELETE', `/api/clipboard/${extra.id}`)).statusCode).toBe(200);
    expect((await call('GET', `/api/clipboard/${extra.id}`)).statusCode).toBe(404);
    expect((await call('PUT', '/api/clipboard/abc', { pinned: true })).statusCode).toBe(400);
  });
});

describe('looksSecret', () => {
  it.each([
    'sk-' + 'ant-api03-abcdefghijklmnopqrstuvwxyz0123456789',
    'DB_PASSWORD=correct-horse-battery',
    'mysql -u root -pS3cretPw orders',
    'https://owner:pa55word@example.com/x',
    'Authorization: Bearer abcdefghijklmnop123456',
    'Hunter2!xq',
    'XyZ9kq2LmPwR',
    'gh' + 'p_abcdefghijklmnopqrstuvwxyz0123456789',
  ])('hides %s', (s) => expect(looksSecret(s)).toBe(true));

  it.each([
    'npm run build',
    'web/src/win/views.tsx:153',
    'Composer.tsx',
    'git log --oneline -5',
    'e2c4f1a9b7d3c5e8f0a2b4c6d8e0f2a4b6c8d0e2', // a commit hash
    '3f2c1b4e-8d7a-4c3b-9e1f-2a3b4c5d6e7f',
    'owner@example.com',
    'useState',
    '#2563eb',
    'The parts table needs a notes column.',
  ])('shows %s', (s) => expect(looksSecret(s)).toBe(false));
});

describe('review fixes', () => {
  it.each([
    'kidxeh-6bowJo-cybrad', 'Crane-Plaza-Rumor7', 'Summer.2024.Pass', 'Hunter2_x9',
    "CREATE USER 'shop'@'localhost' IDENTIFIED BY 'Wkytt2024';", "ALTER USER 'root'@'localhost' IDENTIFIED BY 'n3wPass';",
    "sshpass -p 'MyP@ss' ssh owner@box", "echo 'Tr0ub4dor&3' | sudo -S true",
  ])('hides %s', (s) => expect(looksSecret(s)).toBe(true));

  it.each(['cw-webapp-3', 'npm-run-build', 'v2-speech.spec.ts', 'README.md', 'feature-branch-2'])('still shows %s', (s) => expect(looksSecret(s)).toBe(false));

  it('checks a 1 MB copy quickly', () => {
    for (const big of ['A'.repeat(1_000_000), 'abcdefgh_'.repeat(110_000), ('word '.repeat(200) + '\n').repeat(1000)]) {
      // The best of up to 5 runs under 6 s (helpers/timing.ts): a busy box stalls one run, a slow check is slow on every run.
      expectFast('looksSecret on 1 MB', () => looksSecret(big), 6000);
    }
  });
});

describe('unpinning', () => {
  it('keeps an old item that is unpinned (it counts as just used)', async () => {
    await copy('old pinned thing');
    const old = (await list()).find((i) => i.preview === 'old pinned thing')!;
    // Make room among the pins, then pin it.
    for (const p of (await list()).filter((i) => i.pinned)) await call('PUT', `/api/clipboard/${p.id}`, { pinned: false });
    expect((await call('PUT', `/api/clipboard/${old.id}`, { pinned: true })).statusCode).toBe(200);
    for (let i = 0; i < KEEP + 2; i++) await copy(`newer ${i}`);
    expect((await call('PUT', `/api/clipboard/${old.id}`, { pinned: false })).statusCode).toBe(200);
    const items = await list();
    expect(items[0]).toMatchObject({ id: old.id, pinned: false });
    expect(items.filter((i) => !i.pinned)).toHaveLength(KEEP);
  });
});
