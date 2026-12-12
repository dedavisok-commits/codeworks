import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { login, shot, apiPost, clipAround, helpArticleClip, hideForShot, TEST_PROJECT } from './helpers';
import { buildContent, findLinks, headings, parseHref, plainInline, shotsIn, type HelpTopic } from '../web/src/help/format.ts';

// Help on the live service, after the deploy: Help in the menu bar, its contents,
// search, a topic, a link inside Help, the Index and its letters, and the Glossary, on the big screen and at the tablet's
// size; a Help address opened in a new tab; then a window's menu › Help for this window, and the way back to the
// worksheet. What it looks for comes from the topic files in this repo, read with the same parser the page uses
// (web/src/help/format.ts), so it follows whatever the topics say.
const HELP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'src', 'help');
const topicsDir = path.join(HELP, 'topics');
const files = Object.fromEntries((fs.existsSync(topicsDir) ? fs.readdirSync(topicsDir) : []).filter((n) => n.endsWith('.md')).map((n) => [`./topics/${n}`, fs.readFileSync(path.join(topicsDir, n), 'utf8')]));
const glossaryFile = path.join(HELP, 'glossary.md');
const content = buildContent(files, fs.existsSync(glossaryFile) ? fs.readFileSync(glossaryFile, 'utf8') : null);
const NAME = `help check ${Date.now().toString(36)}`;
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';

type Size = { width: number; height: number };
async function newPage(browser: Browser, size?: Size): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, ...(size ? { viewport: size, screen: size } : {}) });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const topic = (id: string): HelpTopic => {
  const t = content.byId.get(id);
  if (!t) throw new Error(`No help topic "${id}" in web/src/help/topics (npm run help:check names what is missing)`);
  return t;
};
/** A topic without pictures, for the picture of a topic (Help's own topic when it has none): a topic's pictures are other
 * screenshots, and the pictures saved here are crops of Help itself. */
