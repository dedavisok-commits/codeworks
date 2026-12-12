import { test, expect, type Browser, type Locator, type Page, type WebSocketRoute } from '@playwright/test';
import { login, shot, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures for Help's "CodeWorks as an app on the PC" (web/src/help/topics/installed-app.md), the owner
// Against the live service. It
// installs nothing, changes no setting and asks for no permission: Install as app and Request permission are only
// marked. The "New version available" notice is brought up in this page only: its /ws connection runs through the test
// (page.routeWebSocket) and gets one extra "build" message, as when CodeWorks is updated. The menu-bar pictures hide
// every other part of the bar (its alerts and meters can name sessions) and the page under it (Home lists every
// project). Each badge is the number of the walkthrough step it shows.
const VP = { width: 1920, height: 1080 };
test.setTimeout(120_000);

let ws: WebSocketRoute | null = null;

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    sessionStorage.clear(); localStorage.setItem('cw-e2e', '1');
    // The headless browser always says "denied"; the picture shows the state after Request permission › Allow.
    try { Object.defineProperty(Notification, 'permission', { get: () => 'granted' }); } catch { /* no Notification */ }
  });
  // The page's own /ws goes through the test unchanged (connectToServer with no handlers passes every message both ways).
  await page.routeWebSocket((u) => u.pathname === '/ws', (route) => { route.connectToServer(); ws = route; });
  await login(page);
  return page;
}

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

/** Hide everything in the menu bar but `keep` (and what they sit in), and the page under the bar. */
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

test('Install as app, notifications, the new-version notice, Reload and the connection dot (nothing installed or changed)', async ({ browser }) => {
  const page = await newPage(browser);
  const bar = page.locator('header.cw-titlebar');
  const root = bar.locator('xpath=..');

  // Walkthrough 2: the Settings tab, Install as app among the commands beside it.
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Settings', exact: true }).click();
  const install = bar.getByRole('button', { name: 'Install as app' });
  await expect(install).toBeVisible();
  const settingsTab = page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Settings', exact: true });
  await onlyInBar(page, [settingsTab, install]);
  await marked(page, root, 'v2-app-step-install.png', [
    { target: settingsTab, n: 2, label: 'Settings', at: 'bottom-left' },
    { target: install, n: 2, label: 'Install as app', shape: 'box', at: 'bottom-left' },
  ], [settingsTab, install], 4);
  await showAll(page);

  // Walkthrough 4: Browser notifications and Notification permission on the Settings page (never clicked).
  const card = page.locator('section.set-card', { has: page.getByText('Browser notifications', { exact: true }) });
  const notif = card.locator('.set-row', { hasText: 'Browser notifications' }).first();
  const permRow = card.locator('.set-row', { hasText: 'Notification permission' });
  await permRow.scrollIntoViewIfNeeded();
  const request = permRow.getByRole('button', { name: 'Request permission' });
  await expect(request).toBeVisible();
  await marked(page, card, 'v2-app-step-notifications.png', [
    { target: notif.locator('input[type="checkbox"]').first(), n: 4, at: 'top-left' },
    { target: permRow.getByTestId('notif-perm'), n: 4, label: 'reads granted', shape: 'box', at: 'bottom-left' },
    { target: request, n: 4, shape: 'box', at: 'bottom-right' },
  ], [notif, permRow], 3);

  // Walkthrough 6: the new-version notice (this page is told a new version is on this server), and Reload beside it.
  await page.getByRole('navigation', { name: 'Menu' }).getByRole('button', { name: 'Home', exact: true }).click();
  expect(ws, 'the page\'s /ws went through the test').not.toBeNull();
  ws!.send(JSON.stringify({ t: 'build', build: `e2e-newer-${Date.now()}` }));
  const notice = bar.getByRole('button', { name: 'New version available · Reload' });
  await expect(notice).toBeVisible();
  const reload = bar.getByRole('button', { name: 'Reload CodeWorks (same as Ctrl+R)' });
  await onlyInBar(page, [notice, reload]);
  await marked(page, root, 'v2-app-step-new-version.png', [
    { target: notice, n: 6, label: 'click it at a good moment', shape: 'box', at: 'bottom-left' },
    { target: reload, label: 'Reload', at: 'bottom-right' },
  ], [notice, reload], 4);
  await showAll(page);

  // What each part does: the connection dot, left of the menu tabs.
  const dot = bar.locator('span[style*="width: 9px"]').first();
  const brand = bar.getByText('CodeWorks', { exact: true }).first();
  const logo = bar.locator('svg, img').first();
  await onlyInBar(page, [dot, brand, logo]);
  // The label alone, just under the dot: the dot is 9px across, and any ring round it (or its glow) hid its colour, the
  // one thing the picture is for. markUp's rings and boxes are in its layer's svg, taken out before the picture.
  const m = await markUp(page, [{ target: dot, label: 'green: connected · red: reconnecting', shape: 'box', at: 'bottom-left' }], { within: root, pad: 2 });
  try {
    await page.evaluate(() => document.getElementById('cw-e2e-marks')?.querySelector('svg')?.remove()); // id: helpers.ts MARK_LAYER
    await page.screenshot({ path: shot('v2-app-connection-dot.png'), clip: await clipAroundMarks(m, root, [logo, brand, dot], 20) });
  } finally { await m.clear(); }
  await page.context().close();
});
