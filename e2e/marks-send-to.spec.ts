import { test, expect, type Locator, type Page } from '@playwright/test';
import { newPage, resetLayout, startSession, endSession, openWorksheet, region, regionOf, clearRegions, marked, RUN } from './marks-kit-b';

// Marked-up pictures of "Send to" (a code block to another session) for its Help walkthrough
// (web/src/help/topics/send-to.md). Against the live service, with two haiku sessions of their own in the test project: the first answers with
// one code block (one cheap turn), the second is where the block is sent. Send to lists every other session running in
// CodeWorks by project, which are the owner's real sessions: in the picture of the menu, every group and row that is not the
// test sessions' own is taken out of view (in the page only), and the spec refuses to take it if any other name is still
// showing. Every picture is a crop of a Conversation window or of the menu; each badge is the number of the walkthrough
// step it shows.
const FROM = `sendto from ${RUN}`;
const TO = `sendto target ${RUN}`;
const BLOCK = './scripts/check.sh && git status --short';
const PROMPT = `Reply with exactly one fenced code block that contains this single line and nothing else: ${BLOCK}\nNo other text before or after it.`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmuxFrom = '';
let tmuxTo = '';

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmuxFrom); await endSession(page, tmuxTo); } finally { await page.context().close(); }
});

test('setup: two haiku sessions in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  tmuxFrom = (await startSession(page, FROM)).tmux;
  tmuxTo = (await startSession(page, TO)).tmux;
  await page.context().close();
});

test('the Send to pictures', async ({ browser }) => {
  const page: Page = await newPage(browser);
  const conv = await openWorksheet(page, FROM);

  // One cheap turn: Claude answers with a code block.
  await conv.locator('textarea').fill(PROMPT);
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conv.locator('textarea')).toHaveValue('');
  const sendBtn = conv.getByTestId('send-to-button').first();
  const got = await expect(sendBtn).toBeVisible({ timeout: 150_000 }).then(() => true, () => false);
  test.skip(!got, 'Claude did not answer with a code block in time: the Send to pictures are left as they were');
  const codeBlock = sendBtn.locator('xpath=ancestor::div[./pre][1]');
  const copyBtn = codeBlock.getByRole('button', { name: /Copy/ }).first();
  await page.mouse.move(2600, 1300);

  // Walkthrough 1 and 2: the code block, Send to beside Copy.
  await marked(page, conv, 'v2-sendto-step-block.png', [
    { target: codeBlock.locator('pre'), n: 1, shape: 'box', at: 'bottom-left' },
    { target: sendBtn, n: 2, shape: 'box', at: 'top-left' },
    { target: copyBtn, label: 'Copy', shape: 'box', at: 'top-right' },
  ], [codeBlock], 4);

  // Walkthrough 2 and 3: the menu of the other sessions, by project; only this spec's session is left in view.
  await sendBtn.click();
  const menu = page.getByTestId('send-to-menu');
  await expect(menu).toBeVisible();
  const target = menu.getByTestId('send-to-item').filter({ hasText: TO });
  await expect(target).toBeVisible();
  // The groups of the other projects, and the rows of the other sessions: out of view (a group header shows its project's name).
  // An observer keeps them out of view when the menu redraws (other sessions start and stop while the spec runs).
  await page.evaluate((keep) => {
    const sweep = () => {
      const m = document.querySelector('[data-testid="send-to-menu"]') as HTMLElement | null;
      if (!m) return;
      m.querySelectorAll('[data-testid="send-to-item"]').forEach((i) => {
        const want = (i.textContent ?? '').includes(keep) ? '' : 'none';
        if ((i as HTMLElement).style.display !== want) (i as HTMLElement).style.display = want;
      });
      m.querySelectorAll('[role="group"]').forEach((g) => {
        const anyShown = Array.from(g.querySelectorAll('[data-testid="send-to-item"]')).some((i) => (i as HTMLElement).style.display !== 'none');
        const want = anyShown ? '' : 'none';
        if ((g as HTMLElement).style.display !== want) (g as HTMLElement).style.display = want;
      });
    };
    (window as unknown as { __sendToObs?: MutationObserver }).__sendToObs?.disconnect();
    const ob = new MutationObserver(sweep);
    ob.observe(document.body, { subtree: true, childList: true, characterData: true });
    (window as unknown as { __sendToObs?: MutationObserver }).__sendToObs = ob;
    sweep();
  }, TO);
  await page.waitForTimeout(300);
  const menuText = await menu.innerText();
  expect(menuText.split('\n').map((l) => l.trim()).filter(Boolean).length, `the menu still shows: ${menuText}`).toBeLessThanOrEqual(3);
  await page.mouse.move(2600, 1300);
  const header = menu.locator('[role="group"]').first();
  await expect(header).toBeVisible();
  {
    const r = await regionOf(page, [menu, sendBtn, codeBlock], 14);
    try {
      await marked(page, r, 'v2-sendto-step-menu.png', [
        { target: sendBtn, n: 2, shape: 'box', at: 'top-left' },
        { target: header, n: 2, shape: 'box', at: 'top-right' },
        { target: target, n: 3, shape: 'box', at: 'bottom-left' },
      ], [menu, sendBtn, codeBlock], 4, 0);
    } finally { await clearRegions(page); }
  }

  // Walkthrough 3 and 4: picking it puts the block in that session's message box (not sent) and switches to its tab.
  await target.click();
  const box = page.locator('[data-win-id][data-view="conversation"] textarea');
  await expect(box).toHaveValue(BLOCK, { timeout: 15_000 });
  // (The note under the block lives in the first session's tab, which CodeWorks has left by then: it has no picture.)
  const toConv = page.locator('[data-win-id][data-view="conversation"]');
  await page.mouse.move(2600, 1300);
  await marked(page, toConv, 'v2-sendto-step-arrived.png', [
    { target: box, n: 4, shape: 'box', at: 'top-right' },
    { target: toConv.getByRole('button', { name: 'Send', exact: true }), n: 4, shape: 'box', at: 'top-left' },
  ], [box], 4);
  await box.fill('');
  void (null as unknown as Locator); void region;
  await page.context().close();
});
