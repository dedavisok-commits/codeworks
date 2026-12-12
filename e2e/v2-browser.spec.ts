import { test, expect, type Page, type Browser } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { login, shot, apiPost, TMUX_SOCKET } from './helpers';

// A real browser window with "Send to Claude", and phone screenshots → Claude.
const VP = { width: 5120, height: 1440 };
const NAME = `browser check ${Date.now().toString(36)}`;
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', tmuxName], { encoding: 'utf8' });

async function newPage(browser: Browser, vp = VP): Promise<Page> {
  const ctx = await browser.newContext({ viewport: vp, screen: vp, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test('setup: an idle test session', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  await expect.poll(screen, { timeout: 30_000 }).toMatch(/─{8,}/); // Claude's input box is up
  await page.context().close();
});

test('#17 Browser window: open a page, it draws, Send to Claude puts a screenshot path in the message box', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click(); // the folder may remember a layout from an earlier run
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
  const view = page.getByTestId('browser-view');
  await expect(view).toBeVisible();
  const address = view.getByRole('textbox', { name: 'Address' });
  await address.click();
  // CodeWorks itself is off-limits to its own browser (a page in it must never reach the CodeWorks API).
  await address.fill('https://192.168.200.100:7443/');
  await address.press('Enter');
  await expect(view.getByText(/can't be opened inside its own browser window/)).toBeVisible({ timeout: 15_000 });
  await address.click();
  await address.fill('http://192.168.200.100/test/demo/index.html'); // the test project's demo page, served by Apache on this server
  await address.press('Enter');
  await expect(address).toHaveValue(/^http:\/\/192\.168\.200\.100\/test\/demo\/index\.html$/, { timeout: 30_000 });
  // The canvas really shows the page: more than one colour in it.
  await expect.poll(() => view.locator('canvas').evaluate((c: HTMLCanvasElement) => {
    if (c.width < 100) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set<number>();
    for (let i = 0; i < d.length; i += 4 * 997) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return seen.size;
  }), { timeout: 30_000 }).toBeGreaterThan(3);
  await view.screenshot({ path: shot('v2-browser-window.png') });
  await view.getByRole('button', { name: /Send to Claude/ }).click();
  await expect(view.getByText(/Screenshot saved/)).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-view="conversation"] textarea')).toHaveValue(/\.codeworks\/uploads\/browser-.*\.png \(screenshot of http:\/\/192\.168\.200\.100\/test\/demo\/index\.html\)/);
  await page.context().close();
});

test('Browser Reach: "Our sites" by default; Project pages lists this project; Open to the world opens outside sites', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
  const view = page.getByTestId('browser-view');
  const address = view.getByRole('textbox', { name: 'Address' });
  await expect(view.getByRole('button', { name: 'Reach' })).toContainText('Our sites');
  // An outside site is refused while Reach is "Our sites".
  await address.click(); await address.fill('example.com'); await address.press('Enter');
  await expect(view.getByText(/"Our sites" is on, so example\.com/)).toBeVisible({ timeout: 20_000 });
  // Project pages: the test project's own page, served by Apache. Open a test page first: the empty window lists every
  // site on the box, and it shows through beside the menu.
  await address.click(); await address.fill('http://192.168.200.100/test/demo/index.html'); await address.press('Enter');
  await expect(address).toHaveValue('http://192.168.200.100/test/demo/index.html', { timeout: 30_000 });
  await view.getByRole('button', { name: /Project pages/ }).click();
  await expect(page.getByText(/Pages in this project/)).toBeVisible({ timeout: 20_000 });
  // Crop to the "Pages in this project" group: the menu goes on to list every other site on the box, and the empty
  // window behind it lists them too, so the clip stays inside the menu's scroll box.
  const own = page.getByTestId('pages-own'), head = own.getByText(/^Pages in this project/);
  await head.evaluate((e) => e.scrollIntoView({ block: 'start' }));
  const [h, o, s] = await Promise.all([head.boundingBox(), own.boundingBox(), own.locator('xpath=..').boundingBox()]);
  const bottom = Math.min(o!.y + o!.height, s!.y + s!.height);
  await page.screenshot({ path: shot('v2-browser-project-pages.png'), clip: { x: o!.x, y: h!.y, width: o!.width, height: bottom - h!.y } });
  await own.getByRole('button', { name: /^index\.php/ }).first().click();
  await expect(address).toHaveValue(/^http:\/\/192\.168\.200\.100\/test\/index\.php$/, { timeout: 20_000 });
  // Open to the world: now the outside site opens.
  await view.getByRole('button', { name: 'Reach' }).click();
  await page.getByRole('menuitemradio', { name: /Open to the world/ }).click();
  await address.click(); await address.fill('example.com'); await address.press('Enter');
  await expect(address).toHaveValue(/^https:\/\/example\.com\/?$/, { timeout: 30_000 });
  // Preview's port list names each port after its placeholder: "port · project · what it is".
  const opts = await page.getByTestId('preview-detected').locator('option').allTextContents();
  expect(opts.slice(1).every((o) => /^\d+ · \S/.test(o))).toBe(true);
  await page.context().close();
});

test('Redirects can\'t reach CodeWorks, and can\'t leave "Our sites"', async ({ browser }) => {
  // A tiny site on this machine (allowed under "Our sites") that redirects elsewhere.
  const srv = http.createServer((req, res) => {
    if (req.url === '/to-codeworks') { res.writeHead(302, { Location: 'http://127.0.0.1:7600/api/health' }); res.end(); return; }
    if (req.url === '/to-outside') { res.writeHead(302, { Location: 'https://example.com/' }); res.end(); return; }
    res.end('<title>redirect test</title>ok');
  });
  await new Promise<void>((r) => srv.listen(18557, '127.0.0.1', r));
  try {
    const page = await newPage(browser);
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
    await page.getByRole('button', { name: /Add window/ }).click();
    await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
    const view = page.getByTestId('browser-view');
    const address = view.getByRole('textbox', { name: 'Address' });
    await address.click(); await address.fill('http://127.0.0.1:18557/to-codeworks'); await address.press('Enter');
    await expect(view.locator('canvas')).toHaveAttribute('title', 'Blocked by CodeWorks', { timeout: 20_000 });
    await address.click(); await address.fill('http://127.0.0.1:18557/to-outside'); await address.press('Enter');
    await expect(view.getByText(/a redirect went to example\.com/)).toBeVisible({ timeout: 20_000 });
    await page.context().close();
  } finally { srv.close(); }
});

test('Conversation: Copy buttons copy a code block and a whole message', async ({ browser }) => {
  const page = await newPage(browser);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://192.168.200.100:7443' });
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-view="conversation"]');
  await conv.locator('textarea').fill('Reply with only a fenced code block containing the single word copytest-ok and nothing else.');
  await conv.getByRole('button', { name: 'Send' }).click();
  const block = conv.locator('pre', { hasText: 'copytest-ok' }).first();
  await expect(block).toBeVisible({ timeout: 90_000 });
  await block.locator('xpath=..').getByTestId('copy-button').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('copytest-ok');
  await expect(conv.getByRole('button', { name: 'Copy message' }).first()).toBeVisible();
  await conv.screenshot({ path: shot('v2-copy-buttons.png') });
  await page.context().close();
});

