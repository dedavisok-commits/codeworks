import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import previewRoutes from '../src/routes/preview.js';
import { makeCtx, type TestCtx } from './testctx.js';

/**
 * GET /api/preview/ports names the session's project by its folder as well as its name (projectPath), so the Preview
 * window can keep the last page opened for each project under its folder: two projects may share a name in different
 * roots. A session in no project (or none named) gets null for both. The list itself is read from `ss`, /proc and
 * Apache's config only, as always: nothing is sent to any port.
 */
const PROJECT_ID = 'a1a1a1a1-1111-4222-8333-444444444444';
const FOLDER_ID = 'a2a2a2a2-1111-4222-8333-444444444444';

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let blog: string;
let loose: string;

const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwprev-')));
  blog = path.join(root, 'blog');
  fs.mkdirSync(path.join(blog, '.git'), { recursive: true });
  loose = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwprev-loose-')));
  t = makeCtx([root]);
  t.ctx.kv.set('ourServers', []); // the route's list of servers elsewhere stays empty: nothing is looked up for it
  app = await buildApp(t.ctx, [previewRoutes]);
  for (const [id, cwd] of [[PROJECT_ID, blog], [FOLDER_ID, loose]] as const) {
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: path.basename(cwd), agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
    t.ctx.sessions.get(id)!.cwd = cwd;
  }
});
afterAll(async () => {
  await app?.close();
  await t?.cleanup();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(loose, { recursive: true, force: true });
});

describe("GET /api/preview/ports names the session's project", () => {
  it('by name and folder for a session in a project', async () => {
    const r = await get(`/api/preview/ports?session=${PROJECT_ID}`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ project: 'blog', projectPath: blog });
  });

  it('as null for a session outside every project, and for none', async () => {
    for (const q of [`?session=${FOLDER_ID}`, '']) {
      const r = await get(`/api/preview/ports${q}`);
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ project: null, projectPath: null });
    }
  });
});
