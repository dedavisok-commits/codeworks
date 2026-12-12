import { test, expect } from '@playwright/test';
import { newPage as newPageVP, marked, over, overOff } from './marks-kit-a';

// A marked-up picture of the Keyboard shortcuts sheet for its Help walkthrough (web/src/help/topics/shortcuts.md): the sheet opened with ? over Home (the sheet itself is the only part cropped), its rows for N, G then A and
// G then , (step 2 and 3), Esc (step 4) and the groups for the message box (5) and the terminal (6). Step 1 is the sheet.
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1300 });
test.setTimeout(90_000);

test('the cheat sheet', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.locator('body').click({ position: { x: 5, y: 700 } }); // an empty edge: nothing is typed into
  await page.keyboard.press('?');
  const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(sheet).toBeVisible();
  await page.mouse.move(0, 0);
  const key = (k: string) => sheet.locator('kbd', { hasText: new RegExp(`^${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
  const group = (t: RegExp) => sheet.locator('section', { has: page.getByRole('heading', { name: t }) });
  const desc = (k: string) => key(k).locator('xpath=following-sibling::span[1]');
  // The rows of the first group are spaced a little wider for this picture (the same rows and words), so a badge fits inside
  // its own row's box instead of reaching into the next row.
  await sheet.locator('section').first().locator('div[style*="grid"]').first().evaluate((el) => { (el as HTMLElement).style.rowGap = '15px'; });
  // One box per row, from its key across to the right edge, and its badge inside the box at the right end, where no text
  // is: a badge sits on its own row, never over the words of the one above or below. The two groups are boxed whole, their badges inside.
  const rowBox = async (k: string, id: string) => over(page, [key(k), desc(k)], id);
  const rN = await rowBox('N', 'cw-e2e-row-n');
  const rA = await rowBox('G then A', 'cw-e2e-row-a');
  const rS = await rowBox('G then ,', 'cw-e2e-row-s');
  const rE = await rowBox('Esc', 'cw-e2e-row-e');
  await marked(page, sheet, 'v2-shortcuts-step-sheet.png', [
    { target: rN, n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: rA, n: 3, shape: 'box', at: 'top-right', inside: true },
    { target: rS, n: 3, shape: 'box', at: 'top-right', inside: true },
    { target: rE, n: 4, shape: 'box', at: 'top-right', inside: true },
    { target: group(/^Prompt panel/), n: 5, shape: 'box', at: 'bottom-right', inside: true },
    { target: group(/^Terminal/), n: 6, shape: 'box', at: 'bottom-right', inside: true },
  ], [sheet], 1, 4);
  await overOff(page);
  await page.keyboard.press('Escape');
  await page.context().close();
});
