import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { newPage, resetLayout, startSession, endSession, openWorksheet, region, clearRegions, marked, shot, login, VP, TEST_PROJECT, RUN } from './marks-kit-b';
import { clipAroundMarks, markUp } from './helpers';

// Marked-up pictures of the catch-up card for its Help walkthrough (web/src/help/topics/catch-up.md). Against the live service, in a haiku session
// of its own in the test project. The session does one small two-step job (a checklist and a file in the test project's
// demo folder), so there is something to catch up on; this spec then opens the worksheet in a browser whose "last looked"
// moment for the session (kept by CodeWorks in the browser's own storage) is 25 minutes ago, which is what makes the card
// show. Every picture is a crop of the card (a part of the Conversation window) or of the one Home line of the test session;
// never Home's list. Each badge is the number of the walkthrough step it shows (or of the part in the topic's list).
const NAME = `catchup marks ${RUN}`;
const DEMO = path.join(TEST_PROJECT, 'demo', `catchup-${RUN}.txt`);
const PROMPT = `Do this as a two-step task, with the checklist your instructions ask for. Write each checklist item as a plain description of the work `
  + `(for example "create the demo file"), without the word Step or any number in it. First, use the Write tool to create the file demo/catchup-${RUN}.txt `
  + `containing the word hello. Second, use the Edit tool to add a second line with the word world to that file. Tick each item as you finish it. `
  + 'Then reply with only the word: done';
