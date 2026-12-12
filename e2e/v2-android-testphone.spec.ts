import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { login, shot, apiPost } from './helpers';

// The test phone end to end on real adb: marking a device as the test phone in the
// Phone window, Uninstall and Clear app data on it only, and ~/android/test-phones.json for app sessions.
// - The real spare phone, only when CW_TEST_PHONE names its serial number (ro.serialno, e.g. R5GL350BWTM; never picked
//   from `adb devices`) and only once the owner has marked it in the Phone window: the e2e never marks or unmarks a real
//   phone. Found by that serial number, over USB if it is plugged in, else over Wi-Fi; test-phones.json lists it with
//   that adb serial, which says it is that phone; CW Hello installed, its data cleared (a file it saved is gone, the
//   app stays), uninstalled. Nothing else on the phone is touched, and it stays marked.
// - The cw-e2e emulator (the serial CodeWorks' Start answers with, checked by its AVD name before anything changes on
//   it): refused while unmarked, marked by its AVD name (never listed in test-phones.json), the same steps, unmarked at
//   the end. The real phones' marks are the same afterwards.
// Every change the Phone window sends goes to the device under test only (the guard in exercise).
const VP = { width: 5120, height: 1440 };
const NAME = `test phone check ${Date.now().toString(36)}`;
const PKG = 'net.serverhost.cwhello';
const ADB = '/srv/android/sdk/platform-tools/adb';
const FILE = '/srv/android/test-phones.json';
const REFUSED = 'Uninstall and Clear app data only work on the phone marked as the test phone';
const NOT_MARKED = "CW_TEST_PHONE names a phone that isn't marked as the test phone. the owner marks it in the Phone window; the e2e never does.";
/** The spare phone's serial number (ro.serialno), not how adb reaches it. */
const SPARE = process.env.CW_TEST_PHONE ?? '';
test.setTimeout(900_000);
let tmuxName = '';
/** The emulator this run started (CodeWorks' answer to Start), until the test stops it. */
let emuSerial = '';
/** The real phones marked as the test phone when the emulator test began (null: it didn't get that far). */
let marksBefore: string[] | null = null;

interface Dev { serial: string; state: string; wireless: boolean; testPhone?: boolean; phoneId?: string }
/** How the Phone window says a device is connected. */
type How = 'USB' | 'Wi-Fi' | 'Emulator';

async function newPage(browser: Browser): Promise<Page> {
  // No service worker: page.route (the guard in exercise) doesn't see the requests a service worker handles.
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const devices = (page: Page) => page.evaluate(async () => ((await (await fetch('/api/android')).json()) as { devices: Dev[] }).devices);
/** adb on that one device, its words back (a failing command's output too). */
const adb = (serial: string, ...args: string[]): string => {
  try { return execFileSync(ADB, ['-s', serial, ...args], { encoding: 'utf8', timeout: 60_000 }); }
  catch (e) { const x = e as { stdout?: string; stderr?: string }; return `${x.stdout ?? ''}${x.stderr ?? ''}`; }
};
const installed = (serial: string) => adb(serial, 'shell', 'pm', 'list', 'packages', PKG).split('\n').some((l) => l.trim() === `package:${PKG}`);
const testPhonesFile = (): { phones: Array<{ serialno: string; adbSerial: string | null }> } | null => {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; }
};
/** The real phones marked as the test phone, as test-phones.json lists them (reading the device list updates it). */
const realMarks = async (page: Page) => { await devices(page); return (testPhonesFile()?.phones ?? []).map((p) => p.serialno).sort(); };
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The adb serial a /api/android/devices/<serial>/... request is for. */
const deviceOf = (url: string) => { try { return decodeURIComponent(new URL(url).pathname.split('/')[4] ?? ''); } catch { return ''; } };

/**
 * The spare as CodeWorks lists it, found by who it is (its serial number), not by how adb reaches it: over USB when it
 * is plugged in, else over Wi-Fi. Waits up to 15 s for it to be flagged as the marked test phone and listed with that
 * adb serial in test-phones.json (a phone that just connected is asked who it is first).
 */
