import { test, expect, type Browser, type Page, type Route, type WebSocketRoute } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, CLEAN_COPY } from './helpers';

// The clean edition's copies of the five Android pictures the home edition takes on a real emulator and on real adb
// (v2-android-emulator, v2-android-testphone and v2-android specs): v2-android-emulator.png, v2-phone-emulator-app.png,
// v2-phone-live.png, v2-testphone-emulator.png and v2-logcat-empty.png. Only against a test copy of the clean package
// (CW_COPY_KEY, see marks-clean-kit.ts), which has no adb, no emulator and no phone: everything Android is made up in the
// page, as in marks-phone.spec.ts. The page's /ws carries a made-up device list; every /api/android route is answered in
// the page (the emulator "starts" when Start is pressed, the app "launches", its data is "cleared"); the log stream
// (/ws/logcat) is played by the test, crash included; and the live screen (/ws/mirror) sends its size and two tiny
// packets, which a stand-in decoder in the page turns into a drawn example home screen (the copy's browser needs no
// H.264). Nothing reaches a device. Pictures: crops of the Phone or Logcat window, or the three floating Android windows
// cut to the worksheet, as at home.
const VP = { width: 5120, height: 1440 };
const NAME = `android clean ${Date.now().toString(36)}`;
const PKG = 'com.example.notes';
test.setTimeout(240_000);
test.skip(!CLEAN_COPY, 'The clean edition\'s copies of the emulator pictures: taken only on a clean test copy (marks-clean-kit.ts).');

/* ---------- test data ---------- */
interface Dev { serial: string; state: string; model?: string; wireless: boolean; testPhone?: boolean; phoneId?: string }
const EMU: Dev = { serial: 'emulator-5554', state: 'device', model: 'sdk_gphone64_x86_64', wireless: false, phoneId: 'EMULATOR36X1' };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const build = (code: number, name: string, min: number) => ({
  build: `${code}-test`, package: PKG, versionCode: code, versionName: name, project: `${TEST_PROJECT}/notes`, commit: 'a1b2c3d4e5f6a7b8', builtAt: ago(min), ok: true,
  tasks: ['assembleDebug'], durationMs: 52_000, artifacts: [{ file: `app-debug-${name}.apk`, kind: 'apk', variant: 'debug', bytes: 6_400_000 }], warningCount: 0, errorCount: 0, hasLog: true,
});
const BUILDS = [build(4, '1.0.4', 6), build(3, '1.0.3', 190)];
const BADGING = { package: PKG, versionCode: 4, versionName: '1.0.4', minSdk: 26, targetSdk: 36, compileSdk: 36, abis: [], permissions: ['android.permission.POST_NOTIFICATIONS'], debuggable: true };
const APPS = { apps: [{ package: PKG, latest: BUILDS[0], play: null, builds: BUILDS.length }] };
const DETAIL = { package: PKG, builds: BUILDS, latest: { ...BUILDS[0], warnings: [], errors: [], badging: [{ file: BUILDS[0].artifacts[0].file, badging: BADGING }] }, play: null };
const app = { running: false };
const onDevice = () => ({
  package: PKG, installed: true, versionName: '1.0.4', versionCode: 4, lastUpdateTime: '2026-10-16 02:06:53', installer: null, fromPlay: false,
  debuggable: true, running: app.running, battery: 'optimized', roles: [], permissions: [{ name: 'android.permission.POST_NOTIFICATIONS', granted: true }],
});
let clock = 0;
const ts = () => { clock += 211; const s = 5 + Math.floor(clock / 1000); return `10-16 10:52:${String(s).padStart(2, '0')}.${String(clock % 1000).padStart(3, '0')}`; };
const line = (level: string, tag: string, msg: string, pid = 2425) => ({ ts: ts(), pid, tid: pid, level, tag, msg });
const LINES = [
  line('I', 'ActivityManager', `Start proc 2425:${PKG}/u0a190 for top-activity {${PKG}/.MainActivity}`, 612),
  line('D', 'NotesApp', 'onCreate: loading notes from the database'),
  line('I', 'NotesApp', 'Showing 4 notes'),
  line('I', 'NotesApp', 'Opened note 3'),
  line('D', 'AndroidRuntime', 'Shutting down VM'),
];
const CRASH_LINES = [
  line('E', 'AndroidRuntime', 'FATAL EXCEPTION: main'),
  line('E', 'AndroidRuntime', `Process: ${PKG}, PID: 2425`),
  line('E', 'AndroidRuntime', 'java.lang.NullPointerException: Attempt to invoke virtual method \'java.lang.String com.example.notes.Note.getTitle()\' on a null object reference'),
  line('E', 'AndroidRuntime', '\tat com.example.notes.NoteActivity.showTitle(NoteActivity.kt:42)'),
  line('E', 'AndroidRuntime', '\tat com.example.notes.NoteActivity.onResume(NoteActivity.kt:30)'),
  line('E', 'AndroidRuntime', '\tat android.app.Activity.performResume(Activity.java:8936)'),
];
const CRASH = { id: 'example-crash-1', kind: 'crash', package: PKG, pid: 2425, ts: CRASH_LINES[0].ts, lines: CRASH_LINES };

