import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { login, apiPost, TEST_PROJECT } from './helpers';
import { startTestSession, endSession, openWorksheet, marked, hideAlerts } from './marks-kit-a';

// Marked-up pictures of Extra screens for its Help walkthrough (web/src/help/topics/screens.md). Against
// the live service, in a haiku session of its own in the test project, as v2-screens.spec.ts does: Screen 2 is another page
// of this run's browser, never a window on the owner's monitors. Pictures are crops of the main bar's Screens buttons, of
// Screen 2's own slim bar, and of a window's name menu. Remember this monitor (step 3) shows only on a PC with several
// monitors, which this browser is not: no picture. Each badge is the number of the walkthrough step it shows.
const NAME = `marks screens ${Date.now().toString(36)}`;
const VP = { width: 2560, height: 1500 };
test.setTimeout(180_000);
let ctx: BrowserContext | undefined;
let main: Page;
let tmuxName = '';

async function resetRows(page: Page) {
  for (const screen of [undefined, 2, 3]) await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null, ...(screen ? { screen } : {}) }, 'PUT');
}

test.afterAll(async ({ browser }) => {
  await ctx?.close().catch(() => undefined);
  const c = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await c.newPage();
  await login(page);
  await page.waitForTimeout(1000);
  await endSession(page, tmuxName);
  await resetRows(page).catch(() => undefined);
  await c.close();
});

test('Add screen, Screen 2\'s bar, and Move to', async ({ browser }) => {
  ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  await ctx.addInitScript(() => { try { localStorage.setItem('cw-e2e', '1'); } catch { /* about:blank */ } });
  main = await ctx.newPage();
  await login(main);
  await resetRows(main);
  tmuxName = (await startTestSession(main, NAME)).tmux;
  const conv = await openWorksheet(main, NAME);
  await hideAlerts(main);
  const header = main.locator('header').first();

  // Walkthrough 1: Add screen opens Screen 2.
  const add = main.getByTestId('add-screen');
  const opened = ctx.waitForEvent('page');
  await add.click();
  const s2 = await opened;
  await s2.waitForURL(/[?&]screen=2(&|$)/);
  await expect(s2.getByTestId('screen-bar')).toBeVisible();
  await expect(s2.getByTestId('screen-session')).toContainText(NAME, { timeout: 20_000 });
  const chip = main.getByTestId('screen-chip-2');
  await expect(chip).toContainText('Screen 2 · open');
  await main.bringToFront();
  await main.mouse.move(0, 0);
  const screens = main.getByRole('group', { name: 'Screens', exact: true });
  await marked(main, header, 'v2-screens-step-add.png', [
    { target: add, n: 1, shape: 'box', at: 'top-left' },
  ], [screens, chip], 4, 12, (c) => ({ ...c, height: Math.min(c.height, 56) }));

  // Walkthrough 1, 4 and 7: Screen 2's own slim bar.
  await s2.setViewportSize({ width: 1600, height: 900 });
  await s2.bringToFront();
  const bar = s2.getByTestId('screen-bar');
  await s2.mouse.move(0, 0);
  await marked(s2, bar, 'v2-screens-step-bar.png', [
    { target: s2.getByTestId('screen-name'), n: 1, shape: 'box', at: 'bottom-left' },
    { target: bar.getByRole('button', { name: /Add window/ }), n: 4, shape: 'box', at: 'bottom-left' },
    { target: bar.getByRole('button', { name: 'Close screen', exact: true }), n: 7, shape: 'box', at: 'bottom-left' },
  ], [bar], 4, 8);

  // Walkthrough 4: a window's name menu › Move to › Screen 2.
  await main.bringToFront();
  await conv.getByRole('button', { name: 'Choose what this window shows' }).click();
  await main.getByRole('menuitem', { name: 'Move to', exact: true }).click();
  const item = main.getByRole('menuitem', { name: 'Screen 2', exact: true });
  await expect(item).toBeVisible();
  const menus = main.getByRole('menu');
  await main.mouse.move(0, 0);
  await marked(main, main.locator('html'), 'v2-screens-step-moveto.png', [
    { target: item, n: 4, shape: 'box', at: 'top-right' },
  ], [conv.getByRole('button', { name: 'Choose what this window shows' }), menus.first(), menus.last()], 4, 12);
  // Put the window on Screen 2, close that screen, and the chip in the main window now names its windows (walkthrough 7).
  await item.click();
  await expect(s2.locator('[data-win-id]').first()).toBeVisible({ timeout: 20_000 });
  await s2.bringToFront();
  await s2.getByRole('button', { name: 'Close screen', exact: true }).click().catch(() => undefined); // the window may close under the click
  await main.bringToFront();
  await expect(chip).toContainText(/Screen 2 · \d+ windows?/, { timeout: 20_000 });
  await main.mouse.move(0, 0);
  await marked(main, header, 'v2-screens-step-chip.png', [
    { target: chip, n: 7, shape: 'box', at: 'top-right' },
  ], [screens, chip], 4, 12, (c) => ({ ...c, height: Math.min(c.height, 56) }));
});