test('#18 Phone page: lists the session, and a sent screenshot lands in Claude\'s input line', async ({ browser }) => {
  const page = await newPage(browser, { width: 412, height: 915 });
  await page.goto('/phone.html');
  await expect(page.locator('.sess', { hasText: NAME })).toBeVisible({ timeout: 20_000 });
  await page.locator('.sess', { hasText: NAME }).click();
  // A tiny PNG as the "screenshot".
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  await page.locator('#file').setInputFiles({ name: 'Screenshot_phone.png', mimeType: 'image/png', buffer: png });
  await page.locator('#note').fill('e2e phone note');
  // Crop to the session list and the send form, with only the test session's row (the selected one) left in the list.
  await expect(page.locator('.sess.on')).toContainText(NAME);
  await page.locator('#main').screenshot({ path: shot('v2-phone-page.png'), style: '.sess:not(.on) { display: none !important; }' });
  await page.getByRole('button', { name: /Just add it/ }).click();
  // The phone page sends any file, not just screenshots: "Added 1 file(s) to Claude's input line …".
  await expect(page.locator('#msg')).toContainText(/Added 1 file\(s\) to Claude's input line/, { timeout: 20_000 });
  // Claude Code turns the pasted image path into a real attachment: "[Image #1]" next to the note.
  await expect.poll(screen, { timeout: 15_000 }).toMatch(/\[Image #\d+\].*e2e phone note|e2e phone note.*(\[Image #\d+\]|phone-.*\.png)/s);
  // Leave Claude's input line empty again.
  execFileSync('tmux', ['-L', TMUX_SOCKET, 'send-keys', '-t', tmuxName, 'C-u']);
  await page.context().close();
});

test('cleanup: end the test session', async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  // The Browser windows these tests added float in ~/projects/test's remembered layout: forget it for the next spec.
  await apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT');
  await page.context().close();
});

// Serial mode skips the cleanup test after a failure: always end the test session here too (ending it twice is harmless).
test.afterAll(async ({ browser }) => {
  if (!tmuxName) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});
