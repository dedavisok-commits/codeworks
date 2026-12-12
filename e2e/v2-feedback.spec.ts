import { test, expect, type Page, type Browser } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { login, shot, apiPost, clipAround, hideForShot, TMUX_SOCKET, TEST_PROJECT, CLEAN_COPY } from './helpers';

// The 2.0 feedback fixes, checked at a very wide screen's size.
const VP = { width: 5120, height: 1440 };
const NAME = `v2 check ${Date.now().toString(36)}`; // unique per run: ended rows from earlier runs share the old name
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';

async function newPage(browser: Browser, vp = VP): Promise<Page> {
  const ctx = await browser.newContext({ viewport: vp, screen: vp, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
async function openCheckSheet(page: Page) {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
}

test('setup: an idle test session', async ({ browser }) => {
  const page = await newPage(browser);
  // Start from the default worksheet, whatever windows earlier specs left floating in this folder's layout.
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await page.context().close();
});

test('#3 default worksheet is 4×2 · #4 one slim top bar', async ({ browser }) => {
  const page = await newPage(browser);
  await openCheckSheet(page);
  // This folder may have a remembered layout (per the spec); the default is what Reset gives.
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(page.locator('[data-view]')).toHaveCount(8);
  const barH = await page.locator('header.cw-titlebar').evaluate((el) => el.getBoundingClientRect().height * Number(getComputedStyle(document.documentElement).zoom || 1));
  expect(barH).toBeLessThan(64);
  // One window of the test session, the Conversation window at the top left: the top bar and the tab bar name other
  // projects and sessions, and the Preview window's port list names every project on the box.
  await page.locator('[data-dock-id][data-view="conversation"]').screenshot({ path: shot('v2-fix-sessions-4x2.png') });
  await page.context().close();
});

test('#1 resizing a window only changes its own column', async ({ browser }) => {
  const page = await newPage(browser);
  await openCheckSheet(page);
  const tops = async () => page.locator('[data-view]').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
  const before = await tops();
  const handle = page.locator('[data-panel-group-direction="vertical"] [data-panel-resize-handle-id]').first();
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 200, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const after = await tops();
  // Windows are ordered column by column: [c1 top, c1 bottom, c2 top, c2 bottom, ...].
  expect(after[0]).toBeGreaterThan(before[0] + 50);
  expect(after[1]).toBeLessThan(before[1] - 50);
  for (let i = 2; i < before.length; i++) expect(Math.abs(after[i] - before[i])).toBeLessThan(3);
  // The first column only: the Conversation window made taller over the Changes window it took the room from.
  await page.screenshot({ path: shot('v2-fix-independent-resize.png'), clip: await clipAround([page.locator('[data-dock-id][data-view="conversation"]'), page.locator('[data-dock-id][data-view="changes"]')]) });
  await page.context().close();
});

test('#5 a half-typed message survives switching tabs', async ({ browser }) => {
  const page = await newPage(browser);
  await openCheckSheet(page);
  const box = page.locator('[data-view="conversation"] textarea');
  await box.fill('draft that must survive');
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /^Sessions/ }).click();
  await expect(box).toHaveValue('draft that must survive');
  await box.fill('');
  await page.context().close();
});

test('#2 terminal never draws wider than its window, even with a second, bigger viewer', async ({ browser }) => {
  const a = await newPage(browser);
  await openCheckSheet(a);
  await a.locator('[data-view="terminal"] .xterm-screen').waitFor({ timeout: 20_000 });
  // A second viewer on a much larger screen attaches to the same session.
  const b = await newPage(browser, { width: 7000, height: 2000 });
  await openCheckSheet(b);
  await b.locator('[data-view="terminal"] .xterm-screen').waitFor({ timeout: 20_000 });
  await b.waitForTimeout(1500);
  await a.locator('[data-view="terminal"] .xterm').click(); // The owner goes back to his window
  await a.waitForTimeout(1500);
  const m = await a.evaluate(() => {
    const t = (window as unknown as { __cwTerm: { cols: number; _core: { _renderService: { dimensions: { css: { cell: { width: number } } } } } } }).__cwTerm;
    const host = document.querySelector('[data-view="terminal"] .term-host') as HTMLElement;
    return { cols: t.cols, fits: Math.floor(host.clientWidth / t._core._renderService.dimensions.css.cell.width) };
  });
  expect(m.cols).toBeLessThanOrEqual(m.fits);
  await a.locator('[data-view="terminal"]').screenshot({ path: shot('v2-fix-terminal.png') });
  await b.context().close();
  await a.context().close();
});

test('#6 Activity tab shows activity and system side by side; no System tab', async ({ browser }) => {
  const page = await newPage(browser);
  await expect(page.getByRole('button', { name: 'System', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await expect(page.getByText('Activity · every session, live')).toBeVisible();
  await expect(page.getByText(/^System · (this server|this server) health$/)).toBeVisible(); // the clean edition says "this server"
  await page.waitForTimeout(1500);
  // The picture: the Activity pane filtered to the test session (unfiltered it lists every project's events, and the
  // System pane lists the box's processes). Its option appears with the session's first event (its SessionStart), unless
  // other sessions logged more than the 500 events the page first loads since then: then the test session's own docked
  // Activity window, which is filtered to it already.
  const pane = page.locator('div', { has: page.getByText('Activity · every session, live', { exact: true }) }).filter({ has: page.getByLabel('Filter by session') }).last();
  const pick = pane.getByLabel('Filter by session');
  if (await pick.locator(`option[value="${sessionId}"]`).waitFor({ state: 'attached', timeout: 15_000 }).then(() => true, () => false)) {
    await pick.selectOption(sessionId);
    await page.waitForTimeout(500);
    await pane.screenshot({ path: shot('v2-fix-activity.png') });
  } else {
    await openCheckSheet(page);
    await page.waitForTimeout(500);
    await page.locator('[data-dock-id][data-view="activity"]').screenshot({ path: shot('v2-fix-activity.png') });
  }
  await page.context().close();
});

test('#7 Settings is wide and fits without scrolling', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const wrap = page.locator('.set-wrap');
  await wrap.waitFor();
  await page.waitForTimeout(800);
  const cols = await wrap.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  expect(cols).toBeGreaterThanOrEqual(3);
  const scrolls = await page.evaluate(() => [...document.querySelectorAll('main *')].some((el) => { const e = el as HTMLElement; const st = getComputedStyle(e); return /(auto|scroll)/.test(st.overflowY) && e.scrollHeight > e.clientHeight + 4 && e.clientHeight > 300; }));
  // Fix 7 is about the home edition; the clean edition has more cards (Sign in to Claude).
  if (!CLEAN_COPY) expect(scrolls).toBe(false);
  // One card only: the Project roots card beside it lists the owner's folders.
  await wrap.locator('section', { has: page.getByRole('heading', { name: 'Appearance and terminal' }) }).screenshot({ path: shot('v2-fix-settings.png') });
  await page.context().close();
});

test('Add window floats; dragging its header onto another window docks it there', async ({ browser }) => {
  const page = await newPage(browser);
  await openCheckSheet(page);
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Timeline & notes' }).click();
  const float = page.getByTestId('float-window');
  await expect(float).toHaveCount(1);
  // Drag its header onto the lower part of the Status window: it docks below Status.
  const head = float.locator('[data-view="timeline"] > div').first();
  const hb = (await head.boundingBox())!;
  const status = page.locator('[data-dock-id][data-view="status"]');
  const sb = (await status.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height * 0.85, { steps: 12 });
  await expect(page.getByTestId('dock-zone')).toContainText('Dock below');
  // The picture: the floating window and the Status window it is over, with the blue Dock below area. The Preview
  // window's body is hidden in case the float reaches over it (its port list names every project on the box).
  await hideForShot(page.locator('[data-dock-id][data-view="preview"] > div').nth(1));
  await page.screenshot({ path: shot('v2-docking-guide.png'), clip: await clipAround([float, status, page.getByTestId('dock-zone')]) });
  await page.mouse.up();
  await expect(float).toHaveCount(0);
  // Now Status and Timeline share a column, Timeline below.
  const t = (await page.locator('[data-dock-id][data-view="timeline"]').boundingBox())!;
  const s2 = (await status.boundingBox())!;
  expect(Math.abs(t.x - s2.x)).toBeLessThan(4);
  expect(t.y).toBeGreaterThan(s2.y);
  await page.context().close();
});

test('Layout dropdown: scroll-pick 3 columns × 3 rows gives a 3×3 grid', async ({ browser }) => {
  const page = await newPage(browser);
  await openCheckSheet(page);
  await page.getByRole('button', { name: 'Layout' }).click();
  await page.getByTestId('wheel-columns').getByRole('option', { name: '3', exact: true }).click();
  await page.getByTestId('wheel-rows').getByRole('option', { name: '3', exact: true }).click();
  await expect(page.getByText('3 × 3 = 9 windows')).toBeVisible();
  await page.locator('.fui-PopoverSurface', { has: page.getByTestId('wheel-columns') }).screenshot({ path: shot('v2-layout-picker.png') });
  await page.getByRole('button', { name: 'Apply 3 × 3' }).click();
  await expect(page.locator('[data-dock-id]')).toHaveCount(9);
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(page.locator('[data-dock-id]')).toHaveCount(8);
  await page.context().close();
});

test('#12 Mode dropdown really switches Claude\'s mode', async ({ browser }) => {
  const page = await newPage(browser);
  await openCheckSheet(page);
  const conv = page.locator('[data-view="conversation"]');
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-t', tmuxName], { encoding: 'utf8' });
  await conv.getByRole('button', { name: /^Mode:/ }).click();
  await page.getByRole('menuitem', { name: /Plan only/ }).click();
  await expect.poll(screen, { timeout: 20_000 }).toMatch(/plan mode on/i);
  await conv.getByRole('button', { name: /^Mode:/ }).click();
  await page.getByRole('menuitem', { name: /Ask me first/ }).click();
  await expect.poll(screen, { timeout: 20_000 }).toMatch(/manual mode on|default mode/i);
  await page.context().close();
});

test('#13 Commands, Snippets and History menus, and typing /', async ({ browser }) => {
  const page = await newPage(browser);
  await openCheckSheet(page);
  const conv = page.locator('[data-view="conversation"]');
  const box = conv.locator('textarea');
  await conv.getByRole('button', { name: /^Commands/ }).click();
  await page.getByPlaceholder('Filter commands and skills…').fill('compact');
  await page.getByText('/compact', { exact: true }).first().click();
  await expect(box).toHaveValue('/compact ');
  await box.fill('');
  await conv.getByRole('button', { name: /^Snippets/ }).click();
  await page.getByRole('menuitem', { name: /Plan first/ }).click();
  await expect(box).toHaveValue(/Before writing code/);
  await box.fill('/cle');
  await expect(conv.getByRole('option', { name: /\/clear/ })).toBeVisible();
  await conv.screenshot({ path: shot('v2-fix-composer.png') });
  await box.fill('');
  await conv.getByRole('button', { name: /^History/ }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.context().close();
});

test('/clear keeps the worksheet (Claude is still running under a new id)', async ({ browser }) => {
  const page = await newPage(browser);
  await openCheckSheet(page);
  const conv = page.locator('[data-view="conversation"]');
  const before = await page.evaluate(() => sessionStorage.getItem('cw-sheet-active'));
  await conv.locator('textarea').fill('/clear');
  await conv.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('cw-sheet-active')), { timeout: 30_000 }).not.toBe(before);
  await expect(page.getByText('This session has ended')).toHaveCount(0);
  await expect(page.locator('[data-view="terminal"] .xterm-screen')).toBeVisible();
  await page.context().close();
});

test('cleanup: end the test session', async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  await page.context().close();
});

// Serial mode skips the cleanup test after a failure: always end the test session here too (ending it twice is harmless).
test.afterAll(async ({ browser }) => {
  if (!tmuxName) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});
