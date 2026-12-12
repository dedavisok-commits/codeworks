import { test, expect, type Locator, type Page } from '@playwright/test';
import { hideForShot } from './helpers';
import { newPage as newPageVP, startTestSession, endSession, openWorksheet, resetLayout, marked, hideAlerts, hideTemp, settled } from './marks-kit-a';

// Marked-up pictures of Windows in a worksheet for its Help walkthrough (web/src/help/topics/windows.md). Crops of the test session's windows only (one window, or the two a drag is about); the Preview window, whose
// port list names every project on the box, is hidden when a picture could reach over it. Each badge is the number of the
// walkthrough step it shows.
const NAME = `marks windows ${Date.now().toString(36)}`;
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1200 });
test.setTimeout(180_000);
let tmuxName = '';

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmuxName); } finally { await page.context().close(); }
});

/** A small stand-in element over part of a thin bar, so a mark circles a spot of it and not its whole length. */
async function spot(page: Page, id: string, bar: Locator, at: number, length: number, thick: number): Promise<Locator> {
  const b = (await bar.boundingBox())!;
  const tall = b.height > b.width; // a bar between two columns is tall and thin, one between two windows of a column wide and flat
  const box = tall ? { x: b.x + b.width / 2 - thick / 2, y: b.y + at, w: thick, h: length } : { x: b.x + at, y: b.y + b.height / 2 - thick / 2, w: length, h: thick };
  await page.evaluate((a) => {
    document.getElementById(a.id)?.remove();
    const d = document.createElement('div');
    d.id = a.id;
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    d.style.cssText = `position:fixed;left:${a.x / z}px;top:${a.y / z}px;width:${a.w / z}px;height:${a.h / z}px;pointer-events:none;`;
    document.body.appendChild(d);
  }, { ...box, id });
  return page.locator(`#${id}`);
}
/** The first resize bar that is tall and thin (between two columns) and the first wide and flat (inside a column). */
async function bars(page: Page): Promise<{ col: Locator; row: Locator }> {
  const all = page.locator('[data-panel-resize-handle-id]');
  const n = await all.count();
  let col: Locator | null = null, row: Locator | null = null;
  for (let i = 0; i < n; i++) {
    const b = await all.nth(i).boundingBox();
    if (!b) continue;
    if (!col && b.height > 100 && b.width < 16) col = all.nth(i);
    if (!row && b.width > 100 && b.height < 16) row = all.nth(i);
  }
  if (!col || !row) throw new Error('no resize bars found');
  return { col, row };
}

