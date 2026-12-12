import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, clipAround, type Mark } from './helpers';

// Marked-up pictures for the permissions topic's walkthroughs (web/src/help/topics/permissions.md). Against the live service, in a haiku session
// of its own in the test project, started in "Ask me first" with Bypass not allowed (so the Mode menu's Bypass line and
// the restart dialog can be shown). Haiku is asked to write a file, and the permission card that comes is the real one;
// it is declined, so no file is made. Each badge is the number of the walkthrough step the picture shows (the three
// walkthroughs each count from 1: the caption says which). Crops of the Conversation window, of the ribbon's three
// buttons, and of the restart dialog only.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `permissions marks ${RUN}`;
const FILE = `permission-check-${RUN}.txt`;
const PROMPT = `Use the Write tool to create the file ${FILE} in the current folder containing the single word hello. Use no other tool and write no text before it.`;
test.setTimeout(420_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

async function openWorksheet(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-win-id][data-view="conversation"]');
  await expect(conv).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(conv.locator('textarea')).toBeVisible({ timeout: 20_000 });
  return conv;
}

test.afterAll(async ({ browser }) => {
  fs.rmSync(path.join(TEST_PROJECT, FILE), { force: true });
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project, Bypass not allowed', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME, allowBypass: false });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  await page.context().close();
});

test('answering a permission prompt: the card, and the ribbon buttons', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openWorksheet(page);
  await conv.locator('textarea').fill(PROMPT);
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conv.locator('textarea')).toHaveValue('');
  const card = conv.getByTestId('approval');
  await expect(card).toBeVisible({ timeout: 150_000 });
  const choices = card.getByTestId('approval-choice');
  await expect(choices.first()).toBeVisible({ timeout: 20_000 });
  await expect(choices.first()).toBeEnabled();
  await card.scrollIntoViewIfNeeded();
  const n = await choices.count();
  const yes = choices.first();
  const no = choices.last();
  const cancel = card.getByRole('button', { name: 'Cancel', exact: true });
  await page.waitForTimeout(600); // the list settles under the card
  await card.scrollIntoViewIfNeeded();
  const title = card.getByText(FILE).first();
  const detail = card.getByText(FILE).last();

  // Walkthrough 2, 3 and 4 (answering a prompt): the question and what it is about, the choices, Cancel.
  const marks: Mark[] = [
    { target: title, n: 2, shape: 'box', at: 'top-right' },
    { target: yes, n: 3, shape: 'box', at: 'top-right', inside: true },
    { target: no, n: 3, shape: 'box', at: 'top-right', inside: true },
  ];
  marks.push({ target: detail, n: 2, shape: 'box', at: 'bottom-right', inside: true });
  if (await cancel.count()) marks.push({ target: cancel, n: 4, shape: 'box', at: 'top-right' });
  console.log(`[permissions marks] ${n} choices, cancel: ${await cancel.count()}, detail: ${await detail.count()}`);
  await marked(page, conv, 'v2-permissions-step-card.png', marks, [card]);

  // Walkthrough 5: Allow, Deny and Stop Claude at the right end of the Sessions tab's ribbon.
  const allow = page.getByRole('button', { name: 'Allow', exact: true });
  const deny = page.getByRole('button', { name: 'Deny', exact: true });
  const stop = page.getByRole('button', { name: 'Stop Claude', exact: true });
  await expect(allow).toBeEnabled({ timeout: 15_000 });
  const m = await markUp(page, [
    { target: allow, n: 5, shape: 'box', at: 'bottom-left' },
    { target: deny, n: 5, shape: 'box', at: 'bottom-left' },
    { target: stop, n: 5, label: 'greyed out unless Claude is working', shape: 'box', at: 'bottom-right' },
  ], { pad: 2 });
  try {
    const clip = await clipAround([allow, deny, stop]);
    const x = Math.max(0, Math.min(clip.x, m.extent.x) - 24), y = Math.max(0, clip.y - 12);
    const right = Math.max(clip.x + clip.width, m.extent.x + m.extent.width) + 24, bottom = Math.max(clip.y + clip.height, m.extent.y + m.extent.height) + 12;
    await page.screenshot({ path: shot('v2-permissions-step-ribbon.png'), clip: { x, y, width: Math.min(right, VP.width) - x, height: bottom - y } });
  } finally { await m.clear(); }

  // Decline it: Cancel (Esc), so nothing is written.
  if (await cancel.count()) await cancel.click(); else await no.click();
  await expect(card).toHaveCount(0, { timeout: 60_000 });
  await page.context().close();
});

