import { test, expect, type Locator } from '@playwright/test';
import { hideForShot, offLimitsPattern } from './helpers';
import { newPage as newPageVP, startTestSession, endSession, openWorksheet, resetLayout, marked, hideAlerts } from './marks-kit-a';

// Marked-up pictures of Help for its Help walkthrough (web/src/help/topics/help.md). Pictures are crops of
// Help's own left side and of the Help topic's text (the Help topic, which this spec chose for its short, known text), of the
// "Help for this window" menu, and of a picture shown full size. Help's text is documentation, but each crop's text is
// checked at run time against the off-limits places (read from their private list at run time, so this file never writes
// them out) and the test fails rather than save a picture that names one. Each badge is the number of the
// walkthrough step it shows.
const NAME = `marks help ${Date.now().toString(36)}`;
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1500 });
const OFF = offLimitsPattern();
test.setTimeout(180_000);
let tmuxName = '';

async function clean(...ls: Locator[]) { for (const l of ls) expect((await l.innerText()).match(OFF), 'a crop names an off-limits place').toBeNull(); }

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmuxName); } finally { await page.context().close(); }
});

test('the contents, search, a link and Back, a picture, and Help for this window', async ({ browser }) => {
  const page = await newPage(browser);
  tmuxName = (await startTestSession(page, NAME)).tmux;
  const conv = await openWorksheet(page, NAME);
  await hideAlerts(page);

  // Walkthrough 8: a window's name menu › Help for this window.
  const win = page.locator('[data-dock-id][data-view="conversation"]');
  const nameBtn = win.getByRole('button', { name: 'Choose what this window shows' });
  await nameBtn.click();
  const item = page.getByRole('menuitem', { name: 'Help for this window' });
  await expect(item).toBeVisible();
  const menu = page.getByRole('menu').filter({ has: item });
  await expect.poll(() => menu.evaluate((el) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; })).toBe(1);
  await page.mouse.move(0, 0);
  await marked(page, page.locator('html'), 'v2-help-step-window.png', [
    { target: item, n: 8, shape: 'box', at: 'top-right' },
  ], [nameBtn, menu], 4, 12);
  await item.click();
  const help = page.getByTestId('help');
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'conversation', { timeout: 20_000 });
  const back = page.getByRole('button', { name: 'Back to your windows' });
  await expect(back).toBeVisible();
  const article = page.getByTestId('help-article');

  // Walkthrough 9: a picture in the topic, clicked, shown full size (its ✕).
  const pic = article.getByRole('button', { name: /\(show full size\)$/ }).first();
  await pic.scrollIntoViewIfNeeded();
  await pic.click();
  const dlg = page.getByRole('dialog').last();
  await expect(dlg).toBeVisible();
  await expect.poll(() => dlg.evaluate((el) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; })).toBe(1);
  await page.mouse.move(0, 0);
  await marked(page, dlg, 'v2-help-step-picture.png', [
    { target: dlg.getByRole('button', { name: 'Close', exact: true }), n: 9, shape: 'box', at: 'top-left' },
  ], [dlg.getByRole('button', { name: 'Close', exact: true }), dlg.locator('img').first()], 4, 12);
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);

  // Walkthrough 1 to 3 and 6, 7: Help's left side: the groups, the search box, Glossary and Index.
  await help.getByTestId('help-contents').getByRole('button', { name: 'Help', exact: true }).first().click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'help');
  const side = help.getByRole('navigation', { name: 'Help contents' });
  const box = help.getByRole('searchbox', { name: 'Search help' });
  await help.getByTestId('help-list').evaluate((el) => { el.scrollTop = 0; });
  await page.mouse.move(0, 0);
  await clean(side);
  await marked(page, side, 'v2-help-step-contents.png', [
    { target: box, n: 3, shape: 'box', at: 'top-right' },
    { target: help.getByRole('button', { name: 'Glossary', exact: true }), n: 6, shape: 'box', at: 'bottom-left' },
    { target: help.getByRole('button', { name: 'Index', exact: true }), n: 7, shape: 'box', at: 'bottom-right' },
    { target: help.getByRole('group', { name: 'Start here' }), n: 1, shape: 'box', at: 'top-right' },
  ], [side.locator(':scope > *').first()], 4, 10);

  // Walkthrough 3: a search turns the list into results.
  await box.fill('notes');
  await expect(help.getByTestId('help-hit').first()).toBeVisible();
  await page.mouse.move(0, 0);
  const results = help.getByTestId('help-results');
  await clean(results);
  await marked(page, side, 'v2-help-step-search.png', [
    { target: box, n: 3, shape: 'box', at: 'top-right' },
    { target: help.getByTestId('help-hit').first(), n: 3, shape: 'box', at: 'top-right' },
  ], [box, help.getByTestId('help-hit').first()], 4, 14);
  await box.press('Escape');

  // Walkthrough 4 and 5: a link inside a topic, then Back after following it. Windows in a worksheet opens with the same
  // words in both editions (Start here does not: its addresses are each edition's own).
  await help.getByTestId('help-contents').getByRole('button', { name: 'Windows in a worksheet', exact: true }).first().click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'windows');
  const link = article.getByRole('link', { name: 'Sessions and worksheet tabs', exact: true }).first();
  const backBtn = help.getByRole('button', { name: 'Back', exact: true });
  await article.evaluate((el) => { el.parentElement!.scrollTop = 0; });
  await expect(link).toBeVisible();
  await page.mouse.move(0, 0);
  await clean(article);
  await marked(page, help, 'v2-help-step-link.png', [
    { target: link, n: 4, shape: 'box', at: 'top-right' },
  ], [link, article.getByRole('heading', { level: 1 }).first()], 4, 40);
  await link.click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'sessions');
  await expect(backBtn).toBeEnabled();
  await page.mouse.move(0, 0);
  await clean(article);
  await marked(page, help, 'v2-help-step-back.png', [
    { target: backBtn, n: 5, shape: 'box', at: 'top-right' },
  ], [backBtn, article.getByRole('heading', { level: 1 }).first()], 4, 12);
  void hideForShot;
  await page.context().close();
});
