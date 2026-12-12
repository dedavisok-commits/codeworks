import { test, expect, type Browser, type Locator, type Page, type Route, type WebSocketRoute } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures of the Phone window for its Help walkthrough (web/src/help/topics/phone.md). Against the live service, in a haiku
// session of its own in the test project, WITHOUT any phone or emulator: the window is shown made-up devices. The page's
// /ws goes through the test (page.routeWebSocket), which puts a made-up device list in its "android" messages, and every
// /api/android route is answered in the page with test data (the device's details, its apps, the drop folder's two
// made-up apps of the test project); anything that would change a device is refused in the page before it leaves.
// The QR code is a made-up one too (its route is answered in the page: no real pairing code is made, so none ends up in
// a committed picture), and so is the screenshot Screenshot takes (a drawn example screen). No
// button that installs, marks, disconnects or starts anything is pressed except where its answer is test data, and each
// confirm box is closed with Cancel. Every picture is a crop of the Phone window (or its dialog); each badge is the
// number of the walkthrough step it shows, in the part of the walkthrough the caption names.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `phone marks ${RUN}`;
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

/* ---------- test data ---------- */
interface Dev { serial: string; state: string; model?: string; wireless: boolean; testPhone?: boolean; phoneId?: string }
const WIFI: Dev = { serial: '192.0.2.57:37011', state: 'device', model: 'Example_Phone', wireless: true, phoneId: 'EXAMPLE0001' };
const USB: Dev = { serial: 'EXAMPLE0002', state: 'device', model: 'Example_Spare', wireless: false, phoneId: 'EXAMPLE0002' };
const NOTES = 'com.example.notes';
const TIMER = 'com.example.timer';
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const build = (pkg: string, code: number, name: string, min: number, ok: boolean) => ({
  build: `${code}-test`, package: pkg, versionCode: code, versionName: name, project: `${TEST_PROJECT}/${pkg.split('.').pop()}`, builtAt: ago(min), ok,
  tasks: ['assembleDebug'], artifacts: ok ? [{ file: `app-debug-${name}.apk`, kind: 'apk', variant: 'debug', bytes: 6_400_000 }] : [], warningCount: 0, errorCount: ok ? 0 : 1, hasLog: true,
});
const NOTES_BUILDS = [build(NOTES, 4, '1.0.4', 12, true), build(NOTES, 3, '1.0.3', 190, true)];
const TIMER_BUILDS = [build(TIMER, 6, '0.6.0', 300, true)];
const APPS = { apps: [
  { package: NOTES, latest: NOTES_BUILDS[0], play: null, builds: 2 },
  { package: TIMER, latest: TIMER_BUILDS[0], play: null, builds: 1 },
] };
const DETAIL: Record<string, unknown> = {
  [NOTES]: { package: NOTES, builds: NOTES_BUILDS, latest: { ...NOTES_BUILDS[0], warnings: [], errors: [], badging: [] }, play: null },
  [TIMER]: { package: TIMER, builds: TIMER_BUILDS, latest: { ...TIMER_BUILDS[0], warnings: [], errors: [], badging: [] }, play: null },
};
const ON_PHONE = {
  package: NOTES, installed: true, versionName: '1.0.3', versionCode: 3, lastUpdateTime: '2026-10-15 18:30:12', installer: 'adb', fromPlay: false,
  debuggable: true, running: true, battery: 'optimized', roles: [], permissions: [{ name: 'android.permission.POST_NOTIFICATIONS', granted: true }],
};

/** The QR code's text: plainly an example, never a pairing code (CodeWorks' own route is never asked for one). */
const QR_ID = 'example-qr';
const QR_TEXT = 'EXAMPLE ONLY - not a pairing code (CodeWorks Help picture)';
/** The made-up phone screen Screenshot "takes" (drawn in the page once, see examplePng). */
const SHOT: { name: string; png: Buffer } = { name: 'phone-example.png', png: Buffer.alloc(0) };
async function examplePng(page: Page): Promise<Buffer> {
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 270; c.height = 560;
    const g = c.getContext('2d')!;
    g.fillStyle = '#101418'; g.fillRect(0, 0, 270, 560);
    g.fillStyle = '#2d6cdf'; g.fillRect(0, 0, 270, 64);
    g.fillStyle = '#fff'; g.font = 'bold 20px sans-serif'; g.fillText('Example Notes', 16, 40);
    g.font = '16px sans-serif';
    ['Shopping list', 'Ideas for the weekend', 'Call back about the order', 'Example note 4'].forEach((t, i) => {
      g.fillStyle = '#1e252c'; g.fillRect(12, 84 + i * 70, 246, 58);
      g.fillStyle = '#dde3ea'; g.fillText(t, 26, 119 + i * 70);
    });
    g.fillStyle = '#2d6cdf'; g.beginPath(); g.arc(222, 500, 28, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff'; g.font = 'bold 30px sans-serif'; g.fillText('+', 213, 511);
    return c.toDataURL('image/png');
  });
  return Buffer.from(url.split(',')[1], 'base64');
}

