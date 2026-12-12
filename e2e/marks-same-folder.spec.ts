import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark, TEST_PROJECT_OPTION } from './helpers';

// Marked-up pictures for the Two sessions in one folder topic's walkthrough (web/src/help/topics/same-folder.md), the owner
// Against the live service, with two
// haiku sessions in the test project (so the test project is the one folder): A writes a file, B edits it, so the note's
// list has a file both changed. Pictures: the New session dialog's yellow box (crop of the dialog), the "Also here" note
// and its list (crops of the note's end of the tab bar, never the tabs beside it, and of the list), and the Resume question
// (crop of the dialog). Each badge is the number of the walkthrough step it shows. The file the sessions write is removed.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME_A = `same folder A ${RUN}`;
const NAME_B = `same folder B ${RUN}`;
const FILE = `same-folder-${RUN}.txt`;
test.setTimeout(420_000);
test.describe.configure({ mode: 'serial' });

let tmuxA = '', tmuxB = '', idA = '', idB = '';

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

test.afterAll(async ({ browser }) => {
  fs.rmSync(path.join(TEST_PROJECT, FILE), { force: true });
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    for (const t of [tmuxA, tmuxB]) if (t) await apiPost(page, `/api/sessions/${t}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

async function start(page: Page, name: string) {
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'acceptEdits', snapshot: false, name });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, r.json.sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  return { tmux: r.json.tmux as string, id: r.json.sessionId as string };
}
const say = (page: Page, tmux: string, text: string) => apiPost(page, `/api/sessions/${tmux}/input`, { text, submit: true });

test('setup: two haiku sessions in the test project; A writes a file and B edits it', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  ({ tmux: tmuxA, id: idA } = await start(page, NAME_A));
  ({ tmux: tmuxB, id: idB } = await start(page, NAME_B));
  const file = path.join(TEST_PROJECT, FILE);
  expect((await say(page, tmuxA, `Use the Write tool to create the file ${FILE} in the current folder containing the single word alpha. Use no other tool.`)).status).toBe(200);
  await expect.poll(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('alpha'), { timeout: 120_000, intervals: [1500] }).toBe(true);
  expect((await say(page, tmuxB, `Use the Read tool on ${FILE}, then use the Edit tool to change the word alpha in it to beta. Use no other tool.`)).status).toBe(200);
  await expect.poll(() => fs.readFileSync(file, 'utf8').includes('beta'), { timeout: 150_000, intervals: [1500] }).toBe(true);
  await page.context().close();
});

test('New session: the amber warning box, and the Resume question', async ({ browser }) => {
  const page = await newPage(browser);
  // Walkthrough 1: New session and a folder where another session is running.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'New session' }).first().click();
  const dlg = page.getByRole('dialog', { name: /new Claude session/i });
  await dlg.getByRole('combobox').first().click();
  await page.getByRole('option').filter({ hasText: TEST_PROJECT_OPTION }).click();
  const box = dlg.getByTestId('ns-mates');
  await expect(box).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(900); // the dialog's opening animation
  await marked(page, dlg, 'v2-same-folder-step-newsession.png', [
    { target: box, n: 1, label: 'another session is running in this folder', shape: 'box', at: 'top-right', inside: true },
    { target: dlg.getByRole('button', { name: 'Start session' }), n: 2, label: 'Start session still works', shape: 'box', at: 'top-left' },
  ], [box, dlg.getByRole('button', { name: 'Start session' })], 6);
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0, { timeout: 10_000 });

  // Walkthrough 5: Resume a conversation whose folder has another session running. B ends; A still runs there.
  await apiPost(page, `/api/sessions/${tmuxB}`, {}, 'DELETE');
  tmuxB = '';
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME_B }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.getByRole('button', { name: 'Resume' }).count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Resume' }).click();
  const ask = page.getByTestId('mates-confirm');
  await expect(ask).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(900);
  await marked(page, ask, 'v2-same-folder-step-resume.png', [
    { target: ask.getByRole('button', { name: 'Resume anyway' }), n: 5, label: 'carries on', shape: 'box', at: 'bottom-right' },
    { target: ask.getByRole('button', { name: 'Cancel' }), n: 5, label: 'starts nothing', shape: 'box', at: 'bottom-left' },
  ], [ask], 3); // the badges sit below the buttons, so the dialog's last line of text stays readable
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await page.context().close();
});

test('the Also here note and its list', async ({ browser }) => {
  // B ended above, so a third session stands in for it: nothing more is needed, A's note lists whoever else runs here.
  const page = await newPage(browser);
  const b = await start(page, `same folder C ${RUN}`);
  const file = path.join(TEST_PROJECT, FILE);
  expect((await say(page, b.tmux, `Use the Read tool on ${FILE}, then use the Edit tool to change the word beta in it to gamma. Use no other tool.`)).status).toBe(200);
  await expect.poll(() => fs.readFileSync(file, 'utf8').includes('gamma'), { timeout: 150_000, intervals: [1500] }).toBe(true);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME_A }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-win-id][data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  const note = page.getByTestId('also-here');
  await expect(note).toBeVisible({ timeout: 60_000 });
  await expect(note).toContainText(/both changed/, { timeout: 60_000 });
  const bar = page.getByRole('contentinfo', { name: 'Open sessions' }).or(page.locator('footer[aria-label="Open sessions"]'));
  const nb = (await note.boundingBox())!;
  const bb = (await bar.first().boundingBox())!;
  // Walkthrough 3: the note at the right end of the bar of worksheet tabs. Cropped to the note: the tabs beside it stay out.
  {
    const m = await markUp(page, [{ target: note, n: 3, label: 'Also here: a file both sessions changed', shape: 'box', at: 'top-left' }]);
    try {
      const x = Math.max(0, nb.x - 24), y = Math.max(0, m.extent.y - 8);
      await page.screenshot({ path: shot('v2-same-folder-step-note.png'), clip: { x, y, width: Math.min(VP.width, bb.x + bb.width) - x, height: bb.y + bb.height - y } });
    } finally { await m.clear(); }
  }
  // Walkthrough 4: click the note: each other session's line and files, then This session; "both" marks a shared file.
  const pop = page.getByTestId('also-here-details');
  await note.click();
  await expect(pop).toBeVisible();
  await page.waitForTimeout(800);
  const both = pop.getByText('both', { exact: true }).first();
  await expect(both).toBeVisible();
  const m2 = await markUp(page, [
    { target: pop.getByTestId('also-here-mate').filter({ hasText: RUN }).first(), n: 4, shape: 'box', at: 'top-right' },
    { target: both, n: 4, at: 'bottom-right' },
  ], { within: pop });
  try { await page.screenshot({ path: shot('v2-same-folder-step-list.png'), clip: await clipAroundMarks(m2, pop, [pop], 4) }); } finally { await m2.clear(); }
  await page.keyboard.press('Escape');
  await apiPost(page, `/api/sessions/${b.tmux}`, {}, 'DELETE').catch(() => undefined);
  void idA; void idB;
  await page.context().close();
});
