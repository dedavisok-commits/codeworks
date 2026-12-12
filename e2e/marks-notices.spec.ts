import { test, expect } from '@playwright/test';
import { marked, over, overOff } from './marks-kit-a';
import { cleanPage, freshSetup, skipUnlessClean, throughPassword } from './marks-clean-kit';

// Marked-up pictures of the Third-party notices Help topic (web/src/help/topics/notices.md). The topic is the same in both
// editions and its text is made from the packages CodeWorks ships; the pictures are taken against a TEST COPY of the clean
// package behind a pretend Cloudflare Access team (marks-clean-kit.ts says how to start one and which CW_ variables to set),
// because the clean edition is the one that ships to other people. Setup is walked first (no pictures, made-up values),
// then Help is opened at its own address, /#help/notices. Pictures are crops of the Help text, never whole pages. Each badge
// is the number of the walkthrough step it shows: 1 is the table under "What ships", 3 is the link to the full notices (the
// plain-text file at /third-party-notices.txt, which this spec also fetches and checks).
skipUnlessClean();
test.setTimeout(120_000);

test('the pictures: the What ships table and the link to the full notices', async ({ browser }) => {
  freshSetup();
  const page = await cleanPage(browser, { width: 1600, height: 1100 });
  await throughPassword(page);
  await page.getByRole('button', { name: /Do this later/ }).click();
  await page.getByLabel('First name').fill('Sam');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByRole('button', { name: /New session/ }).first()).toBeVisible({ timeout: 20_000 });

  // The address is read when the page loads (win/nav.ts), as when a Help link opens in a new tab: so load it afresh.
  await page.goto('/#help/notices');
  await page.reload();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'notices', { timeout: 20_000 });
  const article = page.getByTestId('help-article');
  await expect(article.getByRole('heading', { level: 1, name: 'Third-party notices' })).toBeVisible();

  // Step 3: the link to the full notices, in the Walkthrough. It must be the plain-text file, opened in a new tab.
  const walk = article.getByRole('heading', { name: 'Walkthrough', exact: true });
  const link = article.getByRole('link', { name: 'the full notices' });
  await expect(link).toHaveAttribute('href', '/third-party-notices.txt');
  await walk.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(link).toBeVisible();
  await page.mouse.move(0, 0);
  await marked(page, article, 'v2-notices-step-link.png', [
    { target: link, n: 3, shape: 'box', at: 'top-right', dx: 90 }, // clear of the line above, which ends before it
  ], [walk, link], 3, 24); // pad 3: wider covers the last letter of "open" before the link, narrower the link's own first letter

  // Step 1: the table under "What ships": its header row and the first rows (the whole table is hundreds of rows long).
  const ships = article.getByRole('heading', { name: 'What ships', exact: true });
  const table = article.locator('table').last();
  await expect(table.locator('thead th')).toHaveText(['Part', 'Version', 'Licence', 'Used in']);
  await ships.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(table.locator('tbody tr').nth(6)).toBeVisible();
  await page.mouse.move(0, 0);
  const rows = [table.locator('thead'), ...[0, 1, 2, 3, 4, 5].map((i) => table.locator('tbody tr').nth(i))];
  const box = await over(page, rows, 'e2e-notices-rows', { grow: 4 });
  try {
    await marked(page, article, 'v2-notices-step-list.png', [
      { target: box, n: 1, shape: 'box', at: 'top-right' },
    ], [ships, box], 4, 12);
  } finally { await overOff(page); }

  // The full notices the link opens: a plain-text file served by the copy.
  const r = await page.request.get('/third-party-notices.txt');
  expect(r.status()).toBe(200);
  expect(await r.text()).toMatch(/^THIRD-PARTY NOTICES FOR CODEWORKS/);
  await page.context().close();
});