async function findSpare(page: Page) {
  const until = Date.now() + 15_000;
  for (;;) {
    const on = (await devices(page)).filter((d) => d.state === 'device' && d.phoneId === SPARE);
    const spare = on.find((d) => !d.wireless) ?? on[0];
    const entry = testPhonesFile()?.phones.find((p) => p.serialno === SPARE);
    if ((spare?.testPhone && entry?.adbSerial === spare.serial) || Date.now() > until) return { spare, entry };
    await page.waitForTimeout(1000);
  }
}

/** A session in ~/projects/test with its worksheet open and a Phone window in it. */
async function phoneWindow(page: Page): Promise<Locator> {
  if (!tmuxName) {
    const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
    tmuxName = r.json.tmux;
  }
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME });
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
  // The worksheet's remembered layout may already have a Phone window (the first test's): add one only if not.
  await page.waitForTimeout(1500);
  if (!(await page.getByTestId('phone-view').count())) {
    await page.getByRole('button', { name: /Add window/ }).click();
    await page.getByRole('menuitem', { name: 'Phone', exact: true }).click();
  }
  const phone = page.getByTestId('phone-view').first();
  await expect(phone).toBeVisible({ timeout: 15_000 });
  return phone;
}

/** Show this device in the Phone window (back from "Add a phone or emulator", then the Phone picker if needed). */
async function pick(page: Page, phone: Locator, serial: string, how: How) {
  const back = phone.getByTestId('phone-back');
  if (await back.count()) await back.click();
  const kind = phone.getByTestId('phone-kind');
  // adb lists the spare twice while its Wireless debugging is on: R5GL… (USB) and adb-R5GL…-xxxx._adb-tls-connect._tcp
  // (Wi-Fi). An option names the adb serial after "· ", so only the whole serial there picks the right one.
  const box = phone.getByRole('combobox', { name: 'Phone' });
  if (await box.count() && !(await kind.textContent())?.startsWith(`${serial} · `)) {
    await box.click();
    await page.getByRole('option', { name: new RegExp(`· ${esc(serial)}(?: ·| \\(|$)`) }).click();
  }
  await expect(kind).toHaveText(`${serial} · ${how}`, { timeout: 30_000 });
}

/**
 * One device through the whole flow: install, clear app data, uninstall CW Hello. A real phone must already be marked
 * (the owner marks it in the Phone window) and is never marked or unmarked here; the emulator is refused while unmarked,
 * marked through the switch first and unmarked at the end.
 */
