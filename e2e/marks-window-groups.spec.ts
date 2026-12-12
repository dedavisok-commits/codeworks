import { test, expect } from '@playwright/test';
import { apiPost, shot, clipAround, CLEAN_COPY } from './helpers';
import { newPage, resetLayout, endSession, hideAlerts, marked } from './marks-kit-a';
import { sizeFloat } from './marks-kit-b';
import { startPlainSession, openSession, classic, frame, headerOf, emptySpot, dragStart, drop, centre } from './groups-kit';

// Marked-up pictures of Window groups for its Help topic (web/src/help/topics/window-groups.md): the Add window menu's
// Window groups section, a group's tab strip, the "Add as a tab" guide while a window is dragged over another header,
// and a card of the first-run tour. Crops of single windows, the menu and the tour card of the test project only. Each
// badge is the number of the walkthrough step it shows. Run against a test copy (CW_URL), like window-groups.spec.ts.
const NAME = `marks groups ${Date.now().toString(36)}`;
const VPS = { width: 2000, height: 1500 };
test.setTimeout(180_000);
let tmux = '';

test('the group pictures: tour card, Add window menu, a group\'s tab strip, the Add as a tab guide', async ({ browser }) => {
  const page = await newPage(browser, VPS);
  try {
    await page.addInitScript(() => localStorage.removeItem('cw-no-tour')); // the tour picture needs the tour (runs on each load)
    await resetLayout(page);
    expect((await apiPost(page, '/api/settings', { tourDone: false }, 'PUT')).status).toBe(200);
    tmux = (await startPlainSession(page, NAME)).tmux;
    await page.reload();
    await openSession(page, NAME);
    await hideAlerts(page);

    // The tour card at its step about groups (the standard layout has the Inbox group, so the step points at its strip).
    const card = page.getByTestId('tour');
    await expect(card).toBeVisible({ timeout: 15_000 });
    for (let i = 0; i < 3; i++) await card.getByRole('button', { name: 'Next' }).click();
    await expect(card.getByRole('heading')).toHaveText('Several windows in one spot');
    await page.waitForTimeout(600); // the cut-out glides to its place
    await page.mouse.move(0, 0);
    await page.screenshot({ path: shot('v2-groups-tour-step.png'), clip: await clipAround([card, page.getByTestId('tour-hole')], page.locator('body')) });
    await card.getByRole('button', { name: 'Skip tour' }).click();
    await expect(card).toHaveCount(0);

    // Step 1: the Add window menu with its Window groups section.
    await page.getByRole('button', { name: /Add window/ }).click();
    const menu = page.locator('[role="menu"]').filter({ has: page.locator('[data-group="inbox"]') });
    await expect(menu).toBeVisible();
    await page.mouse.move(0, 0);
    // The menu is long (every kind of window, A to Z); the picture is its last part: the end of the list and the groups.
    const heading = menu.getByText('Window groups', { exact: true });
    // The home edition's list is taller than the screen: the menu scrolls, so show its end (the last group) first.
    await menu.locator('[data-group]').last().scrollIntoViewIfNeeded();
    const hb = (await heading.boundingBox())!;
    await marked(page, menu, 'v2-groups-step-menu.png', [
      { target: heading, shape: 'box' },
      { target: menu.locator('[data-group="inbox"]'), n: 1, shape: 'box', at: 'bottom-right', inside: true },
    ], [menu], 4, 10, (c) => {
      const top = Math.max(c.y, hb.y - 90);
      return { ...c, y: top, height: c.y + c.height - top };
    });
    await menu.locator('[data-group="inbox"]').click();

    // Steps 2, 6 and 7: the group's header is a tab strip.
    const group = page.locator('[data-spot][data-float]:has([data-tab-strip])');
    await expect(group).toBeVisible();
    // A new float is narrow; widen it so the whole strip shows, its Close this group button included. The clean edition's
    // Inbox group has five tabs (Handoff Desk and Finished work as well), so its strip needs more room.
    await sizeFloat(page, group, CLEAN_COPY ? 1180 : 760, 420);
    const lastTab = CLEAN_COPY ? 'Finished work' : 'Error inbox';
    await page.mouse.move(0, 0);
    await marked(page, group, 'v2-groups-step-tabs.png', [
      { target: group.getByTestId('group-tab').first(), n: 2, shape: 'box', at: 'bottom-left' },
      { target: group.getByRole('button', { name: `Close ${lastTab}`, exact: true }), n: 6, shape: 'box', at: 'bottom-left' }, // the last tab's: its mark would cover the end of a name before it
      { target: group.getByRole('button', { name: 'Close this group' }), n: 7, shape: 'ring', at: 'bottom-right' },
    ], [headerOf(group)], 4, 14);

    // Step 3: a window dragged over another one's header; the guide says Add as a tab.
    await classic(page);
    const to = frame(page, 'activity');
    await dragStart(page, await emptySpot(headerOf(frame(page, 'changes'))), await centre(headerOf(to)));
    const zone = page.getByTestId('dock-zone');
    await expect(zone).toContainText('Add as a tab');
    await marked(page, to, 'v2-groups-step-join.png', [
      { target: zone, n: 3, shape: 'box', at: 'bottom-left' },
    ], [to], 4, 10);
    await drop(page);
  } finally {
    await apiPost(page, '/api/settings', { tourDone: true }, 'PUT').catch(() => undefined);
    await resetLayout(page).catch(() => undefined);
    await endSession(page, tmux);
    await page.context().close();
  }
});
