import { test, expect } from '@playwright/test';
import { newPage as newPageVP, startTestSession, endSession, openWorksheet, homeRow, resetLayout, marked, hideAlerts } from './marks-kit-a';

// Marked-up pictures of Sessions and worksheet tabs for its Help walkthrough (web/src/help/topics/sessions.md). Two haiku sessions in the test project, both opened in this browser: crops of the tab bar at the bottom (this
// browser's own tabs, so only the two test sessions), of a tab's status line, and of the menu bar's Sessions commands.
// Each badge is the number of the walkthrough step it shows. A flashing tab (step 4) needs Claude to be waiting on an answer:
// the second session is asked (a real question card, its AskUserQuestion tool) with the first one's tab in front, and its tab
// then flashes. A picture can catch the flash at its dark moment, so the tab's flash is held at its bright (yellow) moment.
const RUN = Date.now().toString(36);
const A = `marks sessions a ${RUN}`;
const B = `marks sessions b ${RUN}`;
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1200 });
test.setTimeout(240_000);
const started: string[] = [];

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); for (const t of started) await endSession(page, t); } finally { await page.context().close(); }
});

test('tabs, rename, the status line, and the Sessions commands', async ({ browser }) => {
  const page = await newPage(browser);
  started.push((await startTestSession(page, A)).tmux);
  started.push((await startTestSession(page, B)).tmux);
  await openWorksheet(page, A);
  const rowB = await homeRow(page, B);
  await rowB.getByRole('button', { name: 'Open', exact: true }).click();
  const tabs = page.getByTestId('sheet-tab');
  await expect(tabs).toHaveCount(2, { timeout: 20_000 });
  await hideAlerts(page);
  const tabA = tabs.filter({ hasText: A });
  const tabB = tabs.filter({ hasText: B });
  const plus = page.getByRole('button', { name: 'Open another session' });
  const bar = plus.locator('xpath=..');
  await tabA.click();
  await page.mouse.move(0, 0);

  // Walkthrough 1 to 3 and 7: a tab for each session, click to switch, + for another.
  await marked(page, bar, 'v2-sessions-step-tabs.png', [
    { target: tabA, n: 2, shape: 'box', at: 'top-left' },
    { target: tabB, n: 3, shape: 'box', at: 'top-left' },
    { target: plus, n: 7, shape: 'box', at: 'top-right' },
  ], [tabA, tabB, plus], 4, 14, (c) => ({ ...c, y: c.y - 10, height: c.height + 10 }));

  // Walkthrough 5: double-click a tab to rename it.
  await tabB.dblclick();
  const input = bar.getByRole('textbox');
  await expect(input).toBeVisible();
  await page.mouse.move(0, 0);
  await marked(page, bar, 'v2-sessions-step-rename.png', [
    { target: input, n: 5, shape: 'box', at: 'top-right' },
  ], [tabA, input, plus], 4, 14, (c) => ({ ...c, y: c.y - 10, height: c.height + 10 }));
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);

  // Walkthrough 6 (pointing at a tab shows its status line) has no picture: with the tab bar at the bottom of the window, the
  // tooltip is placed below the screen's edge (y 1248 in a 1200 px tall window) in this browser, so it never shows.

  // Walkthrough 4 and 5: Allow, Deny and Stop Claude, and Rename tab, on the Sessions bar.
  await page.mouse.move(0, 0);
  const header = page.locator('header').first();
  const rename = header.getByRole('button', { name: 'Rename tab' });
  const allow = header.getByRole('button', { name: 'Allow', exact: true });
  const deny = header.getByRole('button', { name: 'Deny', exact: true });
  const stop = header.getByRole('button', { name: 'Stop Claude' });
  await marked(page, header, 'v2-sessions-step-commands.png', [
    { target: rename, n: 5, shape: 'box', at: 'top-left' },
    { target: allow, n: 4, shape: 'box', at: 'top-left' },
    { target: deny, shape: 'box' },
    { target: stop, shape: 'box' },
  ], [rename, stop], 4, 10, (c) => ({ ...c, height: Math.min(c.height, 56) }));

  // Walkthrough 4: B asks a question while A's tab is in front, and B's tab flashes (black flashing yellow).
  await tabB.click();
  const conv = page.locator('[data-win-id][data-view="conversation"]');
  await expect(conv).toBeVisible({ timeout: 20_000 });
  await conv.locator('textarea').fill('Use the AskUserQuestion tool exactly once to ask me "Which size?" with the two options "Small" and "Large". Do nothing else.');
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conv.getByText('Which size?').first()).toBeVisible({ timeout: 150_000 });
  await tabA.click();
  await expect(tabB).toHaveClass(/cw-tab-needs/, { timeout: 30_000 });
  await expect(tabA).not.toHaveClass(/cw-tab-needs/);
  await tabB.evaluate((el) => { for (const a of el.getAnimations()) { a.pause(); a.currentTime = 600; } }); // held at its yellow moment
  await page.mouse.move(0, 0);
  await marked(page, bar, 'v2-sessions-step-needs.png', [
    { target: tabB, n: 4, shape: 'box', at: 'top-right' },
  ], [tabA, tabB, plus], 4, 14, (c) => ({ ...c, y: c.y - 10, height: c.height + 10 }));
  await page.context().close();
});
