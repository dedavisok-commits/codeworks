import type { Ctx } from '../../ctx.js';
import { adb, flatText, hostDevices, parseGetprop, SERIAL_RE, type Device } from './adb.js';
import { testPhones, type AndroidDevice } from './testPhones.js';

export { parseGetprop } from './adb.js';
export type { AndroidDevice } from './testPhones.js';

/**
 * The phones adb can see, polled every 3 s over the adb server's socket (nothing started when no server runs).
 * Published as ctx.snapshot.android for the hello message and broadcast as { t: 'android' } on change. Each device
 * carries `testPhone` (and `phoneId` when known): while a test phone is marked, every online device is asked who it is
 * once per connection (one `adb shell getprop`, see testPhones.ts); with none marked, no process is spawned.
 */

export interface AndroidSnapshot { devices: AndroidDevice[]; at: number }

export class AndroidDevices {
  private last = '';
  private running: Promise<AndroidDevice[]> | null = null;
  /** Broadcast after the next read even if nothing changed (a phone was just marked or unmarked). */
  private forceNext = false;
  /** Android tools is switched off (stop): no reads, and the list stays empty until start. */
  private off = false;
  /** Bumped by stop: a read that started before it finishes into nothing (it never puts the phones back). */
  private gen = 0;
  constructor(private ctx: Ctx, private list: () => Promise<Device[]> = () => hostDevices()) {
    if (!ctx.snapshot.android) ctx.snapshot.android = { devices: [], at: 0 } satisfies AndroidSnapshot;
    // A device that said who it is after its list went out (testPhones.ts): publish the list again.
    testPhones(ctx).onChange = () => void this.rebroadcast();
  }

  get devices(): AndroidDevice[] { return (this.ctx.snapshot.android as AndroidSnapshot).devices; }

  /** Read the list now (one read at a time; callers during a read share it). A failed read keeps the last list. */
  refresh(): Promise<AndroidDevice[]> {
    // Switched off: nothing asks adb for phones, and the list stays the empty one stop published.
    if (this.off) return Promise.resolve(this.devices);
    if (!this.running) {
      const gen = this.gen;
      const p: Promise<AndroidDevice[]> = this.list().then((raw) => testPhones(this.ctx).decorate(raw)).then((devices) => {
        // The switch went off while this read ran: its phones are not put back into the list.
        if (gen !== this.gen) return this.devices;
        const at = Date.now();
        const j = JSON.stringify(devices);
        this.ctx.snapshot.android = { devices, at } satisfies AndroidSnapshot;
        if (j !== this.last || this.forceNext) {
          this.last = j;
          this.forceNext = false;
          this.ctx.bus.broadcast({ t: 'android', android: this.ctx.snapshot.android });
        }
        return devices;
      }).catch(() => this.devices).finally(() => { if (this.running === p) this.running = null; });
      this.running = p;
    }
    return this.running;
  }

  /**
   * Android tools switched off: the list goes empty for every open page, a read under way is dropped, and the list sent
   * last is forgotten, so the first read after start goes out even when the same phones are still connected.
   */
  stop(): void {
    this.off = true;
    this.gen++;
    this.running = null;
    this.last = '';
    this.forceNext = false;
    this.ctx.snapshot.android = { devices: [], at: Date.now() } satisfies AndroidSnapshot;
    this.ctx.bus.broadcast({ t: 'android', android: this.ctx.snapshot.android });
  }

  /** Android tools switched on (again): reads start; the first one is broadcast (stop forgot the last list). */
  start(): void { this.off = false; }

  /** A fresh read that starts after any read in progress, broadcast whether or not the list changed. */
  async rebroadcast(): Promise<AndroidDevice[]> {
    if (this.running) await this.running;
    this.forceNext = true;
    return this.refresh();
  }

  /** A serial that is valid and in the current list (read fresh), else null. */
  async find(serial: unknown): Promise<AndroidDevice | null> {
    if (typeof serial !== 'string' || !SERIAL_RE.test(serial)) return null;
    const list = await this.refresh();
    return list.find((d) => d.serial === serial) ?? null;
  }
}

const instances = new WeakMap<object, AndroidDevices>();
export function androidDevices(ctx: Ctx): AndroidDevices {
  let a = instances.get(ctx);
  if (!a) { a = new AndroidDevices(ctx); instances.set(ctx, a); }
  return a;
}

/** Starts the phone list's refresh every 3 s; returns what stops it (the Android tools feature's switch). */
export function startAndroid(ctx: Ctx): () => void {
  const a = androidDevices(ctx);
  a.start();
  void a.refresh();
  const t = setInterval(() => void a.refresh(), 3000);
  t.unref();
  return () => {
    clearInterval(t);
    // Turned off: the phone list goes empty everywhere, and turning it on again sends the phones out afresh.
    a.stop();
  };
}

/* ---------------- details on demand ---------------- */

export interface DeviceDetails {
  serial: string;
  model?: string;
  manufacturer?: string;
  release?: string;
  sdk?: number;
  battery?: { level: number; charging: boolean };
  wifi?: string;
}


/** `dumpsys battery` → level (0-100) and charging (status 2 = charging, 5 = full while plugged, or any power source). */
export function parseBattery(text: string): { level: number; charging: boolean } | undefined {
  const level = /^\s*level:\s*(\d+)/m.exec(text);
  const scale = /^\s*scale:\s*(\d+)/m.exec(text);
  if (!level) return undefined;
  const pct = scale && Number(scale[1]) > 0 ? Math.round((Number(level[1]) * 100) / Number(scale[1])) : Number(level[1]);
  const status = /^\s*status:\s*(\d+)/m.exec(text)?.[1];
  const powered = /^\s*(AC|USB|Wireless|Dock) powered:\s*true/im.test(text);
  return { level: Math.max(0, Math.min(100, pct)), charging: status === '2' || (status === '5' && powered) || (!status && powered) };
}

/** The Wi-Fi network name from `cmd wifi status`, when Android lets the shell read it. */
export function parseWifi(text: string): string | undefined {
  const m = /connected to "([^"\n]{1,64})"/i.exec(text) ?? /\bSSID: "([^"\n]{1,64})"/.exec(text);
  if (!m || /<unknown ssid>/i.test(m[1])) return undefined;
  return flatText(m[1], 64) || undefined;
}

export async function deviceDetails(serial: string): Promise<DeviceDetails> {
  const sh = (cmd: string[]) => adb(['-s', serial, 'shell', ...cmd], { timeoutMs: 8000 }).then((r) => (r.code === 0 ? r.stdout : '')).catch(() => '');
  const [props, battery, wifi] = await Promise.all([sh(['getprop']), sh(['dumpsys', 'battery']), sh(['cmd', 'wifi', 'status'])]);
  const p = parseGetprop(props);
  const d: DeviceDetails = { serial };
  const put = (k: 'model' | 'manufacturer' | 'release', v: string | undefined) => { const x = v ? flatText(v, 80) : ''; if (x) d[k] = x; };
  put('model', p['ro.product.model']);
  put('manufacturer', p['ro.product.manufacturer']);
  put('release', p['ro.build.version.release']);
  const sdk = Number(p['ro.build.version.sdk']);
  if (Number.isInteger(sdk) && sdk > 0) d.sdk = sdk;
  const b = parseBattery(battery);
  if (b) d.battery = b;
  const w = parseWifi(wifi);
  if (w) d.wifi = w;
  return d;
}
