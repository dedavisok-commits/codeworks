import type { ServerFeature } from '../types.js';
import { startAndroid } from '../../services/android/devices.js';
import { startAndroidApps } from '../../services/android/apps.js';

/**
 * Android tools, one switch (in the clean edition, switched off by default): the Phone,
 * Logcat and Android builds windows, the phone badge in the top bar, New project › Android app, the phone mirror and the
 * Mobile test flows (features/android-flows needs this one). The code is the program's own (routes/android*.ts,
 * services/android/, web/src/win/parts); this folder is its switch. While it is off every one of those routes answers the
 * feature-off 404 (plugins.ts), the logcat and mirror sockets are refused (ws.ts), the windows and menus don't show them,
 * and the service below doesn't run: nothing polls adb or watches the apps' build folders.
 */
export const feature: ServerFeature = {
  id: 'android-tools',
  title: 'Android tools',
  description: 'Phone, Logcat and Android builds windows, the phone badge, New project › Android app and Mobile test flows, for building Android apps on a test phone or an emulator.',
  group: 'add',
  edition: 'both',
  defaultOn: { home: true, clean: false },
  service(ctx) {
    // Under test nothing reads the box's phones or drop folder: tests that start every feature's services must never reach
    // the one adb server the sessions share (the Android routes' own tests drive stand-ins).
    if (process.env.VITEST) return () => undefined;
    const stopDevices = startAndroid(ctx); // the phone list, every 3 s
    const apps = startAndroidApps(ctx); // the drop folder: failed builds into the Error inbox
    return () => { apps.stop(); stopDevices(); };
  },
};