/* ---------- the made-up Android ---------- */
const fake = { devices: [] as Dev[], ws: null as WebSocketRoute | null, log: null as WebSocketRoute | null };
const snapshot = () => ({ devices: fake.devices, at: Date.now() });
const push = () => fake.ws?.send(JSON.stringify({ t: 'android', android: snapshot() }));
/** A /ws/mirror packet: [flags][8-byte big-endian pts][payload] (MirrorView.tsx parsePacket). */
const packet = (flags: number, payload: number[]) => { const b = Buffer.alloc(9 + payload.length); b[0] = flags; b.writeBigUInt64BE(0n, 1); Buffer.from(payload).copy(b, 9); return b; };

async function useFakeAndroid(page: Page) {
  await page.routeWebSocket((u) => u.pathname === '/ws', (route) => {
    const server = route.connectToServer();
    server.onMessage((m) => {
      if (typeof m === 'string') {
        try {
          const j = JSON.parse(m) as { t?: string; android?: unknown };
          if (j.t === 'hello' || j.t === 'android') { j.android = snapshot(); route.send(JSON.stringify(j)); return; }
        } catch { /* not JSON: pass it on */ }
      }
      route.send(m);
    });
    fake.ws = route;
  });
  await page.routeWebSocket((u) => u.pathname === '/ws/logcat', (route) => {
    fake.log = route;
    route.onMessage(() => undefined);
    setTimeout(() => route.send(JSON.stringify({ t: 'lines', lines: LINES })), 300);
  });
  // The live screen: its size, then an H.264 settings packet (an SPS header only) and a key frame, which the stand-in
  // decoder below draws as the example screen.
  await page.routeWebSocket((u) => u.pathname === '/ws/mirror', (route) => {
    route.onMessage(() => undefined);
    route.send(JSON.stringify({ t: 'meta', name: EMU.model, width: 576, height: 1280 }));
    route.send(packet(1, [0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f, 0x00]));
    route.send(packet(2, [0, 0, 0, 1, 0x65, 0x88, 0x84]));
  });
  await page.route('**/api/android**', (r: Route) => {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    const get = req.method() === 'GET';
    if (p === '/api/android/emulators/cw-e2e/start' && !get) {
      fake.devices = [EMU]; setTimeout(push, 200);
      return r.fulfill({ json: { ok: true, serial: EMU.serial } });
    }
    const act = /^\/api\/android\/devices\/[^/]+\/apps\/[^/]+\/(launch|stop|clear)$/.exec(p);
    if (act && !get) {
      if (act[1] !== 'clear') app.running = act[1] === 'launch';
      return r.fulfill({ json: act[1] === 'clear' ? { ok: true, output: 'Success' } : { ok: true, message: act[1] === 'launch' ? 'Started.' : 'Stopped.' } });
    }
    if (!get) return r.abort(); // nothing else that would change a device leaves the page
    if (p === '/api/android') return r.fulfill({ json: { devices: fake.devices, adb: { path: 'adb', ok: true, version: 'test' }, mdns: true } });
    if (p === '/api/android/emulators') {
      const on = fake.devices.some((d) => d.serial === EMU.serial) ? EMU.serial : null;
      return r.fulfill({ json: [{ name: 'cw-e2e', target: 'android-36', running: on }, { name: 'cw-test', target: 'android-36', running: null }] });
    }
    if (p === '/api/android/apps') return r.fulfill({ json: APPS });
    if (p === `/api/android/apps/${PKG}`) return r.fulfill({ json: DETAIL });
    if (/^\/api\/android\/apps\/[^/]+\/builds\/[^/]+\/log$/.test(p)) return r.fulfill({ status: 200, contentType: 'text/plain', body: 'BUILD SUCCESSFUL in 52s' });
    const dev = /^\/api\/android\/devices\/([^/]+)(\/.*)?$/.exec(p);
    if (dev) {
      const rest = dev[2] ?? '';
      if (!rest) return r.fulfill({ json: { model: EMU.model, manufacturer: 'Google', release: '16', sdk: '36', battery: null } });
      if (rest === '/packages') return r.fulfill({ json: { packages: [PKG] } });
      if (rest === `/apps/${PKG}`) return r.fulfill({ json: onDevice() });
      if (rest.startsWith('/apps/')) return r.fulfill({ json: { package: rest.slice(6), installed: false } });
      if (rest === '/record') return r.fulfill({ json: { recording: false } });
    }
    return r.fulfill({ status: 404, json: { error: 'test data only' } });
  });
}