function plainTopic(): HelpTopic {
  const t = [content.byId.get('help'), ...content.topics].find((x) => x && !x.screenshots.length && !shotsIn(x.body).length);
  if (!t) throw new Error('Every help topic has pictures: none to show as the picture of a topic');
  return t;
}
/** The words of a topic's "# " heading, as the page shows them (its title when it has none). */
const h1Of = (t: HelpTopic) => headings(t.body).find((h) => h.level === 1)?.text ?? t.title;
/** The first link in a topic to another topic that exists, with the words it shows. */
function linkToTopic(t: HelpTopic): { name: string; id: string } {
  for (const l of findLinks(t.body)) {
    const to = parseHref(l.href);
    if (!l.image && to.kind === 'topic' && to.id !== t.id && !to.anchor && content.byId.has(to.id)) return { name: plainInline(l.text), id: to.id };
  }
  throw new Error(`The topic "${t.id}" links to no other topic`);
}
/** A topic with a link to a glossary term, the link's words and the term's anchor. */
function linkToTerm(): { from: HelpTopic; name: string; anchor: string } | null {
  for (const t of content.topics) {
    for (const l of findLinks(t.body)) {
      const to = parseHref(l.href);
      if (!l.image && to.kind === 'glossary' && to.anchor && content.glossary?.terms.some((g) => g.anchor === to.anchor)) return { from: t, name: plainInline(l.text), anchor: to.anchor };
    }
  }
  return null;
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT').catch(() => undefined);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

/** A target scrolled to by a jump is in view and clear of the letters that stick to the top of the Glossary and Index. */
async function clearOfLetters(page: Page, target: Locator) {
  await expect(target).toBeInViewport();
  const [box, bar] = await Promise.all([target.boundingBox(), page.getByTestId('help-article').getByRole('navigation', { name: 'Letters' }).boundingBox()]);
  expect(box!.y, 'the target is below the letters, not under them').toBeGreaterThanOrEqual(bar!.y + bar!.height - 1);
}

/** Help from the menu bar, at the config's size (null) or another (the tablet's), its screenshots named for it. */
async function menuBarHelp(browser: Browser, size: Size | null) {
  const tag = size ? '-tablet' : '';
  expect(content.topics.length, 'the build has help topics').toBeGreaterThan(0);
  const page = await newPage(browser, size ?? undefined);
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  const help = page.getByTestId('help');
  await expect(help).toBeVisible({ timeout: 20_000 });
  const article = page.getByTestId('help-article');
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);

  // The contents: Start here, Windows, Features; open Start here from them.
  for (const g of content.groups) await expect(help.getByRole('group', { name: g.label })).toBeVisible();
  const start = topic('start');
  await help.getByRole('group', { name: 'Start here' }).getByRole('button', { name: start.title, exact: true }).click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'start');
  await expect(article.getByRole('heading', { level: 1 }).first()).toBeVisible();
  expect(await sideways(), 'nothing scrolls sideways').toBe(false);
  // The picture: a topic without pictures (Start here shows other screenshots), the part of it on screen.
  const plain = plainTopic();
  await help.getByTestId('help-contents').getByRole('button', { name: plain.title, exact: true }).first().click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', plain.id);
  await page.screenshot({ path: shot(`v2-help-topic${tag}.png`), clip: await helpArticleClip(page) });

  // Search: a window's title finds its topic first; Enter opens it.
  const preview = topic('preview');
  const box = help.getByRole('searchbox', { name: 'Search help' });
  await box.fill(preview.title);
  await expect(help.getByTestId('help-hit').first()).toContainText(preview.title);
  await help.getByRole('navigation', { name: 'Help contents' }).screenshot({ path: shot(`v2-help-search${tag}.png`) }); // the search box and its results
  await box.press('Enter');
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'preview');
  await box.press('Escape');
  await expect(help.getByTestId('help-contents')).toBeVisible();

  // A link inside the topic moves within Help; Back returns.
  const link = linkToTopic(preview);
  await article.getByRole('link', { name: link.name, exact: true }).first().click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', link.id);
  await help.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'preview');

  // The Index: the topic's title is there, and leads to it.
  await help.getByRole('button', { name: 'Index', exact: true }).click();
  await expect(page.getByTestId('help-index')).toBeVisible();
  const entry = page.getByTestId('help-index-entry').filter({ hasText: preview.title }).first();
  await expect(entry).toBeVisible();
  await page.screenshot({ path: shot(`v2-help-index${tag}.png`), clip: await helpArticleClip(page) });
  // A letter jumps to its words, clear of the letters (they wrap to two rows when narrow), and again when clicked
  // again after scrolling back up.
  const letter = (content.index.find((l) => l.letter >= 'M' && l.letter !== '#') ?? content.index[content.index.length - 1]).letter;
  const heading = page.locator(`#help-a-letter-${letter === '#' ? 'other' : letter.toLowerCase()}`);
  for (let i = 0; i < 2; i++) {
    await article.evaluate((el) => { el.parentElement!.scrollTop = 0; });
    await article.getByRole('navigation', { name: 'Letters' }).getByRole('button', { name: letter, exact: true }).click();
    await clearOfLetters(page, heading);
  }
  expect(await sideways(), 'nothing scrolls sideways').toBe(false);
  await entry.getByRole('link', { name: preview.title, exact: true }).first().click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'preview');

  // The Glossary: every term; a topic's link to a term opens the Glossary at it.
  await help.getByRole('button', { name: 'Glossary', exact: true }).click();
  const glossary = page.getByTestId('help-glossary');
  await expect(glossary).toBeVisible();
  const terms = content.glossary?.terms ?? [];
  expect(terms.length, 'the glossary has terms').toBeGreaterThan(0);
  await expect(glossary.getByRole('heading', { level: 2 })).toHaveCount(terms.length);
  await page.screenshot({ path: shot(`v2-help-glossary${tag}.png`), clip: await helpArticleClip(page) });
  const toTerm = linkToTerm();
  if (toTerm) {
    await help.getByRole('searchbox', { name: 'Search help' }).fill(toTerm.from.title);
    await help.getByTestId('help-hit').filter({ hasText: toTerm.from.title }).first().click();
    await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', toTerm.from.id);
    await article.getByRole('link', { name: toTerm.name, exact: true }).first().click();
    await expect(glossary).toBeVisible();
    await clearOfLetters(page, page.locator(`#help-a-${toTerm.anchor}`));
    // Back returns to the topic the link was in.
    await help.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', toTerm.from.id);
    await help.getByRole('button', { name: 'Glossary', exact: true }).click();
    await expect(glossary).toBeVisible();
  }

  // Help remembers the last topic: opening it again from the menu bar shows that one (the Glossary, just now).
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(help).toBeHidden();
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await expect(glossary).toBeVisible();
  await page.context().close();
}

