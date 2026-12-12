import { test, expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { shot, apiPost, clipAround, hideForShot, TEST_PROJECT } from './helpers';
import { RUN, newPage, startSession, endSession, openWorksheet, win, type TestSession } from './marks-kit';

// Pictures (and checks) for the Help of the 2026-10-18 ideas: the Add window list in A-to-Z order, the Claude accounts card
// in Settings, the Handoff button's two choices, Restore points, and Continue last's account menu. Against the live service,
// in a haiku session of its own in the test project. Every picture is a crop of one window, card or menu with the part
// being talked about outlined in magenta (#ff00ff, as in v2-hide-labels.spec.ts); no e-mail address is ever on screen (the
// accounts card is checked for an "@"), and nothing is signed in, renamed, handed off or restored.
const NAME = `oct18 ideas ${RUN}`;
const MARK = '3px solid #ff00ff';
const RP_DIR = path.join(TEST_PROJECT, 'e2e-restore-demo');
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;
let switchedOn = false;
let wasOn = false;

/** Outline these elements in magenta (a style rule, so it survives a re-render) until the page is left. */
const outline = (page: Page, sel: string) => page.addStyleTag({ content: `${sel} { outline: ${MARK} !important; outline-offset: 3px }` });
const crop = async (page: Page, name: string, locs: Locator[], pad = 8, within?: Locator) => {
  const c = await clipAround(locs, within);
  const x = Math.max(0, c.x - pad), y = Math.max(0, c.y - pad);
  await page.screenshot({ path: shot(name), clip: { x, y, width: c.width + (c.x - x) + pad, height: c.height + (c.y - y) + pad } });
};

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try {
    if (switchedOn && !wasOn) await apiPost(page, '/api/restore/enabled', { folder: TEST_PROJECT, on: false }, 'PUT').catch(() => undefined);
  } finally { await page.context().close(); }
  await endSession(browser, s);
  fs.rmSync(RP_DIR, { recursive: true, force: true });
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  s = await startSession(browser, NAME);
});

test('Add window lists its windows A to Z', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  await page.getByRole('button', { name: /Add window/ }).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const items = (await menu.getByRole('menuitem').allInnerTexts()).map((t) => t.trim());
  expect(items.length).toBeGreaterThan(10);
  expect(items).toEqual([...items].sort((a, b) => a.localeCompare(b)));
  await page.mouse.move(0, 0);
  await menu.screenshot({ path: shot('v2-addwindow-az.png') });
  await page.context().close();
});

test('Settings › Claude accounts card', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const card = page.locator('section[data-card="accounts"]');
  await expect(card).toBeVisible({ timeout: 20_000 });
  const accounts = await page.evaluate(async () => (await (await fetch('/api/accounts')).json()).accounts as Array<{ id: string; name: string; loggedIn: boolean }>);
  expect(accounts.length).toBe(2);
  for (const a of accounts) {
    await expect(card.getByTestId(`acct-state-${a.id}`)).toHaveText(a.loggedIn ? /^Signed in/ : 'Not signed in', { timeout: 20_000 });
    await expect(card.locator(`#acct-name-${a.id}`)).toHaveValue(a.name);
  }
  const radios = card.getByRole('radio');
  await expect(radios).toHaveCount(3);
  await expect(card.getByRole('radiogroup', { name: 'New sessions start on' })).toBeVisible();
  for (const label of [accounts[0].name, accounts[1].name, 'Whichever has more room left']) await expect(card.getByText(label, { exact: false }).first()).toBeVisible();
  // No e-mail address anywhere on the card: its text and the name boxes' values.
  const values = await card.locator('input[type="text"], input:not([type])').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect((await card.innerText()) + values.join(' ')).not.toContain('@');
  await outline(page, 'section[data-card="accounts"] [role="radiogroup"]');
  await page.mouse.move(0, 0);
  await card.screenshot({ path: shot('v2-accounts-card.png') });
  await page.context().close();
});

