import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { REPO_ROOT, WEB_DIST } from '../src/config.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The server tests answer the same whether or not a web build (web/dist) is on disk (2026-11-11: loader.test.ts and
// lms-link.test.ts failed once one was built, getting the app page for /API/sw-eng/hello). vitest.config.ts points
// CODEWORKS_WEB_DIST at a folder that never exists; the page itself is tested here with a folder of this test's own.

let t: TestCtx;
let dist: string;
const apps: FastifyInstance[] = [];

beforeAll(() => {
  t = makeCtx();
  dist = fs.mkdtempSync(path.join(process.env.CODEWORKS_TEST_TMP_ROOT ?? os.tmpdir(), 'web-dist-'));
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>CodeWorks test page</title>');
});
afterAll(async () => {
  for (const a of apps) await a.close();
  await t.cleanup();
  fs.rmSync(dist, { recursive: true, force: true });
});

async function app(opts?: { webDist?: string }): Promise<FastifyInstance> {
  const a = await buildApp(t.ctx, [], opts);
  apps.push(a);
  return a;
}

describe('the web build the server hands out', () => {
  it('under the tests is a folder that never exists, never the repo\'s web/dist', () => {
    expect(process.env.CODEWORKS_WEB_DIST).toBeTruthy();
    expect(WEB_DIST).toBe(path.resolve(process.env.CODEWORKS_WEB_DIST!));
    expect(WEB_DIST).not.toBe(path.join(REPO_ROOT, 'web', 'dist'));
    expect(fs.existsSync(WEB_DIST)).toBe(false);
  });

  it('with no build, an unknown address gets the not-found answer, never a page', async () => {
    const a = await app();
    for (const url of ['/', '/somewhere', '/API/sw-eng/hello']) {
      const r = await a.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
      expect(r.statusCode, url).toBe(404);
      expect(r.headers['content-type'] ?? '', url).not.toMatch(/text\/html/);
    }
  });

  it('with a build (the live server), the app page answers every non-API address; /api/ and /ws stay not found', async () => {
    const a = await app({ webDist: dist });
    const login = { cookie: t.cookie }; // signed in, as the browser is (an address written /API/... is checked like /api/)
    for (const url of ['/', '/somewhere', '/API/sw-eng/hello']) {
      const r = await a.inject({ method: 'GET', url, headers: login });
      expect(r.statusCode, url).toBe(200);
      expect(r.headers['content-type'], url).toMatch(/text\/html/);
      expect(r.headers['cache-control'], url).toBe('no-cache');
      expect(r.body, url).toContain('CodeWorks test page');
    }
    for (const url of ['/api/no-such-route', '/ws/no-such']) {
      const r = await a.inject({ method: 'GET', url, headers: login });
      expect(r.statusCode, url).toBe(404);
      expect(r.json(), url).toEqual({ error: 'Not found' });
    }
  });
});
