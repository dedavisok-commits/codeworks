import { afterAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import noticeRoutes, { noticeRoutesFor } from '../src/routes/notices.js';
import { makeCtx } from './testctx.js';

// GET /third-party-notices.txt: only that one file, plain text, locked down.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cwnoticesroute-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function appFor(file: string) {
  const app = Fastify();
  await app.register(noticeRoutesFor(file));
  await app.ready();
  return app;
}

describe('GET /third-party-notices.txt', () => {
  it('serves the file as sandboxed plain text', async () => {
    const file = path.join(tmp, 'THIRD-PARTY-NOTICES.txt');
    const body = 'THIRD-PARTY NOTICES\n\n<script>alert(1)</script>\nCopyright (c) 2020 Someone\n';
    fs.writeFileSync(file, body);
    const app = await appFor(file);
    try {
      const res = await app.inject({ method: 'GET', url: '/third-party-notices.txt' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.body).toBe(body);
    } finally { await app.close(); }
  });

  it('reads the file on each request', async () => {
    const file = path.join(tmp, 'changing.txt');
    fs.writeFileSync(file, 'one\n');
    const app = await appFor(file);
    try {
      expect((await app.inject({ method: 'GET', url: '/third-party-notices.txt' })).body).toBe('one\n');
      fs.writeFileSync(file, 'two\n');
      expect((await app.inject({ method: 'GET', url: '/third-party-notices.txt' })).body).toBe('two\n');
    } finally { await app.close(); }
  });

  it('answers 404 with a text message when the file is missing', async () => {
    const app = await appFor(path.join(tmp, 'nope.txt'));
    try {
      const res = await app.inject({ method: 'GET', url: '/third-party-notices.txt' });
      expect(res.statusCode).toBe(404);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.body).toMatch(/missing/);
    } finally { await app.close(); }
  });

  it("inside the whole app: serves the repo's notices without a login, while /api still wants one", async () => {
    const t = makeCtx();
    const app = await buildApp(t.ctx, [noticeRoutes]);
    try {
      const res = await app.inject({ method: 'GET', url: '/third-party-notices.txt' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.body.startsWith('THIRD-PARTY NOTICES FOR CODEWORKS')).toBe(true);
      expect((await app.inject({ method: 'GET', url: '/api/me' })).statusCode).toBe(401);
    } finally { await app.close(); await t.cleanup(); }
  });

  it('serves nothing else', async () => {
    const file = path.join(tmp, 'other.txt');
    fs.writeFileSync(file, 'x');
    const app = await appFor(file);
    try {
      for (const url of ['/third-party-notices', '/third-party-notices.txt/x', '/THIRD-PARTY-NOTICES.txt']) {
        expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
      }
    } finally { await app.close(); }
  });
});