/** The stand-in decoder: every key frame becomes a drawn example home screen (576 × 1280). */
function standInDecoder() {
  class ExampleDecoder {
    state = 'unconfigured';
    private out: (f: VideoFrame) => void;
    constructor(init: { output: (f: VideoFrame) => void }) { this.out = init.output; }
    static isConfigSupported() { return Promise.resolve({ supported: true }); }
    configure() { this.state = 'configured'; }
    decode(chunk: { timestamp: number }) {
      const c = new OffscreenCanvas(576, 1280);
      const g = c.getContext('2d')!;
      const sky = g.createLinearGradient(0, 0, 0, 1280); sky.addColorStop(0, '#dfe6f5'); sky.addColorStop(0.35, '#5c7ec9'); sky.addColorStop(1, '#141a2b');
      g.fillStyle = sky; g.fillRect(0, 0, 576, 1280);
      g.fillStyle = '#ffffff'; g.font = '22px sans-serif'; g.fillText('10:52', 28, 40);
      g.font = 'bold 64px sans-serif'; g.fillText('10:52', 40, 220); g.font = '26px sans-serif'; g.fillText('Thu, Oct 16', 44, 262);
      const colours = ['#e8453c', '#f4b400', '#0f9d58', '#4285f4', '#ab47bc', '#00acc1', '#ff7043', '#5c6bc0'];
      colours.forEach((col, i) => { g.fillStyle = col; g.beginPath(); g.arc(96 + (i % 4) * 128, 860 + Math.floor(i / 4) * 150, 44, 0, Math.PI * 2); g.fill(); });
      g.fillStyle = '#ffffff'; g.beginPath(); g.roundRect(40, 1150, 496, 64, 32); g.fill();
      g.fillStyle = '#5f6368'; g.font = '24px sans-serif'; g.fillText('Search', 80, 1191);
      this.out(new VideoFrame(c, { timestamp: chunk.timestamp }));
    }
    close() { this.state = 'closed'; }
    flush() { return Promise.resolve(); }
    reset() { this.state = 'unconfigured'; }
  }
  (window as unknown as { VideoDecoder: unknown }).VideoDecoder = ExampleDecoder;
}

