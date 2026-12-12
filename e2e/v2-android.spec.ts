import { test, expect, type Browser, type Page } from '@playwright/test';
import { login, shot, apiPost } from './helpers';

// Android tools round 1 without a phone (there is none to test with): the Phone window offers pairing by QR code (a
// real QR from the server, waiting for a phone; never in a picture) and by pairing code (only private addresses), the Logcat window says
// no phone is connected, and the Debugging ON badge stays hidden. Never pairs, connects or touches a real device.
const VP = { width: 5120, height: 1440 };
const NAME = `android check ${Date.now().toString(36)}`;
test.setTimeout(180_000);
let tmuxName = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test('Phone and Logcat windows with no phone connected', async ({ browser }) => {
  const page = await newPage(browser);
  const devices = await page.evaluate(async () => (await (await fetch('/api/android')).json()) as { devices: unknown[]; adb: { ok: boolean } });
  test.skip(devices.devices.length > 0, 'A phone is connected right now: this test only covers the no-phone state.');
  expect(devices.adb.ok).toBe(true);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  tmuxName = r.json.tmux;
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME });
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('android-badge')).toHaveCount(0);

  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Phone' }).click();
  const phone = page.getByTestId('phone-view');
  await expect(phone.getByText('Connect a phone', { exact: true })).toBeVisible({ timeout: 15_000 });
  // QR pairing: a real code from the server, waiting for a phone to scan it.
  await phone.getByRole('button', { name: 'Show QR code' }).click();
  await expect(phone.getByTestId('pair-qr')).toBeVisible({ timeout: 15_000 });
  await expect(phone.getByTestId('qr-state')).toContainText('Waiting for the phone to scan it');
  // Pairing code: a public address is refused before anything is sent.
  const code = phone.getByTestId('code-pairing');
  await code.getByLabel('IP address').fill('8.8.8.8');
  await code.getByLabel('Port', { exact: true }).fill('37000');
  await code.getByLabel('Pairing code').fill('123456');
  await expect(code.getByRole('button', { name: 'Pair' })).toBeDisabled();
  await code.getByLabel('IP address').fill('192.168.201.100');
  await expect(code.getByRole('button', { name: 'Pair' })).toBeEnabled();
  // No picture of this: the QR code is a real one from the server (Help uses v2-phone-step-qr.png, a made-up code).

  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Logcat' }).click();
  const log = page.getByTestId('logcat-view');
  await expect(log.getByText('No phone connected. Pair one in the Phone window.')).toBeVisible({ timeout: 15_000 });
  await log.screenshot({ path: shot('v2-logcat-empty.png') });
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT').catch(() => undefined);
  await page.context().close();
});