async function exercise(page: Page, phone: Locator, serial: string, how: How) {
  const emulator = how === 'Emulator';
  // When this device leaves adb's list, the window shows another one (the daily phone, else the first one connected)
  // and its buttons would act on that one: any change sent for another device is stopped here, never reaches it.
  const blocked: string[] = [];
  await page.route('**/api/android/devices/**', (r) => {
    const q = r.request();
    if (q.method() === 'GET' || deviceOf(q.url()) === serial) return r.continue();
    blocked.push(`${q.method()} ${new URL(q.url()).pathname}`);
    return r.abort();
  });
  await pick(page, phone, serial, how);
  // Still this device, right before each click that changes something (an earlier, clearer failure than the guard's).
  const onThis = () => expect(phone.getByTestId('phone-kind')).toHaveText(`${serial} · ${how}`);
  const sw = phone.getByTestId('test-phone-switch');
  if (!emulator) await expect(sw, NOT_MARKED).toBeChecked();
  await phone.getByRole('combobox', { name: 'App' }).click();
  await page.getByRole('option', { name: new RegExp(`^${esc(PKG)}`) }).click();
  const app = phone.getByTestId('app-section');
  await expect(app).toBeVisible({ timeout: 30_000 });
  if (emulator) {
    // Left marked by an earlier run: unmarked first (the same call afterAll makes), so the refusal is checked too.
    await apiPost(page, `/api/android/devices/${encodeURIComponent(serial)}/test-phone`, { on: false });
    await expect(sw).not.toBeChecked({ timeout: 30_000 });
    // Not the test phone: no Uninstall / Clear, and the server refuses them.
    await expect(app.getByTestId('app-uninstall')).toHaveCount(0);
    await expect(app.getByTestId('app-clear')).toHaveCount(0);
    const refused = await apiPost(page, `/api/android/devices/${encodeURIComponent(serial)}/apps/${PKG}/uninstall`, {});
    expect(refused.status).toBe(403);
    expect(refused.json.error).toContain(REFUSED);
    // Mark it: the confirm names it, says how it is connected and gives its serial.
    await onThis();
    await sw.click();
    const c = page.getByTestId('test-phone-confirm');
    await expect(c).toContainText('CodeWorks will allow Uninstall and Clear app data on it');
    await expect(c).toContainText(serial);
    await expect(c).toContainText('emulator');
    await page.getByTestId('test-phone-go').click();
  }
  await expect(phone.getByTestId('test-phone-chip')).toBeVisible({ timeout: 30_000 });
  await expect(sw).toBeChecked();
  const d = (await devices(page)).find((x) => x.serial === serial);
  expect(d?.testPhone).toBe(true);
  expect(d?.phoneId).toBe(emulator ? 'avd:cw-e2e' : SPARE);
  // test-phones.json: the real phone with how adb reaches it now; an emulator never.
  const f = testPhonesFile();
  if (emulator) expect(JSON.stringify(f ?? {})).not.toMatch(/avd:|emulator-/);
  else expect(f?.phones.find((p) => p.serialno === SPARE)?.adbSerial).toBe(serial);

  // CW Hello's latest debug build from the drop folder.
  if (!installed(serial)) {
    await onThis();
    await app.getByTestId('install-debug').click();
    await page.getByTestId('install-go').click();
    await expect.poll(() => installed(serial), { timeout: 180_000, intervals: [2000] }).toBe(true);
  }
  await expect(app.getByTestId('app-clear')).toBeEnabled({ timeout: 60_000 });
  // Something the app saved: a file in its private folder (the debug build allows run-as).
  adb(serial, 'shell', 'run-as', PKG, 'mkdir', '-p', 'files');
  adb(serial, 'shell', 'run-as', PKG, 'touch', 'files/cw-e2e-marker');
  expect(adb(serial, 'shell', 'run-as', PKG, 'ls', 'files')).toContain('cw-e2e-marker');

  // Clear app data: the file is gone, the app stays.
  await onThis();
  await app.getByTestId('app-clear').click();
  const cc = page.getByTestId('clear-confirm');
  await expect(cc).toContainText(PKG);
  await expect(cc).toContainText(serial);
  await page.getByTestId('clear-go').click();
  const note = app.getByTestId('app-note');
  await expect(note).toContainText(`Cleared the app data of ${PKG}`, { timeout: 90_000 });
  await expect(note).toHaveAttribute('data-intent', 'success');
  expect(adb(serial, 'shell', 'run-as', PKG, 'ls', 'files')).not.toContain('cw-e2e-marker');
  expect(installed(serial)).toBe(true);
  // Help's picture is the emulator's: the real test phone's details (its Wi-Fi network, battery, model) stay out of pictures.
  if (emulator) await phone.screenshot({ path: shot('v2-testphone-emulator.png') });

  // Uninstall: gone from the device.
  await onThis();
  await app.getByTestId('app-uninstall').click();
  const uc = page.getByTestId('uninstall-confirm');
  await expect(uc).toContainText(PKG);
  await expect(uc).toContainText(serial);
  await page.getByTestId('uninstall-go').click();
  await expect(note).toContainText(`Uninstalled ${PKG}`, { timeout: 90_000 });
  await expect(note).toHaveAttribute('data-intent', 'success');
  await expect.poll(() => installed(serial), { timeout: 30_000 }).toBe(false);
  await expect(app.getByTestId('app-info')).toContainText(/Not installed/i, { timeout: 30_000 });

  if (emulator) {
    await onThis();
    await sw.click(); // off: no confirm
    await expect(phone.getByTestId('test-phone-chip')).toHaveCount(0, { timeout: 30_000 });
    await expect(app.getByTestId('app-uninstall')).toHaveCount(0);
    expect((await devices(page)).find((x) => x.serial === serial)?.testPhone).toBe(false);
  } else {
    // The owner's mark stays: it is a test phone.
    await expect(sw).toBeChecked();
    await expect(phone.getByTestId('test-phone-chip')).toBeVisible();
  }
  expect(blocked, 'changes the Phone window sent for another device (stopped by the guard)').toEqual([]);
}