let tmuxName = '';
async function newPage(browser: Browser, withFakes = true): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); localStorage.removeItem('cw-android-builds-app'); });
  if (withFakes) { await page.addInitScript(standInDecoder); await useFakeAndroid(page); }
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser, false);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('Android windows on a made-up emulator, and Logcat with nothing connected (clean copy only)', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux;
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(page.locator('[data-dock-id]')).toHaveCount(8);
  const addWindow = async (label: string) => { await page.getByRole('button', { name: /Add window/ }).click(); await page.getByRole('menuitem', { name: label, exact: true }).click(); };

  // The Android builds window, on the app's latest build (the only app, so no App list).
  await addWindow('Android builds');
  const builds = page.getByTestId('android-builds');
  await expect(builds.getByTestId('latest-build')).toContainText('1.0.4', { timeout: 20_000 });

  // The Phone window: Start the cw-e2e emulator (its answer is made up), then the app's box, launched.
  await addWindow('Phone');
  const phone = page.getByTestId('phone-view');
  await phone.getByTestId('avd-cw-e2e').getByRole('button', { name: 'Start' }).click();
  await expect(phone.getByTestId('phone-kind')).toContainText(`${EMU.serial} · Emulator`, { timeout: 30_000 });
  await phone.getByRole('combobox', { name: 'App' }).click();
  await page.getByRole('option', { name: new RegExp(`^${PKG.replace(/\./g, '\\.')}`) }).click();
  const appBox = phone.getByTestId('app-section');
  await expect(appBox.getByTestId('app-info')).toContainText('1.0.4');
  await appBox.getByTestId('app-launch').click();
  await expect(appBox.getByTestId('app-running')).toContainText(/yes|running/i, { timeout: 30_000 });
  await phone.screenshot({ path: shot('v2-phone-emulator-app.png') });

  // Logcat with the app's lines, then a crash; the three floating windows, cut to the worksheet.
  await addWindow('Logcat');
  const log = page.getByTestId('logcat-view');
  await expect(log.getByTestId('logcat-count')).toContainText(/shown/, { timeout: 20_000 });
  await expect.poll(() => !!fake.log).toBe(true);
  fake.log!.send(JSON.stringify({ t: 'lines', lines: CRASH_LINES }));
  fake.log!.send(JSON.stringify({ t: 'crash', crash: CRASH }));
  await expect(log.getByTestId('logcat-crash').first()).toContainText(PKG, { timeout: 15_000 });
  const g = (await page.getByTestId('sheet-grid').boundingBox())!;
  const three = page.getByTestId('float-window').filter({ has: page.getByTestId('android-builds').or(page.getByTestId('phone-view')).or(page.getByTestId('logcat-view')) });
  await expect(three).toHaveCount(3);
  const fl = (await Promise.all((await three.all()).map((f) => f.boundingBox()))).filter((b) => !!b);
  const x = Math.max(g.x, Math.min(...fl.map((b) => b.x))), y = Math.max(g.y, Math.min(...fl.map((b) => b.y)));
  const right = Math.min(g.x + g.width, Math.max(...fl.map((b) => b.x + b.width))), btm = Math.min(g.y + g.height, Math.max(...fl.map((b) => b.y + b.height)));
  await page.screenshot({ path: shot('v2-android-emulator.png'), clip: { x, y, width: right - x, height: btm - y } });

  // Live: the emulator's screen in the Phone window (the drawn example), with Back, Home and Recent apps.
  await page.locator('[data-testid="float-window"]', { has: page.getByTestId('logcat-view') }).getByRole('button', { name: 'Close this window (the session keeps running)' }).click();
  await appBox.getByTestId('app-stop').dispatchEvent('click');
  await expect(appBox.getByTestId('app-running')).toContainText(/no|not running/i, { timeout: 30_000 });
  await phone.getByTestId('phone-live').dispatchEvent('click');
  const mirror = phone.getByTestId('mirror');
  await expect(mirror.getByTestId('mirror-size')).toContainText('576 × 1280', { timeout: 20_000 });
  await expect(mirror.getByTestId('mirror-wait')).toHaveCount(0, { timeout: 20_000 });
  await phone.screenshot({ path: shot('v2-phone-live.png') });
  await phone.getByTestId('phone-live').dispatchEvent('click');

  // The emulator marked as the test phone: Uninstall and Clear app data, after Clear app data.
  fake.devices = [{ ...EMU, testPhone: true }]; push();
  await expect(phone.getByTestId('test-phone-chip')).toBeVisible({ timeout: 15_000 });
  await expect(appBox.getByTestId('app-clear')).toBeEnabled({ timeout: 15_000 });
  await appBox.getByTestId('app-clear').dispatchEvent('click');
  await expect(page.getByTestId('clear-confirm')).toContainText(PKG);
  await page.getByTestId('clear-go').click();
  await expect(appBox.getByTestId('app-note')).toContainText(`Cleared the app data of ${PKG}`, { timeout: 15_000 });
  await appBox.getByTestId('app-note').scrollIntoViewIfNeeded();
  await phone.screenshot({ path: shot('v2-testphone-emulator.png') });

  // Nothing connected: the Logcat window says so.
  fake.devices = []; push();
  await addWindow('Logcat');
  const empty = page.getByTestId('logcat-view');
  await expect(empty.getByText('No phone connected. Pair one in the Phone window.')).toBeVisible({ timeout: 15_000 });
  await empty.screenshot({ path: shot('v2-logcat-empty.png') });
  await page.context().close();
});