test("the Handoff button's menu offers both choices", async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const conv = win(page, 'conversation');
  const main = conv.getByTestId('composer-handoff');
  await expect(main).toBeVisible();
  // The split button's arrow is the button beside the Handoff one.
  const split = main.locator('xpath=..');
  const arrow = split.locator('button').last();
  await arrow.click();
  const fresh = page.getByTestId('composer-handoff-fresh'), fresh2 = page.getByTestId('composer-handoff-new');
  await expect(fresh).toHaveText('Continue here, fresh');
  await expect(fresh2).toHaveText('Start a new session');
  await outline(page, '[role="menu"]');
  await page.mouse.move(0, 0);
  await crop(page, 'v2-handoff-choice.png', [split, page.getByRole('menu')], 4);
  await page.keyboard.press('Escape'); // nothing is run: no handoff
  await page.context().close();
});

test('Restore points tab lists a point just taken', async ({ browser }) => {
  const page = await newPage(browser);
  fs.mkdirSync(RP_DIR, { recursive: true });
  fs.writeFileSync(path.join(RP_DIR, 'hello.txt'), `restore point demo ${RUN}\n`);
  const cur = await page.evaluate(async (f) => (await (await fetch(`/api/restore?folder=${encodeURIComponent(f)}`)).json()), TEST_PROJECT);
  if (cur.refused) {
    console.log(`REFUSED: ${cur.refused}`);
    test.info().annotations.push({ type: 'refused', description: String(cur.refused) });
    expect(cur.refused, 'Restore points refused for the test project').toBeUndefined();
  }
  wasOn = !!cur.enabled;
  const on = await apiPost(page, '/api/restore/enabled', { folder: TEST_PROJECT, on: true }, 'PUT');
  expect(on.status, JSON.stringify(on.json)).toBe(200);
  switchedOn = true;
  const pt = await apiPost(page, '/api/restore/point', { folder: TEST_PROJECT });
  expect(pt.status, JSON.stringify(pt.json)).toBe(200);
  await openWorksheet(page, NAME);
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Files', exact: true }).click();
  const files = win(page, 'files');
  await expect(files).toBeVisible({ timeout: 20_000 });
  await files.getByRole('tab', { name: 'Restore points' }).click();
  const rp = files.getByTestId('restore-points');
  await expect(rp).toBeVisible();
  await expect(rp.getByTestId('restore-switch')).toBeChecked({ timeout: 20_000 });
  const row = rp.locator('[data-testid^="point-"]').first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText('Taken by hand');
  await outline(page, '.restore-switch, [data-testid="restore-take"]');
  await page.addStyleTag({ content: '[data-testid^="point-"] { outline: ' + MARK + ' !important; outline-offset: -3px }' });
  await page.mouse.move(0, 0);
  await files.screenshot({ path: shot('v2-restore-points.png') });
  await page.context().close();
});

test("Continue last's account menu", async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const menuBtn = page.getByTestId('continue-last-menu');
  await expect(menuBtn).toBeVisible({ timeout: 20_000 });
  const cont = page.getByRole('button', { name: /^Continue last/ }).first();
  await menuBtn.click();
  const item = page.getByTestId('continue-on-1'), item2 = page.getByTestId('continue-on-2');
  await expect(item).toBeVisible();
  await expect(item).toContainText('Continue on');
  await expect(item2).toBeVisible();
  const text = (await item.innerText()) + (await item2.innerText());
  expect(text).not.toContain('@');
  await outline(page, '[data-testid="continue-last-menu"]');
  await hideForShot(page.getByRole('group', { name: 'Open', exact: true })); // the open sessions' names are not part of this picture
  await page.mouse.move(0, 0);
  await crop(page, 'v2-continue-last.png', [cont, menuBtn, item, item2], 10);
  await page.keyboard.press('Escape'); // nothing is opened
  await page.context().close();
});
