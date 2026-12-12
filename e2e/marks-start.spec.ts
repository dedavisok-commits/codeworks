import { test, expect } from '@playwright/test';
import { newPage as newPageVP, startTestSession, endSession, openWorksheet, resetLayout, marked, hideAlerts } from './marks-kit-a';

// Marked-up pictures for "Start here" (web/src/help/topics/start.md): a few of the walkthrough's steps
// that point at one control. Crops of the menu bar's Home commands, the Conversation window of a haiku test session, the
// tab bar (this browser's own tab, the test session's) and the Sessions commands. Home's own cards list every project and
// session on the box, so the Home page itself has no picture here (its pictures are in the Home topic: single cards with
// only the test project's rows); the Needs you alert (step 6) names real sessions: no picture. Each badge is the number of
// the walkthrough step it shows.
const NAME = `marks start ${Date.now().toString(36)}`;
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1200 });
test.setTimeout(180_000);
let tmuxName = '';

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmuxName); } finally { await page.context().close(); }
});

test('Home commands, the composer, the tab bar and the Sessions commands', async ({ browser }) => {
  const page = await newPage(browser);
  tmuxName = (await startTestSession(page, NAME)).tmux;
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await hideAlerts(page);
  const header = page.locator('header').first();
  const ribbon = header.locator('[role="toolbar"]');
  // The second group holds a button for each running session (real names): hidden.
  await ribbon.locator(':scope > [role="group"]').nth(1).evaluate((el) => { (el as HTMLElement).style.visibility = 'hidden'; });
  const newSession = ribbon.getByRole('button', { name: 'New session' });
  const cont = ribbon.getByRole('button', { name: 'Continue last' });
  const refresh = ribbon.getByRole('button', { name: 'Refresh', exact: true });
  await page.mouse.move(0, 0);
  const g1 = ribbon.locator(':scope > [role="group"]').first();
  await marked(page, header, 'v2-start-step-home.png', [
    { target: newSession, n: 4, shape: 'box', at: 'top-left' },
    { target: cont, n: 3, shape: 'box', at: 'top-left' },
    { target: refresh, shape: 'box' },
  ], [g1], 4, 8, (c) => ({ ...c, height: Math.min(c.height, 56) }));

  const conv = await openWorksheet(page, NAME);
  await hideAlerts(page);

  // Walkthrough 5, 9 and 12: the message box, Upload, and the Context meter and Handoff.
  await expect(conv.getByText('Loading the conversation')).toHaveCount(0, { timeout: 30_000 });
  await page.mouse.move(0, 0);
  const box = conv.locator('textarea');
  await marked(page, conv, 'v2-start-step-composer.png', [
    { target: conv.getByTestId('context-meter'), n: 12, shape: 'box', at: 'bottom-right' },
    { target: box, n: 5, shape: 'box', at: 'bottom-left', inside: true },
    { target: conv.getByRole('button', { name: /^Upload$/ }), n: 9, shape: 'box', at: 'top-left' },
    { target: conv.getByRole('button', { name: /^Handoff$/ }), n: 12, shape: 'box', at: 'top-right' },
  ], [conv.getByTestId('context-meter'), box, conv.getByRole('button', { name: /^Mode:/ }).first()], 4, 14);

  // Walkthrough 10: a tab for each open session, and + for another.
  const tab = page.getByTestId('sheet-tab').filter({ hasText: NAME });
  const plus = page.getByRole('button', { name: 'Open another session' });
  const bar = plus.locator('xpath=..');
  await marked(page, bar, 'v2-start-step-tabs.png', [
    { target: tab, n: 10, shape: 'box', at: 'top-left' },
    { target: plus, n: 10, shape: 'box', at: 'top-right' },
  ], [tab, plus], 4, 14, (c) => ({ ...c, y: c.y - 10, height: c.height + 10 }));

  // Walkthrough 11: Add window, Layout and Add screen on the Sessions page.
  const add = header.getByRole('button', { name: /Add window/ });
  const layout = header.getByRole('button', { name: 'Layout', exact: true });
  const screen = header.getByTestId('add-screen');
  await expect(add).toBeVisible();
  await marked(page, header, 'v2-start-step-room.png', [
    { target: add, n: 11, shape: 'box', at: 'top-left' },
    { target: layout, n: 11, shape: 'box', at: 'top-left' },
    { target: screen, n: 11, shape: 'box', at: 'top-left' },
  ], [add, layout, screen], 4, 10, (c) => ({ ...c, height: Math.min(c.height, 56) }));
  await page.context().close();
});