const AWAY_MIN = 25;
test.setTimeout(420_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';
let sessionId = '';

test.afterAll(async ({ browser }) => {
  fs.rmSync(DEMO, { force: true });
  if (sessionId) fs.rmSync(path.join(TEST_PROJECT, '.codeworks', `task-${sessionId.slice(0, 8)}.md`), { force: true });
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('setup: a haiku session that does a small job', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const s = await startSession(page, NAME, 'acceptEdits');
  tmux = s.tmux; sessionId = s.sessionId;
  const conv = await openWorksheet(page, NAME);
  await conv.locator('textarea').fill(PROMPT);
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conv.locator('textarea')).toHaveValue('');
  const finished = await expect.poll(async () => {
    const mine = fs.existsSync(DEMO) ? fs.readFileSync(DEMO, 'utf8') : '';
    const sheet = path.join(TEST_PROJECT, '.codeworks', `task-${sessionId.slice(0, 8)}.md`);
    const ticked = fs.existsSync(sheet) ? (fs.readFileSync(sheet, 'utf8').match(/- \[x\]/g) ?? []).length : 0;
    return /hello/.test(mine) && /world/.test(mine) && ticked >= 2;
  }, { timeout: 240_000, intervals: [3000] }).toBe(true).then(() => true, () => false);
  test.skip(!finished, 'Claude did not do the two steps and tick them in time: the catch-up pictures are left as they were');
  await page.waitForTimeout(8000); // the session's last words, and its status, settle
  await page.context().close();
});

test('the catch-up pictures', async ({ browser }) => {
  test.skip(!sessionId, 'needs the setup test');
  // A browser that last looked at this session 25 minutes ago (CodeWorks keeps it in the browser's storage).
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page: Page = await ctx.newPage();
  await page.addInitScript(({ id, min }) => {
    sessionStorage.clear(); localStorage.setItem('cw-e2e', '1');
    if (!localStorage.getItem('cw-catchup')) localStorage.setItem('cw-catchup', JSON.stringify({ looked: { [id]: Date.now() - min * 60_000 }, cards: {} }));
  }, { id: sessionId, min: AWAY_MIN });
  await login(page);
  await page.mouse.move(300, 300);

  // Home: the one line under the test session in Running now (a crop of that cell only).
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  // Running now is one button per running session: this one's own button is the whole picture.
  const runCard = page.locator('button', { hasText: NAME }).filter({ has: page.getByTestId('running-catchup') });
  const line = runCard.getByTestId('running-catchup');
  const homeLine = await line.waitFor({ timeout: 75_000 }).then(() => true, () => false);
  if (homeLine) {
    const cell = runCard.first();
    const m = await markUp(page, [{ target: line, n: 'A', shape: 'box', at: 'top-right' }], { within: cell, pad: 2 });
    try { await page.screenshot({ path: shot('v2-catchup-step-home.png'), clip: await clipAroundMarks(m, cell, [cell], 4) }); } finally { await m.clear(); }
  } else {
    const dbg = await page.evaluate(async (id) => {
      const looked = JSON.parse(localStorage.getItem('cw-catchup') ?? '{}').looked?.[id];
      const r = await fetch(`/api/catchup?ids=${id}&ago=${Math.round(Date.now() - looked)}`);
      return { vis: document.visibilityState, looked, status: r.status, body: JSON.stringify(await r.json()).slice(0, 300) };
    }, sessionId);
    console.log('[catch-up marks] Home showed no catch-up line for the test session in time: v2-catchup-step-home.png is left as it was', JSON.stringify(dbg));
  }

  // The card at the top of the Conversation window.
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-win-id][data-view="conversation"]');
  await expect(conv).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.mouse.move(600, 500);
  const card = conv.getByTestId('catchup-card');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId('catchup-title')).toContainText('While you were away');
  await expect(card.getByTestId('catchup-steps')).toBeVisible();
  await expect(card.getByTestId('catchup-files')).toBeVisible();
  const toggle = card.getByTestId('catchup-files-toggle');
  const gotIt = card.getByTestId('catchup-got-it');

  // The picture is the card and a little room below it for the labels: whatever follows the card in the conversation is hidden.
  await card.evaluate((el) => { let n = el.nextElementSibling as HTMLElement | null; while (n) { n.style.visibility = 'hidden'; n = n.nextElementSibling as HTMLElement | null; } });
  const around = async () => {
    const cb = (await card.boundingBox())!; const vb = (await conv.boundingBox())!;
    const x0 = Math.max(vb.x + 2, cb.x - 14), y0 = Math.max(vb.y + 2, cb.y - 22);
    const x1 = Math.min(vb.x + vb.width - 2, cb.x + cb.width + 18), y1 = Math.min(vb.y + vb.height - 2, cb.y + cb.height + 40);
    return region(page, conv, 0, { x: x0 - vb.x, y: y0 - vb.y, w: x1 - x0, h: y1 - y0 });
  };

  // Walkthrough 2 and 4: the heading, the parts, Got it, the Now line.
  await page.mouse.move(2600, 1300);
  {
    const r = await around();
    await marked(page, r, 'v2-catchup-step-card.png', [
      { target: card.getByTestId('catchup-title'), n: 2, shape: 'box', at: 'top-left' },
      { target: card.getByTestId('catchup-steps'), n: 3, shape: 'box', at: 'bottom-right' },
      { target: card.getByTestId('catchup-files'), n: 3, shape: 'box', at: 'bottom-right' },
      { target: gotIt, n: 4, shape: 'box', at: 'top-left' },
      { target: card.getByTestId('catchup-now'), label: 'Now: what it is doing', shape: 'box', at: 'bottom-right' },
    ], [card], 4, 0);
    await clearRegions(page);
  }

  // Walkthrough 3: Show names lists the files.
  await toggle.click();
  await expect(card.getByTestId('catchup-file-names')).toBeVisible();
  await page.mouse.move(2600, 1300);
  {
    const r = await around();
    await marked(page, r, 'v2-catchup-step-files.png', [
      { target: toggle, n: 3, shape: 'box', at: 'top-right' },
      { target: card.getByTestId('catchup-file-names'), n: 3, shape: 'box', at: 'bottom-right' },
    ], [card], 0, 0);
    await clearRegions(page);
  }

  // Walkthrough 4: Got it folds the card away.
  await gotIt.click();
  await expect(card).toHaveCount(0);
  await page.context().close();
});