/** The made-up devices the page is shown, and a way to tell the open page about a change. */
const fake = { devices: [] as Dev[], ws: null as WebSocketRoute | null };
const snapshot = () => ({ devices: fake.devices, at: Date.now() });
const push = () => fake.ws?.send(JSON.stringify({ t: 'android', android: snapshot() }));

async function useFakeAndroid(page: Page) {
  // The page's /ws: everything as CodeWorks sends it, except the device list, which is the made-up one.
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
  // The live screen is never started; if it were, it would get nothing.
  await page.routeWebSocket((u) => u.pathname === '/ws/mirror' || u.pathname === '/ws/logcat', (route) => { void route.close(); });
  await page.route('**/api/android**', (r: Route) => {
    const req = r.request();
    const p = new URL(req.url()).pathname;
    const get = req.method() === 'GET';
    // The QR code: a made-up one, waiting to be scanned (CodeWorks' own route would make a real pairing code).
    if (p === '/api/android/qr') return r.fulfill({ json: { id: QR_ID, qr: QR_TEXT, name: 'example', expiresAt: Date.now() + 120_000 } });
    if (p === `/api/android/qr/${QR_ID}`) return r.fulfill({ json: { state: 'waiting' } });
    // Screenshot: the made-up screen, "saved" nowhere (nothing reaches a device or the project's uploads).
    if (/^\/api\/android\/devices\/[^/]+\/screenshot$/.test(p)) return r.fulfill({ json: { path: `${TEST_PROJECT}/.codeworks/uploads/${SHOT.name}`, name: SHOT.name, bytes: SHOT.png.length } });
    if (p === '/api/android/media') return r.fulfill({ status: 200, contentType: 'image/png', body: SHOT.png });
    if (!get) return r.abort(); // nothing that would change a device leaves the page
    if (p === '/api/android') return r.fulfill({ json: { devices: fake.devices, adb: { path: 'adb', ok: true, version: 'test' }, mdns: true } });
    if (p === '/api/android/emulators') return r.fulfill({ json: [{ name: 'cw-e2e', target: 'android-36', running: null }, { name: 'cw-test', target: 'android-36', running: null }] });
    if (p === '/api/android/apps') return r.fulfill({ json: APPS });
    const app = /^\/api\/android\/apps\/([^/]+)$/.exec(p);
    if (app) return DETAIL[decodeURIComponent(app[1])] ? r.fulfill({ json: DETAIL[decodeURIComponent(app[1])] }) : r.fulfill({ status: 404, json: { error: 'no such app' } });
    const dev = /^\/api\/android\/devices\/([^/]+)(\/.*)?$/.exec(p);
    if (dev) {
      const rest = dev[2] ?? '';
      if (!rest) return r.fulfill({ json: { model: fake.devices.find((d) => d.serial === decodeURIComponent(dev[1]))?.model ?? 'Example', manufacturer: 'Example', release: '16', sdk: '36', battery: { level: 82, charging: false }, ssid: 'ExampleWiFi' } });
      if (rest === '/packages') return r.fulfill({ json: { packages: [NOTES] } });
      if (rest === `/apps/${encodeURIComponent(NOTES)}` || rest === `/apps/${NOTES}`) return r.fulfill({ json: ON_PHONE });
      if (rest.startsWith('/apps/')) return r.fulfill({ json: { package: rest.slice(6), installed: false } });
      if (rest === '/record') return r.fulfill({ json: { recording: false } });
    }
    return r.fulfill({ status: 404, json: { error: 'test data only' } });
  });
}

