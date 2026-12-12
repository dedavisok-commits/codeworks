import { test, expect, type Browser, type Locator, type Page, type Route, type WebSocketRoute } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures for Help's Android tools overview (web/src/help/topics/android.md). Against the live service, in a haiku session of
// its own in the test project, WITHOUT any phone or emulator, the same way as e2e/marks-phone.spec.ts: the page's /ws
// goes through the test, which puts made-up devices in its "android" messages, and every /api/android route is
// answered in the page with test data (the drop folder's two made-up apps of the test project); anything that would
// change a device is refused in the page before it leaves, and no button that would is pressed. The menu-bar pictures
// hide every other part of the bar (its alerts can name sessions) and the worksheet under it. Every other picture is a
// crop of the Phone window; each badge is the number of the walkthrough step it shows ("From a build to a running app").
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `android marks ${RUN}`;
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
    if (p === '/api/android/qr' || p.startsWith('/api/android/qr/')) return r.continue(); // CodeWorks' own pairing code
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


/** Hide everything in the menu bar but `keep` (and what they sit in), and the worksheet under it. */
async function onlyInBar(page: Page, keep: Locator[]) {
  const handles = await Promise.all(keep.map((k) => k.elementHandle()));
  await page.locator('header.cw-titlebar').evaluate((bar, ks) => {
    const keepEls = ks.filter((k) => !!k) as unknown as Element[];
    const prune = (el: Element) => {
      for (const c of Array.from(el.children) as HTMLElement[]) {
        if (keepEls.includes(c)) continue;
        if (keepEls.some((k) => c.contains(k))) prune(c); else c.style.visibility = 'hidden';
      }
    };
    prune(bar);
  }, handles);
  await page.locator('main').evaluate((el) => { (el as HTMLElement).style.visibility = 'hidden'; });
}
const showAll = (page: Page) => page.evaluate(() => {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('header.cw-titlebar *, main'))) if (el.style.visibility === 'hidden') el.style.visibility = '';
});

test('Android tools overview, marked (made-up devices, nothing sent to a device)', async ({ browser }) => {
  const page = await newPage(browser);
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
  const bar = page.locator('header.cw-titlebar');
  const root = bar.locator('xpath=..');

  // How to open it: Add window, and the Phone, Logcat and Android builds windows in its menu.
  const addWindow = page.getByRole('button', { name: /Add window/ });
  await addWindow.click();
  const menu = page.getByRole('menu');
  const item = (n: string) => menu.getByRole('menuitem', { name: n, exact: true });
  await expect(item('Phone')).toBeVisible();
  await onlyInBar(page, [addWindow]);
  await marked(page, root, 'v2-android-open-menu.png', [
    { target: addWindow, shape: 'box' },
    { target: item('Phone'), shape: 'box' },
    { target: item('Logcat'), shape: 'box' },
    { target: item('Android builds'), shape: 'box' },
  ], [addWindow, menu], 3);
  await showAll(page);
  await item('Phone').click();
  const frame = page.locator('[data-win-id][data-view="phone"]');
  const phone = page.getByTestId('phone-view');
  await expect(phone.getByText('Connect a phone', { exact: true })).toBeVisible({ timeout: 15_000 });

  // From a build to a running app, 4: with nothing connected, the Phone window offers the ways to connect.
  await marked(page, frame, 'v2-android-step-connect.png', [
    { target: phone.getByText('Connect a phone', { exact: true }), n: 4, shape: 'box', at: 'top-right' },
    { target: phone.getByTestId('qr-pairing'), label: 'Pair with QR code', shape: 'box', at: 'top-right', inside: true },
    { target: phone.getByTestId('code-pairing'), label: 'Pair with pairing code', shape: 'box', at: 'top-right', inside: true },
  ], [phone.getByTestId('code-pairing')]);

  // What each part does: a (made-up) daily phone connected lights the red Debugging ON badge in the menu bar.
  fake.devices = [WIFI]; push();
  await expect(phone.getByTestId('phone-kind')).toContainText(`${WIFI.serial} · Wi-Fi`, { timeout: 15_000 });
  const badge = page.getByTestId('android-badge');
  await expect(badge).toContainText('Debugging ON');
  await onlyInBar(page, [badge]);
  await marked(page, root, 'v2-android-badge.png', [
    { target: badge, label: 'click it to open the Phone window', shape: 'box', at: 'bottom-left' },
  ], [badge], 4);
  await showAll(page);

  // 5: pick the app, Install latest debug, then Launch (none pressed).
  await phone.getByRole('combobox', { name: 'App' }).click();
  await page.getByRole('listbox').getByRole('option', { name: NOTES, exact: true }).click();
  const appBox = phone.getByTestId('app-section');
  await expect(appBox.getByTestId('app-update')).toContainText('Update available');
  await appBox.scrollIntoViewIfNeeded();
  await marked(page, frame, 'v2-android-step-install.png', [
    { target: phone.getByRole('combobox', { name: 'App' }), n: 5, label: 'the app', shape: 'box', at: 'top-right' },
    { target: appBox.getByTestId('install-debug'), n: 5, shape: 'box', at: 'top-right' },
    { target: appBox.getByTestId('app-launch'), n: 5, shape: 'box', at: 'top-right' },
  ], [appBox]);

  // 7: Turn off debugging & disconnect (never pressed).
  const turnOff = phone.getByTestId('turn-off');
  await turnOff.scrollIntoViewIfNeeded();
  await marked(page, frame, 'v2-android-step-disconnect.png', [
    { target: turnOff, n: 7, shape: 'box', at: 'top-right' },
  ], [phone.getByTestId('phone-name'), phone.getByTestId('debugging-on')]);

  // What each part does: the test phone (a made-up one, marked): the blue chip, and Uninstall and Clear app data.
  fake.devices = [{ ...USB, testPhone: true }]; push();
  await expect(phone.getByTestId('test-phone-chip')).toBeVisible({ timeout: 15_000 });
  await phone.getByRole('combobox', { name: 'App' }).click();
  await page.getByRole('listbox').getByRole('option', { name: NOTES, exact: true }).click();
  await expect(appBox.getByTestId('app-uninstall')).toBeVisible();
  await phone.getByTestId('phone-name').scrollIntoViewIfNeeded();
  await marked(page, frame, 'v2-android-testphone.png', [
    { target: phone.getByTestId('test-phone-chip'), shape: 'box' },
    { target: phone.getByTestId('test-phone-switch'), shape: 'box' },
  ], [phone.getByTestId('phone-name')]);
  await appBox.getByTestId('app-uninstall').scrollIntoViewIfNeeded();
  await marked(page, frame, 'v2-android-testphone-app.png', [
    { target: appBox.getByTestId('app-uninstall'), shape: 'box' },
    { target: appBox.getByTestId('app-clear'), shape: 'box' },
  ], [appBox.getByTestId('app-launch')]);
  fake.devices = []; push();
  await page.context().close();
});
