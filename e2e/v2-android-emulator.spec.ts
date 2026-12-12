import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { login, shot, apiPost } from './helpers';

// The Android tools end to end on a real (emulated) device, with no phone needed: CodeWorks starts the cw-e2e
// emulator from the Phone window, the CW Hello test app's build (published to the drop folder by
// ~/android/bin/cw-android-build) shows in the Android builds window, installs from the Phone window, launches,
// shows in app info, a screenshot goes to the message box, a crash shows in Logcat and the Error inbox, the app
// stops, and the emulator stops. The emulator never lights the Debugging ON badge.
const VP = { width: 5120, height: 1440 };
const NAME = `emulator check ${Date.now().toString(36)}`;
const PKG = 'net.serverhost.cwhello';
const ADB = '/srv/android/sdk/platform-tools/adb';
test.setTimeout(600_000);
let tmuxName = '';
let serial = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const devices = (page: Page) => page.evaluate(async () => ((await (await fetch('/api/android')).json()) as { devices: Array<{ serial: string; state: string }> }).devices);

test('emulator: builds, install, launch, app info, screenshot, crash to Logcat and the inbox, stop', async ({ browser }) => {
  const page = await newPage(browser);
  // Start from the default worksheet: a window an earlier run left in this folder's layout (a Browser window lists
  // every site on the box) must not end up in the picture below.
  await apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT');
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  tmuxName = r.json.tmux;
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME });
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click(); // a default template too
  await expect(page.locator('[data-dock-id]')).toHaveCount(8);
  await expect(page.getByTestId('float-window')).toHaveCount(0);
  const addWindow = async (label: string) => { await page.getByRole('button', { name: /Add window/ }).click(); await page.getByRole('menuitem', { name: label, exact: true }).click(); };

  // The drop folder: CW Hello's build.
  await addWindow('Android builds');
  const builds = page.getByTestId('android-builds');
  // Other apps' builds are in the drop folder too (it opens on the newest): pick CW Hello.
  await builds.getByRole('combobox', { name: 'App' }).click();
  await page.getByRole('option', { name: new RegExp(`^${PKG.replace(/\./g, '\\.')}`) }).click();
  await expect(builds.getByTestId('latest-build')).toContainText('1.0.4', { timeout: 20_000 });
  await expect(builds.getByTestId('build-state')).toContainText(/built|✓/i);
  await expect(builds.getByTestId('latest-build')).toContainText('36 (Android 16)'); // Google Play's minimum target
  await expect(builds.getByTestId('play-target')).toHaveCount(0);

  // Start the emulator from the Phone window (with a phone already shown, e.g. the test phone that stays plugged in,
  // through "Add a phone or emulator"). The window loads on demand: wait until it shows the one or the other.
  await addWindow('Phone');
  const phone = page.getByTestId('phone-view');
  await expect(phone.getByTestId('phone-add').or(phone.getByTestId('emulators'))).toBeVisible({ timeout: 15_000 });
  const add = phone.getByTestId('phone-add');
  if (await add.count()) await add.click();
  // Its serial is the one CodeWorks' Start answers with: never just a new emulator in the list (an app session may
  // start cw-test meanwhile).
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/android/emulators/cw-e2e/start') && r.request().method() === 'POST', { timeout: 60_000 }),
    phone.getByTestId('avd-cw-e2e').getByRole('button', { name: 'Start' }).click(),
  ]);
  const body = (await res.json().catch(() => null)) as { serial?: string; error?: string } | null;
  expect(res.ok(), `Start cw-e2e: ${body?.error ?? res.status()}`).toBe(true);
  serial = body?.serial ?? '';
  expect(serial).toMatch(/^emulator-\d+$/);
  await expect.poll(async () => (await devices(page)).some((d) => d.serial === serial), { timeout: 120_000 }).toBe(true);
  await expect.poll(() => { try { return execFileSync(ADB, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], { encoding: 'utf8' }).trim(); } catch { return ''; } }, { timeout: 240_000, intervals: [3000] }).toBe('1');
  // Every emulator here reports the same ro.serialno; its AVD name tells them apart (checked before anything is done).
  expect(execFileSync(ADB, ['-s', serial, 'emu', 'avd', 'name'], { encoding: 'utf8', timeout: 10_000 }).split('\n')[0].trim(), `${serial} isn't cw-e2e`).toBe('cw-e2e');
  // The window switched to the emulator when it connected; pick it if another phone is shown.
  const back = phone.getByTestId('phone-back');
  if (await back.count()) await back.click();
  const phonePick = phone.getByRole('combobox', { name: 'Phone' });
  if (await phonePick.count() && !(await phone.getByTestId('phone-kind').textContent())?.includes(serial)) {
    await phonePick.click();
    await page.getByRole('option', { name: new RegExp(serial) }).click();
  }
  await expect(phone.getByTestId('phone-kind')).toContainText(`${serial} · Emulator`, { timeout: 60_000 });
  expect(execFileSync(ADB, ['-s', serial, 'shell', 'getprop', 'ro.build.version.release'], { encoding: 'utf8' }).trim()).toBe('16');
  // The emulator never lights the red badge (a daily phone connected at the same time would, naming that phone).
  const badge = page.getByTestId('android-badge');
  if (await badge.count()) await expect(badge).not.toContainText(/sdk|emulator/i);
  await expect(phone.getByTestId('debugging-on')).toHaveCount(0);

  // The app from the drop folder: install the latest debug build, launch it, read its info.
  await phone.getByRole('combobox', { name: 'App' }).click();
  await page.getByRole('option', { name: new RegExp(`^${PKG.replace(/\./g, '\\.')}`) }).click();
  const app = phone.getByTestId('app-section');
  await app.getByTestId('install-debug').click();
  await page.getByTestId('install-go').click();
  await expect(app.getByTestId('app-info')).toContainText('1.0.4', { timeout: 120_000 });
  await app.getByTestId('app-launch').click();
  await expect(app.getByTestId('app-running')).toContainText(/yes|running/i, { timeout: 30_000 });
  await phone.screenshot({ path: shot('v2-phone-emulator-app.png') });

  // A screenshot of the emulator into the message box.
  await phone.getByTestId('phone-shot').click();
  await expect(phone.getByTestId('phone-media')).toBeVisible({ timeout: 30_000 });
  await phone.getByTestId('phone-send').click();
  await expect(page.locator('[data-view="conversation"]').first().getByRole('textbox')).toHaveValue(/android-[\w-]+\.png/, { timeout: 15_000 });

  // A crash: Logcat shows it as a red block, and the Error inbox gets it under the app's name.
  await addWindow('Logcat');
  const log = page.getByTestId('logcat-view');
  // The log is flowing (the app filter hides the system's lines: CW Hello only logs when tapped).
  await expect(log.getByTestId('logcat-count')).toContainText(/\b[1-9][\d,]* shown|of [1-9]/, { timeout: 60_000 });
  execFileSync(ADB, ['-s', serial, 'shell', 'am', 'crash', PKG]);
  await expect(log.getByTestId('logcat-crash').first()).toBeVisible({ timeout: 60_000 });
  await expect(log.getByTestId('logcat-crash').first()).toContainText(PKG);
  await expect.poll(async () => page.evaluate(async (pkg) => ((await (await fetch('/api/errors?status=all')).json()).items as Array<{ project: string; source: string }>).some((i) => i.source === 'android' && i.project === pkg), PKG), { timeout: 30_000 }).toBe(true);
  // The picture (Help's Android, Android builds and Logcat topics): the three floating windows, Phone, Logcat with the
  // crash and Android builds, clipped to the test session's worksheet, never the top bar or the tab bar.
  const g = (await page.getByTestId('sheet-grid').boundingBox())!;
  const three = page.getByTestId('float-window').filter({ has: page.getByTestId('android-builds').or(page.getByTestId('phone-view')).or(page.getByTestId('logcat-view')) });
  await expect(three).toHaveCount(3);
  const fl = (await Promise.all((await three.all()).map((f) => f.boundingBox()))).filter((b) => !!b);
  const x = Math.max(g.x, Math.min(...fl.map((b) => b.x))), y = Math.max(g.y, Math.min(...fl.map((b) => b.y)));
  const right = Math.min(g.x + g.width, Math.max(...fl.map((b) => b.x + b.width))), btm = Math.min(g.y + g.height, Math.max(...fl.map((b) => b.y + b.height)));
  await page.screenshot({ path: shot('v2-android-emulator.png'), clip: { x, y, width: right - x, height: btm - y } });

  // Live screen: the emulator's screen streams into the Phone window; Back pressed there reaches the device.
  // (Close the floating Logcat window first, so the screenshot shows the live screen.)
  await page.locator('[data-testid="float-window"]', { has: page.getByTestId('logcat-view') }).getByRole('button', { name: 'Close this window (the session keeps running)' }).click();
  await phone.getByTestId('phone-live').dispatchEvent('click');
  const mirror = phone.getByTestId('mirror');
  await expect(mirror.getByTestId('mirror-size')).toContainText(/\d+ × \d+/, { timeout: 60_000 });
  await expect.poll(() => mirror.getByTestId('mirror-canvas').evaluate((c: HTMLCanvasElement) => {
    const g = c.getContext('2d'); if (!g || !c.width) return 0;
    const d = g.getImageData(0, 0, c.width, c.height).data; let lit = 0;
    for (let i = 0; i < d.length; i += 4 * 97) if (d[i] + d[i + 1] + d[i + 2] > 60) lit++;
    return lit;
  }), { timeout: 30_000 }).toBeGreaterThan(50); // a real picture, not an empty canvas
  await phone.screenshot({ path: shot('v2-phone-live.png') });
  const top = () => execFileSync(ADB, ['-s', serial, 'shell', 'dumpsys', 'activity', 'activities'], { encoding: 'utf8' }).match(/mResumedActivity[^\n]*|topResumedActivity[^\n]*/)?.[0] ?? '';
  await app.getByTestId('app-launch').dispatchEvent('click');
  await expect.poll(top, { timeout: 30_000 }).toContain(PKG);
  await mirror.getByTestId('mirror-back').dispatchEvent('click');
  await expect.poll(top, { timeout: 15_000 }).not.toContain(PKG);
  await phone.getByTestId('phone-live').dispatchEvent('click');

  // Stop the app, then the emulator.
  await app.getByTestId('app-launch').dispatchEvent('click'); // the Logcat window floats over the Phone window
  await expect(app.getByTestId('app-running')).toContainText(/yes|running/i, { timeout: 30_000 });
  await expect(app.getByTestId('app-stop')).toBeEnabled({ timeout: 30_000 }); // not while Launch is still running
  await app.getByTestId('app-stop').dispatchEvent('click');
  await expect(app.getByTestId('app-running')).toContainText(/no|not running/i, { timeout: 30_000 });
  await phone.getByTestId('stop-emulator').dispatchEvent('click');
  await expect.poll(async () => (await devices(page)).some((d) => d.serial === serial), { timeout: 60_000 }).toBe(false);
  serial = '';
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  // Stopped by name, and only when this run started it: CodeWorks looks up cw-e2e's own serial, so no other emulator is
  // ever stopped.
  if (serial) await apiPost(page, '/api/android/emulators/cw-e2e/stop', {}).catch(() => undefined);
  // The test crash entries go out of the owner's open inbox.
  const items = await page.evaluate(async (pkg) => ((await (await fetch('/api/errors?status=all')).json()).items as Array<{ id: number; project: string; source: string }>).filter((i) => i.project === pkg).map((i) => i.id), PKG);
  for (const id of items) await apiPost(page, `/api/errors/${id}/status`, { status: 'ignored' }).catch(() => undefined);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT').catch(() => undefined);
  await page.context().close();
});