test('the real spare phone (marked by the owner): install, clear app data, uninstall CW Hello; its mark stays', async ({ browser }) => {
  test.skip(!SPARE, 'Set CW_TEST_PHONE to the spare phone\'s serial number (e.g. R5GL350BWTM) to run this on the real phone.');
  const page = await newPage(browser);
  // Before anything touches it: it is listed as the marked test phone, and test-phones.json gives app sessions an adb
  // serial that reaches it, which says it is that phone (getprop only reads).
  const { spare, entry } = await findSpare(page);
  if (!spare) throw new Error(`${SPARE} isn't listed: not connected, or CodeWorks hasn't read its serial number (it only asks while a phone is marked). the owner marks it in the Phone window; the e2e never does.`);
  expect(spare.testPhone, NOT_MARKED).toBe(true);
  expect(entry?.adbSerial, `test-phones.json doesn't list ${SPARE} as reached at ${spare.serial}`).toBe(spare.serial);
  expect(adb(spare.serial, 'shell', 'getprop', 'ro.serialno').trim()).toBe(SPARE);
  const phone = await phoneWindow(page);
  await exercise(page, phone, spare.serial, spare.wireless ? 'Wi-Fi' : 'USB');
  // Marked, it doesn't light the red badge (when nothing else is listed but emulators and the spare's own connections).
  const others = (await devices(page)).filter((d) => d.phoneId !== SPARE && !/^emulator-\d+$/.test(d.serial));
  if (!others.length) await expect(page.getByTestId('android-badge')).toHaveCount(0);
  await page.context().close();
});

test('the cw-e2e emulator: refused while unmarked, marked by its AVD name, install, clear app data, uninstall, unmarked', async ({ browser }) => {
  const page = await newPage(browser);
  // The real phones marked as the test phone now (the spare): the same at the end, and in afterAll.
  marksBefore = await realMarks(page);
  const phone = await phoneWindow(page);
  // Start cw-e2e from the Phone window (with a phone already shown, through "Add a phone or emulator").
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
  emuSerial = body?.serial ?? '';
  expect(emuSerial).toMatch(/^emulator-\d+$/);
  await expect.poll(async () => (await devices(page)).some((d) => d.serial === emuSerial), { timeout: 120_000 }).toBe(true);
  await expect.poll(() => adb(emuSerial, 'shell', 'getprop', 'sys.boot_completed').trim(), { timeout: 240_000, intervals: [3000] }).toBe('1');
  // Every emulator here reports the same ro.serialno; the AVD name tells them apart. Checked before anything changes.
  expect(adb(emuSerial, 'emu', 'avd', 'name').split('\n')[0].trim(), `${emuSerial} isn't cw-e2e`).toBe('cw-e2e');
  await exercise(page, phone, emuSerial, 'Emulator');
  // Stop emulator stops the AVD the window names: cw-e2e.
  await expect(phone.getByTestId('phone-name')).toHaveText('cw-e2e');
  await phone.getByTestId('stop-emulator').click();
  await expect.poll(async () => (await devices(page)).some((d) => d.serial === emuSerial), { timeout: 60_000 }).toBe(false);
  emuSerial = '';
  expect(await realMarks(page), 'a real phone was marked or unmarked during the emulator test').toEqual(marksBefore);
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (emuSerial) {
    // Unmark before stopping it (unmarking needs the emulator connected), whatever the list says about its mark now.
    const d = (await devices(page).catch(() => [] as Dev[])).find((x) => x.serial === emuSerial);
    if (d?.state === 'device') await apiPost(page, `/api/android/devices/${encodeURIComponent(emuSerial)}/test-phone`, { on: false }).catch(() => undefined);
    // Stopped by name: CodeWorks looks up cw-e2e's own serial, so no other emulator is ever stopped.
    await apiPost(page, '/api/android/emulators/cw-e2e/stop', {}).catch(() => undefined);
  }
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT').catch(() => undefined);
  // The real phones' marks are as they were before the emulator test.
  const marks = marksBefore ? await realMarks(page).catch(() => null) : null;
  await page.context().close();
  if (marksBefore) expect(marks, 'a real phone was marked or unmarked during the emulator test').toEqual(marksBefore);
});