test('Help in the menu bar: the contents, a topic, search, a link, the Index and the Glossary', ({ browser }) => menuBarHelp(browser, null));
// Once more as the tablet held sideways.
test('Help in the menu bar, at the tablet\'s 1480×924', ({ browser }) => menuBarHelp(browser, { width: 1480, height: 924 }));

test('a Help link opened in a new tab opens Help at that place', async ({ browser }) => {
  const page = await newPage(browser);
  const preview = topic('preview');
  // A new tab in the same browser (signed in), as the browser's "Open link in new tab" makes.
  const tab = await page.context().newPage();
  await tab.goto('/#help/preview');
  await expect(tab.getByTestId('help-topic')).toHaveAttribute('data-topic', 'preview', { timeout: 20_000 });
  await expect(tab.getByTestId('help-article').getByRole('heading', { level: 1 }).first()).toHaveText(h1Of(preview));
  expect(new URL(tab.url()).hash, 'the address is tidied').toBe('');
  await page.context().close();
});

test('a window\'s menu › Help for this window opens Help at that window\'s topic; Back to your windows returns', async ({ browser }) => {
  const page = await newPage(browser);
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();

  const preview = topic('preview');
  await page.locator('[data-dock-id][data-view="preview"]').getByRole('button', { name: 'Choose what this window shows' }).click();
  const item = page.getByRole('menuitem', { name: 'Help for this window' });
  await expect(item).toBeVisible();
  // The picture: the Preview window's header and its open menu. Its body is hidden (its port and site lists name every
  // project on the box); the menu may reach down over the test project's Files window.
  const previewWin = page.locator('[data-dock-id][data-view="preview"]');
  await hideForShot(previewWin.locator(':scope > div').nth(1));
  // The menu fades in: a picture taken at once shows the window below through it. Wait until it is fully drawn.
  const menu = page.getByRole('menu').filter({ has: item });
  await expect.poll(() => menu.evaluate((el) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; })).toBe(1);
  await page.screenshot({ path: shot('v2-help-window-menu.png'), animations: 'disabled', clip: await clipAround([previewWin.locator(':scope > div').first(), menu]) });
  await item.click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'preview');
  await expect(page.getByTestId('help-article').getByRole('heading', { level: 1 }).first()).toHaveText(h1Of(preview));
  // The picture: Back to your windows and the window's topic, as far as it is on screen (its pictures hidden).
  const article = await helpArticleClip(page);
  const back = await clipAround([page.getByRole('button', { name: 'Back to your windows' })]);
  const left = Math.min(article.x, back.x), top = Math.min(article.y, back.y);
  await page.screenshot({ path: shot('v2-help-for-window.png'), clip: { x: left, y: top, width: Math.max(article.x + article.width, back.x + back.width) - left, height: Math.max(article.y + article.height, back.y + back.height) - top } });
  await page.getByRole('button', { name: 'Back to your windows' }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible();
  await expect(page.locator('[data-dock-id][data-view="preview"]')).toBeVisible();

  // Another kind of window: its own topic.
  const conversation = topic('conversation');
  await page.locator('[data-dock-id][data-view="conversation"]').getByRole('button', { name: 'Choose what this window shows' }).click();
  await page.getByRole('menuitem', { name: 'Help for this window' }).click();
  await expect(page.getByTestId('help-topic')).toHaveAttribute('data-topic', 'conversation');
  await expect(page.getByTestId('help-article').getByRole('heading', { level: 1 }).first()).toHaveText(h1Of(conversation));
  await page.context().close();
});
