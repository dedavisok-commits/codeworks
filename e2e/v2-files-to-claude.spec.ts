import { test, expect, type Browser, type Page } from '@playwright/test';
import { login, csrf, apiPost } from './helpers';

// files and screenshots he sent never showed in the Conversation message box; they went to the
// terminal's input line, so Send did nothing and he had to press Enter in the terminal. Each way in, checked.
const VP = { width: 5120, height: 1440 };
const NAME = `files ${Date.now().toString(36)}`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT');
const screen = (page: Page) => page.evaluate(async (t) => (await (await fetch(`/api/sessions/${t}/screen`)).json()).text as string, tmuxName);

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page).catch(() => undefined);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

async function openSheet(page: Page) {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-view="conversation"]').first();
  await expect(conv).toBeVisible({ timeout: 20_000 });
  return conv;
}

/** Drop a file on an element the way a desktop computer does. */
async function dropFile(page: Page, selector: string, name: string) {
  const dt = await page.evaluateHandle(({ b64, name }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const d = new DataTransfer();
    d.items.add(new File([bytes], name, { type: 'image/png' }));
    return d;
  }, { b64: PNG.toString('base64'), name });
  for (const type of ['dragenter', 'dragover', 'drop']) await page.dispatchEvent(selector, type, { dataTransfer: dt });
}

test('a file dropped on the Conversation window goes in its message box, even after clicking the terminal', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 30_000 }).toBeGreaterThan(0);
  const conv = await openSheet(page);
  // Click in the terminal first (the case that used to send drops there).
  await page.locator('[data-view="terminal"] .xterm').first().click();
  await dropFile(page, '[data-view="conversation"] textarea', 'dropped-shot.png');
  const box = conv.getByRole('textbox');
  await expect(box).toHaveValue(/\/srv\/www\/test\/\.codeworks\/uploads\/dropped-shot[-\d]*\.png/);
  await expect(conv.getByRole('button', { name: 'Send' })).toBeEnabled();
  expect(await screen(page)).not.toContain('dropped-shot'); // not in the terminal
  await box.fill('');
  await page.context().close();
});

test('a screenshot pasted into the message box is saved and its path goes in at the cursor', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openSheet(page);
  const box = conv.getByRole('textbox');
  await box.fill('Look at  please');
  await box.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(8, 8); });
  await box.evaluate((el: HTMLTextAreaElement, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const d = new DataTransfer();
    d.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
  }, PNG.toString('base64'));
  await expect(box).toHaveValue(/^Look at \/srv\/www\/test\/\.codeworks\/uploads\/image[-\d]*\.png please$/);
  await box.fill('');
  await page.context().close();
});

test('phone "Just add it" lands in the open Conversation message box; Send works', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openSheet(page);
  const token = await csrf(page);
  const res = await page.evaluate(async ({ tmux, token, b64 }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const fd = new FormData();
    fd.append('session', tmux); fd.append('note', 'from the phone'); fd.append('mode', 'box');
    fd.append('file', new File([bytes], 'phone.png', { type: 'image/png' }));
    const r = await fetch('/api/phone/send', { method: 'POST', body: fd, headers: { 'x-csrf-token': token } });
    return r.json();
  }, { tmux: tmuxName, token, b64: PNG.toString('base64') });
  expect(res.where).toBe('conversation');
  const box = conv.getByRole('textbox');
  await expect(box).toHaveValue(/^from the phone \/srv\/www\/test\/\.codeworks\/uploads\/phone-[\d-]+\.png/);
  await expect(conv.getByRole('button', { name: 'Send' })).toBeEnabled();
  expect(await screen(page)).not.toContain('from the phone');
  await box.fill('');
  await page.context().close();
});
