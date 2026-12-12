import { test, expect, type Locator, type Page } from '@playwright/test';
import { hideForShot, CLEAN_COPY } from './helpers';
import { newPage as newPageVP, marked, hideAlerts, over, overOff } from './marks-kit-a';

// Marked-up pictures of Settings for its Help walkthrough (web/src/help/topics/settings.md). Nothing is
// changed or saved: the cards are only marked and the Add box form is opened and left. Pictures are crops of one card (or of
// the menu bar's Settings commands), the parts that hold personal text (the snippets' own text, a box list) hidden. Each
// badge is the number of the walkthrough step it shows.
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1300 });
test.setTimeout(120_000);

const card = (page: Page, title: string): Locator => page.locator('section', { has: page.getByRole('heading', { name: title }) });

test('the Settings cards', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await hideAlerts(page);
  const header = page.locator('header').first();
  await expect(card(page, 'Appearance and terminal')).toBeVisible({ timeout: 20_000 });
  await page.mouse.move(0, 0);

  // Walkthrough 1 and 2: Light and Dark, Bigger, Smaller and Automatic in the menu bar.
  const b = (n: string | RegExp) => header.getByRole('button', { name: n });
  // Each pair is boxed as one part (an invisible box over its buttons), so a badge sits beside the pair and never on a neighbour.
  const theme = await over(page, [b('Light'), b('Dark')], 'cw-e2e-theme', { grow: 2 });
  const size = await over(page, [b(/^Bigger/), b('Smaller'), b('Automatic')], 'cw-e2e-size', { grow: 2 });
  await marked(page, header, 'v2-settings-step-bar.png', [
    { target: theme, n: 1, shape: 'box', at: 'top-right' },
    { target: size, n: 2, shape: 'box', at: 'top-left' },
  ], [b(/^Bigger/), b('Dark')], 4, 10, (c) => ({ ...c, height: Math.min(c.height, 56) }));
  await overOff(page);

  // Walkthrough 1, 3 and 4: the theme, New sessions start with, Browser notifications and Request permission.
  const ap = card(page, 'Appearance and terminal');
  const row = (label: string) => ap.getByText(label, { exact: true }).locator('xpath=..');
  await marked(page, ap, 'v2-settings-step-appearance.png', [
    { target: ap.getByRole('button', { name: 'Light', exact: true }).locator('xpath=..'), n: 1, shape: 'box', at: 'top-right' },
    { target: ap.getByLabel('Default model').locator('xpath=..'), n: 3, shape: 'box', at: 'top-right' },
    { target: row('Browser notifications'), n: 4, shape: 'box', at: 'top-right' },
    { target: ap.getByRole('button', { name: 'Request permission' }), n: 4, shape: 'box', at: 'top-right' },
  ], [ap.getByRole('heading', { name: 'Appearance and terminal' }), row('Notification permission')], 4, 12);

  // Walkthrough 5 and 6: Claude Code hooks Status and Install (Reinstall once installed), and Install guard.
  const hk = card(page, 'Claude Code hooks');
  await hk.scrollIntoViewIfNeeded();
  const status = hk.getByText('Status', { exact: true }).first().locator('xpath=..');
  await marked(page, hk, 'v2-settings-step-hooks.png', [
    { target: status, n: 5, shape: 'box', at: 'top-right' },
    { target: hk.getByRole('button', { name: /^(Install|Reinstall)$/ }), n: 5, shape: 'box', at: 'top-right' },
    { target: hk.getByRole('button', { name: /^Install guard$/ }), n: 6, shape: 'box', at: 'top-right' },
  ], [status, hk.getByRole('button', { name: /^Remove guard$/ })], 4, 14);

  // Walkthrough 7: Project roots: the box, Add, Save roots.
  const pr = card(page, 'Project roots');
  await pr.scrollIntoViewIfNeeded();
  await marked(page, pr, 'v2-settings-step-roots.png', [
    { target: pr.getByLabel('New project root'), n: 7, shape: 'box', at: 'top-right' },
    { target: pr.getByRole('button', { name: 'Add', exact: true }), n: 7, shape: 'box', at: 'top-right' },
    { target: pr.getByRole('button', { name: 'Save roots' }), n: 7, shape: 'box', at: 'top-right' },
  ], [pr.getByRole('heading', { name: 'Project roots' }), pr.getByRole('button', { name: 'Save roots' })], 4, 14);

  // Walkthrough 8: Other boxes: Add box opens the form (left unsaved), Add to list, Save boxes. Home only: the clean edition
  // has no other boxes.
  if (!CLEAN_COPY) {
    const ob = card(page, 'Other boxes');
    await ob.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await marked(page, ob, 'v2-settings-step-boxes.png', [
      { target: ob.getByRole('button', { name: 'Add box' }), n: 8, shape: 'box', at: 'top-right' },
      { target: ob.getByRole('button', { name: 'Save boxes' }), n: 8, shape: 'box', at: 'top-right' },
    ], [ob.getByRole('heading', { name: 'Other boxes' }), ob.getByRole('button', { name: 'Save boxes' })], 4, 14);
    await ob.getByRole('button', { name: 'Add box' }).click();
    const addToList = ob.getByRole('button', { name: 'Add to list' });
    await expect(addToList).toBeVisible();
    await page.mouse.move(0, 0);
    await marked(page, ob, 'v2-settings-step-boxform.png', [
      { target: ob.getByText('Name shown in CodeWorks', { exact: true }), n: 8, shape: 'box', at: 'top-right' },
      { target: addToList, n: 8, shape: 'box', at: 'top-right' },
      { target: ob.getByRole('button', { name: 'Save boxes' }), n: 8, shape: 'box', at: 'top-right' },
    ], [ob.getByRole('heading', { name: 'Other boxes' }), ob.getByRole('button', { name: 'Save boxes' })], 4, 14);
  }

  // Walkthrough 9: Snippets: the add form; the existing snippets' text is hidden.
  const sn = card(page, 'Snippets');
  await sn.scrollIntoViewIfNeeded();
  await hideForShot(sn.getByLabel('Snippet text'));
  await hideForShot(sn.locator('input[type="text"]:not([aria-label])'));
  await hideForShot(sn.getByRole('button', { name: /^Delete snippet/ }));
  await marked(page, sn, 'v2-settings-step-snippets.png', [
    { target: sn.getByLabel('New snippet name'), n: 9, shape: 'box', at: 'top-right' },
    { target: sn.getByLabel('New snippet text'), n: 9, shape: 'box', at: 'top-right' },
    { target: sn.getByRole('button', { name: 'Add', exact: true }), n: 9, shape: 'box', at: 'top-right' },
  ], [sn.getByRole('heading', { name: 'Snippets' }), sn.getByLabel('New snippet name'), sn.getByRole('button', { name: 'Add', exact: true })], 4, 14);

  // Walkthrough 10: Change password (the boxes stay empty).
  const pw = card(page, 'Change password');
  await pw.scrollIntoViewIfNeeded();
  await marked(page, pw, 'v2-settings-step-password.png', [
    { target: pw.getByLabel('Current password'), n: 10, shape: 'box', at: 'top-right' },
    { target: pw.getByLabel('New password', { exact: true }), n: 10, shape: 'box', at: 'top-right' },
    { target: pw.getByRole('button', { name: 'Change password' }), n: 10, shape: 'box', at: 'top-right' },
  ], [pw.getByRole('heading', { name: 'Change password' }), pw.getByRole('button', { name: 'Change password' })], 4, 14);
  await page.context().close();
});
