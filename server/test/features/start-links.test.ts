import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { featureOn, loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { EDU_DEFAULT } from '../../src/features/types.js';
import { feature } from '../../src/features/start-links/index.js';
import { hasUnsafeChar } from '../../src/lib/promptData.js';
import { isUnsafeCodePoint } from '../../../web/src/features/start-links/unsafeText.ts';
import { setGroup } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Start links: the folder check the banner uses, the feature switch, and the web and server unsafe-character lists agreeing.
let tmp: string;
let proj: string;
let t: TestCtx;
let app: FastifyInstance;
let restoreEdition: (() => void) | null = null;

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlinks-')));
  const root = path.join(tmp, 'roots'); proj = path.join(root, 'demo');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  restoreEdition = setEditionForTests('home');
  t = makeCtx([root]);
  const f = await loadFeatures(t.ctx);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
});
afterAll(async () => { await stopFeatures(); restoreEdition?.(); await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });

describe('the definition', () => {
  it('is an Education feature in both editions: on in the clean edition, off at home', () => {
    expect(feature).toMatchObject({ id: 'start-links', group: 'edu', edition: 'both', defaultOn: EDU_DEFAULT, idea: 103 });
  });
});

describe('the folder check', () => {
  it('answers 404 with the off marker while the Education switch is off, and works once it is on', async () => {
    expect(featureOn('start-links')).toBe(false);
    const off = await get(`/api/start-links/check?folder=${encodeURIComponent(proj)}`);
    expect(off.statusCode).toBe(404);
    expect(off.headers['x-codeworks-feature-off']).toBe('start-links');
    expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
    expect(featureOn('start-links')).toBe(true);
  });
  it('says ok for a project folder a session could start in, and why not for the rest, starting nothing', async () => {
    const ok = (await get(`/api/start-links/check?folder=${encodeURIComponent(proj)}`)).json();
    expect(ok).toEqual({ ok: true });
    const locked = (await get(`/api/start-links/check?folder=${encodeURIComponent(path.join(proj, '.git'))}`)).json();
    expect(locked.ok).toBe(false);
    expect(locked.why).toMatch(/locked/);
    expect((await get(`/api/start-links/check?folder=${encodeURIComponent('/etc')}`)).json()).toMatchObject({ ok: false, why: expect.stringMatching(/not inside a project/) });
    expect((await get(`/api/start-links/check?folder=${encodeURIComponent(path.join(tmp, 'gone'))}`)).json().ok).toBe(false);
    expect((await get('/api/start-links/check')).json().ok).toBe(false);
  });
});

describe('the unsafe-character lists', () => {
  it('agree on every code point (web/src/features/start-links/unsafeText.ts and server/src/lib/promptData.ts)', () => {
    const wrong: number[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      if (isUnsafeCodePoint(cp) !== hasUnsafeChar(String.fromCodePoint(cp), '')) wrong.push(cp);
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });
});