test('add, float, dock, resize, text size, the name menu, close', async ({ browser }) => {
  const page = await newPage(browser);
  tmuxName = (await startTestSession(page, NAME)).tmux;
  const conv = await openWorksheet(page, NAME);
  await hideAlerts(page);
  const header = page.locator('header').first();
  const body = page.locator('body');
  const preview = page.locator('[data-dock-id][data-view="preview"]');
  await hideForShot(preview.locator(':scope > div').nth(1));

  // Walkthrough 1: Add window and its list.
  const add = header.getByRole('button', { name: /Add window/ });
  // The list of every kind of window is taller than this page (more so with the home edition's own windows): the page is
  // made taller for this picture, and back afterwards.
  const vp0 = page.viewportSize()!;
  await page.setViewportSize({ width: vp0.width, height: Math.max(vp0.height, 1900) });
  await add.click();
  const menu = page.getByRole('menu').last();
  await expect(menu).toBeVisible();
  await settled(menu);
  await page.mouse.move(0, 0);
  // The list drops over the worksheet's windows: they are made invisible for this picture, so it shows the bar and the list only.
  const undoDocks = await hideTemp(page.locator('[data-dock-id]'));
  await marked(page, body, 'v2-windows-step-add.png', [
    { target: add, n: 1, shape: 'box', at: 'top-left' },
    { target: menu.getByRole('menuitem', { name: 'Timeline & notes', exact: true }), n: 1, shape: 'box', at: 'top-right' },
  ], [add, menu], 4, 10);
  await undoDocks();
  await menu.getByRole('menuitem', { name: 'Timeline & notes', exact: true }).click();
  await page.setViewportSize(vp0);
  const float = page.getByTestId('float-window');
  await expect(float).toHaveCount(1);
  await page.mouse.move(0, 0);
  await marked(page, float, 'v2-windows-step-float.png', [
    { target: float.locator('[data-view="timeline"] > div').first(), n: 1, shape: 'box', at: 'top-right', inside: true, dx: -330 }, // in the empty middle of the header: at its right end the badge covered the close X
  ], [float], 4, 0);

  // Walkthrough 2: the blue "Dock below" area while the header is dragged over the lower part of Status & helpers.
  const head = float.locator('[data-view="timeline"] > div').first();
  const hb = (await head.boundingBox())!;
  const status = page.locator('[data-dock-id][data-view="status"]');
  const sb = (await status.boundingBox())!;
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height * 0.97, { steps: 12 }); // low in the window: the dragged header then sits below the zone's 'Dock below' label
  const zone = page.getByTestId('dock-zone');
  await expect(zone).toContainText('Dock below');
  await marked(page, body, 'v2-windows-step-dock.png', [
    { target: zone.getByText('Dock below', { exact: true }), n: 2, shape: 'box', at: 'top-left' }, // the label, not the whole blue area: a ring round the area would cross the dragged header's text
    { target: float.locator('[data-view="timeline"] > div').first(), n: 2, shape: 'box', at: 'top-right', inside: true, dx: -330 }, // in the empty middle of the header, clear of its text and the size controls and close X
  ], [float, status, zone], 4, 8);
  await page.mouse.up();
  await expect(float).toHaveCount(0);

  // Walkthrough 4: the thin bars between columns and between two windows of a column.
  const { col, row } = await bars(page);
  const colSpot = await spot(page, 'cw-e2e-spot-col', col, 120, 90, 14);
  const rowSpot = await spot(page, 'cw-e2e-spot-row', row, 120, 90, 14);
  await marked(page, body, 'v2-windows-step-resize.png', [
    { target: colSpot, n: 4, shape: 'box', at: 'top-right' },
    { target: rowSpot, n: 4, shape: 'box', at: 'top-left' },
  ], [colSpot, rowSpot, conv.locator(':scope > div').first()], 6, 12);
  await page.evaluate(() => document.querySelectorAll('#cw-e2e-spot-col, #cw-e2e-spot-row').forEach((e) => e.remove()));

  // Walkthrough 5, 6, 8, 9 and 10 (the header's buttons, v2-windows-step-header.png) are shot by win11-windows.spec.ts
  // on a test copy (CW_SHOTS=1), with the Maximize button the header has had since the Windows 11 windows.
  const nameBtn = conv.getByRole('button', { name: 'Choose what this window shows' });
  await page.mouse.move(0, 0);

  // Walkthrough 6 and 7: the name menu, with Move to. It lists every kind, then Join with, Move to and Help: taller
  // than this page, so the page is made taller for this picture (it is cut around the menu).
  const vp = page.viewportSize()!;
  await page.setViewportSize({ width: vp.width, height: Math.max(vp.height, 2100) }); // the list of every kind is long (the home edition's longest)
  await nameBtn.click();
  const menu2 = page.getByRole('menu').last();
  await expect(menu2.getByRole('menuitem', { name: 'Move to', exact: true })).toBeVisible();

  await page.mouse.move(0, 0);
  await settled(menu2);
  const nb = (await nameBtn.boundingBox())!;
  const undoOthers = await hideTemp(page.locator('[data-dock-id]:not([data-view="conversation"])'));
  await marked(page, body, 'v2-windows-step-menu.png', [
    { target: nameBtn, n: 6, shape: 'box', at: 'top-left' },
    { target: menu2.getByRole('menuitem', { name: 'Move to', exact: true }), n: 7, shape: 'box', at: 'top-right' },
  ], [nameBtn, menu2], 4, 10, (c) => { const y = Math.max(c.y, nb.y - 34); return { ...c, y, height: c.height - (y - c.y) }; }); // cut above the name button: the limit meters sit up there
  await undoOthers();
  await page.keyboard.press('Escape');
  await page.context().close();
});
