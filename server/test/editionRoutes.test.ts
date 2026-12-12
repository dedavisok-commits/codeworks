import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/app.js';
import consoleRoutes from '../src/routes/console.js';
import { routesForEdition } from '../src/plugins.js';
import { CORE_SWITCHES, featureInfos, featureOn, loadFeatures, OFF_HEADER, setFeatureOn, unloadFeatures } from '../src/features/loader.js';
import { feature as androidTools } from '../src/features/android-tools/index.js';
import { feature as openclaw } from '../src/features/openclaw/index.js';
import { feature as remoteBoxes } from '../src/features/remote-boxes/index.js';
import { setEditionForTests } from '../src/profile/index.js';
import { consoleJobs } from '../src/services/consoleJobs.js';
import { makeCtx } from './testctx.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// The Android tools, the other boxes and the Control page's OpenClaw column are in both editions, each behind its switch
// (off by default in the clean edition, on at home); the Control page's box column is the home
// edition's only.
let restore: (() => void) | null = null;
afterEach(async () => { restore?.(); restore = null; await unloadFeatures(); });

const SWITCHED = ['/api/android', '/api/android/apps', '/api/android/emulators', '/api/boxes', '/api/boxes/status', '/api/control/openclaw/status'];
const HOME_ONLY = ['/api/control/box/overview'];

async function hasRoutes(urls: string[]): Promise<boolean[]> {
  const t = makeCtx();
  try {
    const app = await buildApp(t.ctx, routesForEdition());
    await app.ready();
    const found = urls.map((url) => app.hasRoute({ method: 'GET', url }));
    await app.close();
    return found;
  } finally { await t.cleanup(); }
}

describe('route list by edition', () => {
  it('the home edition registers the android, boxes and Control routes', async () => {
    expect(await hasRoutes([...SWITCHED, ...HOME_ONLY])).toEqual([...SWITCHED, ...HOME_ONLY].map(() => true));
  });

  it('the clean edition registers the switched ones too, leaves out the box column, and keeps the generic ones', async () => {
    restore = setEditionForTests('clean');
    expect(await hasRoutes(SWITCHED)).toEqual(SWITCHED.map(() => true));
    expect(await hasRoutes(HOME_ONLY)).toEqual([false]);
    expect(await hasRoutes(['/api/projects'])).toEqual([true]);
  });
});

describe('the three switches', () => {
  it('start off in the clean edition and on at home, each with its own switch (Mobile test flows goes with Android tools)', async () => {
    restore = setEditionForTests('clean');
    let t = makeCtx();
    try {
      await loadFeatures(t.ctx);
      const by = (id: string) => featureInfos().find((f) => f.id === id);
      for (const id of ['android-tools', 'openclaw', 'remote-boxes']) expect(by(id), id).toMatchObject({ on: false, switchable: true, edition: 'both', group: 'add' });
      expect(by('android-flows')).toMatchObject({ on: false, needs: 'android-tools', switchable: false });
    } finally { await unloadFeatures(); await t.cleanup(); }
    restore(); restore = null;
    t = makeCtx();
    try {
      await loadFeatures(t.ctx);
      for (const id of ['android-tools', 'openclaw', 'remote-boxes', 'android-flows']) expect(featureOn(id), id).toBe(true);
    } finally { await unloadFeatures(); await t.cleanup(); }
  });

  // clean-optional-features review: these three are the program's own parts; with no loader entry (the loader fell back to
  // "no features" at start) they keep the edition's starting state, so the home box doesn't lose them, nor forget its box
  // sessions.
  it('with no loader entry, each keeps the edition\'s starting state (the same as its folder\'s defaultOn)', async () => {
    await unloadFeatures();
    for (const f of [androidTools, openclaw, remoteBoxes]) expect(CORE_SWITCHES[f.id], f.id).toEqual(f.defaultOn);
    expect(Object.keys(CORE_SWITCHES).sort()).toEqual(['android-tools', 'openclaw', 'remote-boxes']);
    for (const id of Object.keys(CORE_SWITCHES)) expect(featureOn(id), id).toBe(true);
    expect(featureOn('android-flows')).toBe(false); // a feature of its own folder: off without the loader, as before
    restore = setEditionForTests('clean');
    for (const id of Object.keys(CORE_SWITCHES)) expect(featureOn(id), id).toBe(false);
  });

  it('a switched route answers the feature-off 404 while its switch is off, and works again once it is on', async () => {
    const t = makeCtx();
    try {
      await loadFeatures(t.ctx);
      const app = await buildApp(t.ctx, routesForEdition());
      await app.ready();
      const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
      expect((await get('/api/boxes')).statusCode).toBe(200);
      await setFeatureOn('remote-boxes', false);
      const off = await get('/api/boxes');
      expect(off.statusCode).toBe(404);
      expect(off.headers[OFF_HEADER]).toBe('remote-boxes');
      // Every route of a switch goes off with it, and only that switch's.
      for (const url of ['/api/boxes/status']) expect((await get(url)).headers[OFF_HEADER], url).toBe('remote-boxes');
      await setFeatureOn('openclaw', false);
      expect((await get('/api/control/openclaw/status')).headers[OFF_HEADER]).toBe('openclaw');
      await setFeatureOn('remote-boxes', true);
      expect((await get('/api/boxes')).statusCode).toBe(200);
      await app.close();
    } finally { await t.cleanup(); }
  });
});

describe('console helper by edition', () => {
  it('the clean edition starts with no sites, and has no saved Google login nor a route for one', async () => {
    restore = setEditionForTests('clean');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwedition-'));
    const t = makeCtx([dir]);
    try {
      const cj = consoleJobs(t.ctx);
      cj.googleFile = path.join(dir, 'google-login.json');
      fs.writeFileSync(cj.googleFile, JSON.stringify({ email: 'someone@example.com', password: 'pw' }));
      t.ctx.kv.set('consoleSites', null);
      expect(cj.sites()).toEqual([]);
      expect(cj.googleLogin()).toBeNull();
      expect(await cj.google()).toMatchObject({ email: '', hasPassword: false });
      await expect(cj.setGoogle({ email: 'a@b.test', password: 'x' })).rejects.toMatchObject({ statusCode: 404 });
      const app = await buildApp(t.ctx, [consoleRoutes]);
      await app.ready();
      expect(app.hasRoute({ method: 'PUT', url: '/api/console/google' })).toBe(false);
      expect(app.hasRoute({ method: 'PUT', url: '/api/console/sites' })).toBe(true);
      await app.close();
    } finally { await t.cleanup(); fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(IN_CLEAN_SOURCE)('the home edition starts with the four listed sites and keeps its Google login route', async () => {
    const t = makeCtx();
    try {
      t.ctx.kv.set('consoleSites', null);
      expect(consoleJobs(t.ctx).sites().map((s) => s.name)).toEqual(['Google Cloud Console', 'Google Play Console', 'Anthropic Console', 'OpenClaw Control']);
      const app = await buildApp(t.ctx, [consoleRoutes]);
      await app.ready();
      expect(app.hasRoute({ method: 'PUT', url: '/api/console/google' })).toBe(true);
      await app.close();
    } finally { await t.cleanup(); }
  });
});