test('the Mode and Effort menus, and the restart with Bypass', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openWorksheet(page);
  const modeBtn = conv.getByRole('button', { name: /^Mode:/ }).first();
  const effortBtn = conv.getByRole('button', { name: /^Effort:/ }).first();
  await expect(effortBtn).toBeEnabled({ timeout: 90_000 }); // Claude is idle again

  // Changing the mode 1 and 2: the button, and the menu with the current mode ticked.
  await modeBtn.click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const items = menu.getByRole('menuitem');
  const bypass = menu.getByTestId('mode-bypassPermissions');
  await expect(bypass).toBeVisible();
  const ticked = menu.getByRole('menuitem').filter({ hasText: '✓' }).first();
  await page.waitForTimeout(300);
  console.log(`[permissions marks] mode menu items: ${await items.count()}, ticked: ${await ticked.count()}`);
  {
    const mb = await menu.boundingBox(); const cb = await conv.boundingBox();
    console.log(`[permissions marks] menu ${JSON.stringify(mb)} conv ${JSON.stringify(cb)}`);
  }
  const marks: Mark[] = [{ target: modeBtn, n: 1, shape: 'box', at: 'top-left' }];
  if (await ticked.count()) marks.push({ target: ticked, n: 2, shape: 'box', at: 'top-right', inside: true });
  marks.push({ target: bypass, n: 2, shape: 'box', at: 'top-right', inside: true });
  const mk = await markUp(page, marks);
  try {
    const clip = await clipAround([modeBtn, menu]);
    const x = Math.max(0, Math.min(clip.x, mk.extent.x) - 16), y = Math.max(0, Math.min(clip.y, mk.extent.y) - 16);
    const right = Math.max(clip.x + clip.width, mk.extent.x + mk.extent.width) + 16, bottom = Math.max(clip.y + clip.height, mk.extent.y + mk.extent.height) + 16;
    await page.screenshot({ path: shot('v2-permissions-step-mode.png'), clip: { x, y, width: right - x, height: bottom - y } });
  } finally { await mk.clear(); }

  // Turning on Bypass 3: the restart dialog.
  await bypass.click();
  const dlg = page.getByRole('dialog', { name: /Restart this session with Bypass/ });
  await expect(dlg).toBeVisible();
  await page.waitForTimeout(900); // the dialog's opening animation
  await marked(page, dlg, 'v2-permissions-step-bypass.png', [
    { target: dlg.getByRole('button', { name: 'Restart with Bypass' }), n: 3, shape: 'box', at: 'bottom-right' },
    { target: dlg.getByRole('button', { name: 'Cancel' }), n: 3, shape: 'box', at: 'bottom-left' },
  ], [dlg], 6);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toHaveCount(0);

  // Changing the effort 1 and 2: the button, and the five levels.
  await effortBtn.click();
  const emenu = page.getByRole('menu');
  await expect(emenu).toBeVisible();
  await page.waitForTimeout(300);
  const emarks: Mark[] = [{ target: effortBtn, n: 1, shape: 'box', at: 'top-left' }, { target: emenu, n: 2, shape: 'box', at: 'top-right', inside: true }];
  const mk2 = await markUp(page, emarks);
  try {
    const clip = await clipAround([effortBtn, emenu]);
    const x = Math.max(0, Math.min(clip.x, mk2.extent.x) - 16), y = Math.max(0, Math.min(clip.y, mk2.extent.y) - 16);
    const right = Math.max(clip.x + clip.width, mk2.extent.x + mk2.extent.width) + 16, bottom = Math.max(clip.y + clip.height, mk2.extent.y + mk2.extent.height) + 16;
    await page.screenshot({ path: shot('v2-permissions-step-effort.png'), clip: { x, y, width: right - x, height: bottom - y } });
  } finally { await mk2.clear(); }
  await page.keyboard.press('Escape');
  await page.context().close();
});
