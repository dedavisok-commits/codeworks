import { test, expect } from '@playwright/test';
import { newPage as newPageVP, startTestSession, endSession, openWorksheet, resetLayout, marked, hideAlerts } from './marks-kit-a';

// Marked-up pictures of Layouts and templates for its Help walkthrough (web/src/help/topics/layouts.md).
// Crops of the menu bar's Sessions commands and the Layout popover only; no layout or template is
// saved or applied (the popover and the box are closed again). Each badge is the number of the walkthrough step it shows.
const NAME = `marks layouts ${Date.now().toString(36)}`;
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1200 });
test.setTimeout(180_000);
let tmuxName = '';

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmuxName); } finally { await page.context().close(); }
});

test('the Sessions commands, the Layout popover and Save as template', async ({ browser }) => {
  const page = await newPage(browser);
  tmuxName = (await startTestSession(page, NAME)).tmux;
  await openWorksheet(page, NAME);
  await hideAlerts(page);
  const header = page.locator('header').first();
  const layout = header.getByRole('button', { name: 'Layout', exact: true });
  const save = header.getByRole('button', { name: 'Save as template' });
  const apply = header.getByRole('button', { name: /Apply template/ });
  const startup = header.getByRole('button', { name: /Startup default/ });
  await page.mouse.move(0, 0);
  // The badges hang below the buttons (at their bottom-left corners), where there is room: inside the bar they covered the
  // button labels. The marks may therefore go under the bar, and the page under it is hidden for this picture, so the
  // crop shows the bar and its badges only.
  const root = header.locator('xpath=..');
  await page.locator('main').evaluate((el) => { (el as HTMLElement).style.visibility = 'hidden'; });
  await marked(page, root, 'v2-layouts-step-commands.png', [
    { target: layout, n: 4, shape: 'box', at: 'bottom-left' },
    { target: save, n: 6, shape: 'box', at: 'bottom-left' },
    { target: apply, n: 7, shape: 'box', at: 'bottom-left' },
    { target: startup, n: 8, shape: 'box', at: 'bottom-left' },
  ], [header.getByRole('button', { name: /Add window/ }), layout, startup], 4, 10);
  await page.locator('main').evaluate((el) => { (el as HTMLElement).style.visibility = ''; });

  // Walkthrough 4 and 5: the Layout popover with a 3 × 3 grid picked (not applied), and the reset buttons (Reset to standard layout, Classic 4 × 2).
  await layout.click();
  await page.getByTestId('wheel-columns').getByRole('option', { name: '3', exact: true }).click();
  await page.getByTestId('wheel-rows').getByRole('option', { name: '3', exact: true }).click();
  await expect(page.getByText('3 × 3 = 9 windows')).toBeVisible();
  const pop = page.locator('.fui-PopoverSurface', { has: page.getByTestId('wheel-columns') });
  await page.mouse.move(0, 0);
  await marked(page, pop, 'v2-layouts-step-picker.png', [
    { target: page.getByTestId('wheel-columns'), n: 4, shape: 'box', at: 'top-right' },
    { target: page.getByTestId('wheel-rows'), n: 4, shape: 'box', at: 'top-right' },
    { target: pop.getByText('3 × 3 = 9 windows'), n: 4, shape: 'box', at: 'top-right' },
    { target: pop.getByRole('button', { name: 'Apply 3 × 3' }), n: 4, shape: 'box', at: 'top-right' },
    { target: pop.getByRole('button', { name: 'Reset to standard layout' }), n: 5, shape: 'box', at: 'top-right' },
    { target: pop.getByRole('button', { name: 'Classic 4 × 2' }), n: 5, shape: 'box', at: 'top-right' },
  ], [pop], 4, 8);
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);

  // Walkthrough 6 (Save as template) asks for the name with the browser's own prompt box, which is not part of the page: no picture.
  await page.context().close();
});