/* ---------- the page ---------- */
let tmuxName = '';
async function newPage(browser: Browser, withFakes = true): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  if (withFakes) await useFakeAndroid(page);
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  // Dialogs fade and grow in: wait for every finite animation, or the marks land where the parts were a moment before.
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser, false);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('Phone window, marked for its walkthrough (made-up devices, nothing sent to a device)', async ({ browser }) => {
  const page = await newPage(browser);
  SHOT.png = await examplePng(page);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux;
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Phone', exact: true }).click();
  const frame = page.locator('[data-win-id][data-view="phone"]');
  const phone = page.getByTestId('phone-view');
  await expect(phone.getByText('Connect a phone', { exact: true })).toBeVisible({ timeout: 15_000 });

  // Connect over Wi-Fi, 3: Show QR code, the code and its status line (a made-up code, see QR_TEXT).
  await phone.getByRole('button', { name: 'Show QR code' }).click();
  await expect(phone.getByTestId('pair-qr')).toBeVisible({ timeout: 15_000 });
  await expect(phone.getByTestId('qr-state')).toContainText('Waiting for the phone to scan it');
  await marked(page, frame, 'v2-phone-step-qr.png', [
    { target: phone.getByTestId('pair-qr'), n: 3, shape: 'box', at: 'bottom-right', inside: true },
    { target: phone.getByTestId('qr-state'), n: 3, label: 'how it is going', shape: 'box', at: 'bottom-right' },
  ], [phone.getByTestId('qr-pairing')]);

  // Connect over Wi-Fi, 4: the pairing-code form, filled in (Pair is never pressed).
  const code = phone.getByTestId('code-pairing');
  await code.getByLabel('IP address').fill('192.168.201.100');
  await code.getByLabel('Port', { exact: true }).fill('37000');
  await code.getByLabel('Pairing code').fill('123456');
  const pair = code.getByRole('button', { name: 'Pair' });
  await expect(pair).toBeEnabled();
  await code.scrollIntoViewIfNeeded();
  await marked(page, frame, 'v2-phone-step-code.png', [
    { target: code.getByLabel('IP address'), n: 4, shape: 'box', at: 'top-right', inside: true },
    { target: code.getByLabel('Port', { exact: true }), n: 4, shape: 'box', at: 'top-right', inside: true },
    { target: code.getByLabel('Pairing code'), n: 4, shape: 'box', at: 'top-right', inside: true },
    { target: pair, n: 4, shape: 'box', at: 'top-right' },
  ], [code]);

  // Start an emulator, 1 and 2: the emulator box and Start (never pressed).
  const emus = phone.getByTestId('emulators');
  await emus.scrollIntoViewIfNeeded();
  const start = emus.getByTestId('avd-cw-test').getByRole('button', { name: 'Start' });
  await expect(start).toBeVisible();
  await marked(page, frame, 'v2-phone-step-emulator.png', [
    { target: emus, n: 1, label: 'Or use an emulator', shape: 'box', at: 'top-right', inside: true },
    { target: start, n: 2, shape: 'box', at: 'bottom-right' }, // no label: at the window's bottom it would cover Start
  ], [emus]);

  // Connect over Wi-Fi, 5: a (made-up) phone connected over Wi-Fi: its name, Wi-Fi, Android, battery, Debugging is ON.
  fake.devices = [WIFI]; push();
  await expect(phone.getByTestId('phone-kind')).toContainText(`${WIFI.serial} · Wi-Fi`, { timeout: 15_000 });
  const details = phone.getByTestId('phone-details');
  await expect(details).toContainText('16 (SDK 36)');
  await marked(page, frame, 'v2-phone-step-connected.png', [
    { target: phone.getByTestId('phone-name'), n: 5, label: 'the phone', shape: 'box', at: 'top-right' },
    { target: phone.getByTestId('phone-kind'), label: 'how it is connected', shape: 'box', at: 'bottom-right' },
    { target: details, n: 5, label: 'Android version, battery', shape: 'box', at: 'top-right', inside: true },
    { target: phone.getByTestId('debugging-on'), n: 5, label: 'Debugging is ON', shape: 'box', at: 'top-right' },
  ], [phone.getByTestId('turn-off')]);

  // Install and run, 1: the App list (it lists the phone's apps, and the drop folder's apps not on the phone yet).
  const appList = phone.getByRole('combobox', { name: 'App' });
  await appList.scrollIntoViewIfNeeded();
  await marked(page, frame, 'v2-phone-step-pick-app.png', [
    { target: appList, n: 1, label: 'pick the app', shape: 'box', at: 'top-right' },
  ], [appList.locator('xpath=ancestor::*[2]')]);
  await appList.click();
  const listbox = page.getByRole('listbox');
  await expect(listbox.getByRole('option')).toHaveCount(3);
  await listbox.getByRole('option', { name: NOTES, exact: true }).click();

  // Install and run, 2 to 5: the App box (On the phone, Latest build, Update available), Install, Launch, Stop.
  const appBox = phone.getByTestId('app-section');
  await expect(appBox.getByTestId('app-update')).toContainText('Update available');
  await appBox.scrollIntoViewIfNeeded();
  await marked(page, frame, 'v2-phone-step-app.png', [
    { target: appBox.getByTestId('app-update'), n: 2, shape: 'box', at: 'top-right' },
    { target: appBox.getByTestId('app-info').locator('span').nth(1), shape: 'box' },
    { target: appBox.getByTestId('app-info').locator('span').nth(3), n: 2, shape: 'box', at: 'bottom-right' },
    { target: appBox.getByTestId('install-debug'), n: 3, shape: 'box', at: 'top-right' },
    { target: appBox.getByTestId('app-launch'), n: 4, shape: 'box', at: 'top-right' },
    { target: appBox.getByTestId('app-stop'), n: 5, shape: 'box', at: 'top-right' },
  ], [appBox]);

  // Install and run, 3: the box before an install (closed with Cancel; nothing is installed).
  await appBox.getByTestId('install-debug').click();
  const confirm = page.getByTestId('install-confirm');
  await expect(confirm).toBeVisible();
  const dialog = page.getByRole('dialog').filter({ has: confirm });
  await marked(page, dialog, 'v2-phone-step-install.png', [
    { target: confirm, n: 3, shape: 'box', at: 'top-right' },
    { target: page.getByTestId('install-go'), n: 3, shape: 'box', at: 'bottom-left' },
  ], [dialog]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toBeHidden();

  // See the screen and hand it to Claude, 1 to 5: Screenshot, Record, Mark up, Send to Claude, Live. Screenshot is
  // pressed (its answer is the made-up screen), so Mark up and Send to Claude are ready, as after a real one; Live stays
  // off, and nothing else is pressed.
  const shotBtn = phone.getByTestId('phone-shot');
  await shotBtn.scrollIntoViewIfNeeded();
  await shotBtn.click();
  const media = phone.getByTestId('phone-media');
  await expect(media).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => media.evaluate((i) => (i as HTMLImageElement).naturalWidth), { timeout: 10_000 }).toBeGreaterThan(0);
  await expect(phone.getByTestId('phone-markup')).toBeEnabled();
  await expect(phone.getByTestId('phone-send')).toBeEnabled();
  await marked(page, frame, 'v2-phone-step-screen.png', [
    { target: shotBtn, n: 1, shape: 'box', at: 'bottom-left' },
    { target: phone.getByTestId('phone-record'), n: 2, shape: 'box', at: 'bottom-left' },
    { target: phone.getByTestId('phone-markup'), n: 3, shape: 'box', at: 'bottom-left' },
    { target: phone.getByTestId('phone-send'), n: 4, shape: 'box', at: 'bottom-left' },
    { target: phone.getByTestId('phone-live'), n: 5, shape: 'box', at: 'bottom-left' },
  ], [shotBtn, media]);

  // Disconnect your daily phone, 1: Turn off debugging & disconnect (never pressed), and Disconnect only.
  const turnOff = phone.getByTestId('turn-off');
  await turnOff.scrollIntoViewIfNeeded();
  // The App list under Disconnect only is another step's part: hidden for this picture (layout kept), so the label
  // under Disconnect only covers nothing.
  // A handle, not a locator: once hidden, the list's role no longer finds it.
  const appField = await appList.locator('xpath=ancestor::div[label][1]').elementHandle(); // the Field: its label and the list
  if (!appField) throw new Error('the App list is not on screen');
  await appField.evaluate((e) => { (e as HTMLElement).style.visibility = 'hidden'; });
  try {
    await marked(page, frame, 'v2-phone-step-disconnect.png', [
      { target: turnOff, n: 1, shape: 'box', at: 'top-right' },
      { target: phone.getByTestId('disconnect-only'), label: 'leaves Wireless debugging on', shape: 'box', at: 'bottom-left' },
    ], [phone.getByTestId('debugging-on')]);
  } finally { await appField.evaluate((e) => { (e as HTMLElement).style.visibility = ''; }); }

  // Use the test phone, 2: a (made-up) phone plugged in by USB, its Test phone switch, and the box that asks first.
  fake.devices = [USB]; push();
  await expect(phone.getByTestId('phone-kind')).toContainText(`${USB.serial} · USB`, { timeout: 15_000 });
  const sw = phone.getByTestId('test-phone-switch');
  await expect(sw).toBeEnabled();
  await marked(page, frame, 'v2-phone-step-testphone.png', [
    { target: sw, n: 2, shape: 'box', at: 'top-right' },
  ], [phone.getByTestId('phone-name'), phone.getByTestId('test-phone-row')], 4);
  await sw.click();
  const ask = page.getByTestId('test-phone-confirm');
  await expect(ask).toBeVisible();
  const askDialog = page.getByRole('dialog').filter({ has: ask });
  await marked(page, askDialog, 'v2-phone-step-testphone-confirm.png', [
    { target: ask.locator('div').last(), n: 2, shape: 'box', at: 'bottom-left' }, // below the table, clear of the text
    { target: page.getByTestId('test-phone-go'), n: 2, shape: 'box', at: 'bottom-left' },
  ], [askDialog]);
  await askDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toBeHidden();
  fake.devices = []; push();
  await page.context().close();
});
