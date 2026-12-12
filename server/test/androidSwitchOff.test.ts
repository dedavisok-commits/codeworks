import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import androidRoutes from '../src/routes/android.js';
import featureRoutes from '../src/routes/features.js';
import { CORE_INFO, CORE_SWITCHES, featureInfos, loadFeatures, setFeatureOn, unloadFeatures } from '../src/features/loader.js';
import { feature as androidTools } from '../src/features/android-tools/index.js';
import { feature as openclaw } from '../src/features/openclaw/index.js';
import { feature as remoteBoxes } from '../src/features/remote-boxes/index.js';
import { AndroidDevices, type AndroidSnapshot } from '../src/services/android/devices.js';
import type { Device } from '../src/services/android/adb.js';
import { Recorder } from '../src/services/android/media.js';
import { setEditionForTests } from '../src/profile/index.js';
import { makeCtx } from './testctx.js';

// The clean edition's optional add-ons: what happens to the Android tools' own work when its switch goes
// off and on, and how the three core switches are listed when the feature loader has nothing. Never a real phone or the
// real adb server: the phone list is a stand-in function, and the recorder is a spy.

let restore: (() => void) | null = null;
afterEach(async () => { restore?.(); restore = null; vi.restoreAllMocks(); await unloadFeatures(); });

const PHONE = [{ serial: 'DEMO1234', state: 'device', wireless: false, model: 'Demo_Phone_8' }] as unknown as Device[];

// First: the switches set further down stay in the loader's memory for this file (unloadFeatures keeps them).
describe('the three core switches when the feature loader has nothing', () => {
  it('are listed by GET /api/features as the server runs them (on at home), with no switch and no "not loaded" problem', async () => {
    await unloadFeatures();
    for (const f of [androidTools, openclaw, remoteBoxes]) expect(CORE_INFO[f.id], f.id).toEqual({ title: f.title, description: f.description });
    expect(Object.keys(CORE_INFO).sort()).toEqual(Object.keys(CORE_SWITCHES).sort());
    const t = makeCtx();
    try {
      const app = await buildApp(t.ctx, [featureRoutes]);
      await app.ready();
      const r = await app.inject({ method: 'GET', url: '/api/features', headers: { cookie: t.cookie } });
      expect(r.statusCode).toBe(200);
      const body = r.json() as unknown;
      const list = (Array.isArray(body) ? body : (body as { features: unknown[] }).features) as Array<Record<string, unknown>>;
      expect(list.map((f) => f.id)).toEqual(['android-tools', 'openclaw', 'remote-boxes']);
      for (const f of [androidTools, openclaw, remoteBoxes]) {
        const info = list.find((x) => x.id === f.id)!;
        expect(info, f.id).toMatchObject({ title: f.title, group: 'add', edition: 'both', on: true, switchable: false });
        expect(info.problem, f.id).toBeUndefined();
      }
      await app.close();
    } finally { await t.cleanup(); }
    restore = setEditionForTests('clean');
    expect(featureInfos().map((f) => [f.id, f.on])).toEqual([['android-tools', false], ['openclaw', false], ['remote-boxes', false]]);
  });

  it('with the loader loaded, each is listed once, from its folder', async () => {
    const t = makeCtx();
    try {
      await loadFeatures(t.ctx);
      const ids = featureInfos().map((f) => f.id);
      for (const id of Object.keys(CORE_SWITCHES)) expect(ids.filter((x) => x === id), id).toHaveLength(1);
      expect(featureInfos().find((f) => f.id === 'android-tools')).toMatchObject({ switchable: true });
    } finally { await t.cleanup(); }
  });
});

describe('the phone list across the Android tools switch', () => {
  it('turned off and on again with the same phone connected: every page gets the phone back', async () => {
    const t = makeCtx();
    try {
      const sent: Array<{ t: string; android?: AndroidSnapshot }> = [];
      t.ctx.bus.on('broadcast', (m) => sent.push(JSON.parse(JSON.stringify(m))));
      const a = new AndroidDevices(t.ctx, async () => PHONE);
      const lastList = () => sent.filter((m) => m.t === 'android').at(-1)?.android?.devices.length;
      a.start();
      await a.refresh();
      expect(lastList()).toBe(1);
      a.stop(); // what startAndroid's stop does
      expect(lastList()).toBe(0);
      expect((t.ctx.snapshot.android as AndroidSnapshot).devices).toEqual([]);
      a.start();
      await a.refresh();
      expect((t.ctx.snapshot.android as AndroidSnapshot).devices).toHaveLength(1);
      expect(lastList()).toBe(1); // used to stay 0: the same list as before the switch-off was never sent
    } finally { await t.cleanup(); }
  });

  it('a read under way when the switch goes off never puts the phones back, and nothing reads while it is off', async () => {
    const t = makeCtx();
    try {
      const sent: Array<{ t: string; android?: AndroidSnapshot }> = [];
      t.ctx.bus.on('broadcast', (m) => sent.push(JSON.parse(JSON.stringify(m))));
      let reads = 0;
      let answer!: (d: Device[]) => void;
      const a = new AndroidDevices(t.ctx, () => { reads++; return new Promise<Device[]>((r) => { answer = r; }); });
      a.start();
      const pending = a.refresh();
      a.stop();
      answer(PHONE);
      await pending;
      expect((t.ctx.snapshot.android as AndroidSnapshot).devices).toEqual([]);
      expect(sent.filter((m) => m.t === 'android').every((m) => m.android?.devices.length === 0)).toBe(true);
      expect(await a.refresh()).toEqual([]);
      expect(await a.rebroadcast()).toEqual([]);
      expect(await a.find('DEMO1234')).toBeNull();
      expect(reads).toBe(1);
    } finally { await t.cleanup(); }
  });
});

describe('a screen recording when Android tools goes off', () => {
  it('is stopped (its file leaves the phone), not left running behind a Stop button that answers 404', async () => {
    const stopAll = vi.spyOn(Recorder.prototype, 'stopAll').mockResolvedValue(undefined);
    const t = makeCtx();
    try {
      await loadFeatures(t.ctx);
      const app = await buildApp(t.ctx, [androidRoutes]);
      await app.ready();
      await setFeatureOn('openclaw', false);
      expect(stopAll).not.toHaveBeenCalled();
      await setFeatureOn('android-tools', false);
      expect(stopAll).toHaveBeenCalledTimes(1);
      await app.close(); // and once more as it shuts down, as before
      expect(stopAll).toHaveBeenCalledTimes(2);
    } finally { await t.cleanup(); }
  });
});
