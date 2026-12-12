import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../ctx.js';
import { adb, PACKAGE_RE, SERIAL_RE, type AdbResult, type Device } from '../services/android/adb.js';
import { androidDevices } from '../services/android/devices.js';
import {
  appDetail, appOnDevice, artifactPath, BUILD_RE, buildLog, clearAppData, INSTALL_TIMEOUT_MS, installedApps, installResult, isSystemPackage, launchApp,
  listApps, stopApp, uninstallApp, type RemoveResult,
} from '../services/android/apps.js';
import { readIdentity, testPhones } from '../services/android/testPhones.js';
import { PhoneHold, type Busy } from '../services/android/busy.js';

/**
 * Android tools round 2: apps and builds. The drop folder's apps and builds (read only: each
 * project's own session builds and publishes them), installing one of those APKs on a phone, and an app on a phone
 * (what it is, launch, stop). Never change permissions or roles. Uninstall and Clear app data only on the phone marked
 * as the test phone (checked live: who the phone is, read again on every call) and never for a system app. Every adb
 * call goes through services/android/adb.ts (no shell, refused commands).
 */

const bad = (msg: string, statusCode = 400) => Object.assign(new Error(msg), { statusCode });
/** 409 words for what already runs on the phone (by its adb serial or its own id). */
const INSTALL_BUSY: Record<Busy, string> = {
  install: 'An install is already running on that phone.', remove: 'An uninstall or clear is running on that phone.', flow: 'A mobile flow is running on that phone.',
};
const REMOVE_BUSY: Record<Busy, string> = {
  install: 'An install is running on that phone.', remove: 'An uninstall or clear is already running on that phone.', flow: 'A mobile flow is running on that phone.',
};
const ID_UNREAD = "CodeWorks couldn't read this phone's serial number just now (the ID built into the phone), so it can't tell whether something else is running on it. Check it is connected, then try again.";
const pkgOf = (v: unknown): string => { if (typeof v !== 'string' || !PACKAGE_RE.test(v)) throw bad('Bad package'); return v; };

export default async function androidAppsRoutes(app: FastifyInstance, ctx: Ctx) {
  const devs = androidDevices(ctx);

  /** A serial adb lists right now and that is online, or a 400/404/409. */
  const online = async (serial: unknown): Promise<Device> => {
    if (typeof serial !== 'string' || !SERIAL_RE.test(serial)) throw bad('Bad device');
    const d = await devs.find(serial);
    if (!d) throw bad('That phone is not connected.', 404);
    if (d.state !== 'device') throw bad(`That phone is ${d.state}.`, 409);
    return d;
  };

  app.get('/api/android/apps', async () => listApps());

  app.get('/api/android/apps/:package', async (req) => appDetail(pkgOf((req.params as { package: string }).package)));

  app.get('/api/android/apps/:package/builds/:build/log', async (req, reply) => {
    const p = req.params as { package: string; build: string };
    if (!BUILD_RE.test(p.build)) throw bad('Bad build');
    const log = buildLog(pkgOf(p.package), p.build);
    if (!log) throw bad('That build has no Gradle log.', 404);
    reply.header('Content-Type', 'text/plain; charset=utf-8').header('Cache-Control', 'no-cache').header('X-Log-Truncated', log.truncated ? '1' : '0');
    return log.text;
  });

  app.post('/api/android/devices/:serial/install', async (req) => {
    const b = (req.body ?? {}) as { package?: unknown; build?: unknown; file?: unknown };
    const a = artifactPath(b.package, b.build, b.file);
    if (a.kind === 'aab') throw bad('AAB files go to Play; install an APK.');
    const d = await online((req.params as { serial: string }).serial);
    const hold = new PhoneHold('install');
    try {
      let busy = hold.take(d.serial);
      if (busy) throw bad(INSTALL_BUSY[busy], 409);
      // By the phone's own id too, read live: the same phone over USB and Wi-Fi is one phone. A phone that gives out no id
      // can never be the test phone, so no uninstall, clear or flow can run on it under another serial: its serial is enough.
      const who = await readIdentity(d.serial);
      if (!who.ok && who.why === 'unreachable') throw bad(ID_UNREAD, 502);
      if (who.ok && (busy = hold.take(who.id))) throw bad(INSTALL_BUSY[busy], 409);
      const r = await adb(['-s', d.serial, 'install', '-r', a.path], { timeoutMs: INSTALL_TIMEOUT_MS })
        .catch((e: Error): AdbResult => ({ code: null, stdout: '', stderr: e.message, timedOut: false }));
      return { ...installResult(r), package: a.json.package, build: a.build, file: (b.file as string), versionCode: a.json.versionCode, versionName: a.json.versionName };
    } finally { hold.release(); }
  });

  app.get('/api/android/devices/:serial/apps', async (req) => {
    const d = await online((req.params as { serial: string }).serial);
    return { apps: await installedApps(d.serial) };
  });

  app.get('/api/android/devices/:serial/apps/:package', async (req) => {
    const p = req.params as { serial: string; package: string };
    const pkg = pkgOf(p.package);
    const d = await online(p.serial);
    return appOnDevice(d.serial, pkg);
  });

  app.post('/api/android/devices/:serial/apps/:package/launch', async (req) => {
    const p = req.params as { serial: string; package: string };
    const pkg = pkgOf(p.package);
    const d = await online(p.serial);
    return launchApp(d.serial, pkg);
  });

  app.post('/api/android/devices/:serial/apps/:package/stop', async (req) => {
    const p = req.params as { serial: string; package: string };
    const pkg = pkgOf(p.package);
    const d = await online(p.serial);
    return stopApp(d.serial, pkg);
  });

  /**
   * The test phone only, in this order: one install, uninstall or clear at a time per phone; never a system app (403,
   * or 502 when the phone can't say); then, right before adb runs, the live check that the phone is the marked test
   * phone (testPhones.ts: 403 otherwise, and on any other phone the buttons don't exist).
   */
  const remove = (what: 'uninstall' | 'clear', run: (serial: string, pkg: string) => Promise<RemoveResult>) =>
    app.post(`/api/android/devices/:serial/apps/:package/${what}`, async (req) => {
      const p = req.params as { serial: string; package: string };
      const pkg = pkgOf(p.package);
      const d = await online(p.serial);
      const hold = new PhoneHold('remove');
      try {
        let busy = hold.take(d.serial);
        if (busy) throw bad(REMOVE_BUSY[busy], 409);
        if (await isSystemPackage(d.serial, pkg)) {
          throw bad(`${pkg} is a system app (part of Android or the phone's maker). Only apps someone installed can be uninstalled or have their data cleared.`, 403);
        }
        const tp = testPhones(ctx);
        const before = tp.phoneIdOf(d);
        let id: string;
        try { id = await tp.requireTestPhone(d); }
        finally {
          // Another phone on that adb serial now: let every window see whether it is the test phone.
          if (tp.phoneIdOf(d) !== before) void devs.rebroadcast();
        }
        // By the phone's own id too (no await between this and adb): the same phone on another connection is busy as well.
        if ((busy = hold.take(id))) throw bad(REMOVE_BUSY[busy], 409);
        return { ...(await run(d.serial, pkg)), package: pkg };
      } finally { hold.release(); }
    });
  remove('uninstall', uninstallApp);
  remove('clear', clearAppData);
}
