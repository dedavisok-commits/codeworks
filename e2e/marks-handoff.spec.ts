import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { apiPost, TEST_PROJECT } from './helpers';
import { newPage as newPageVP, startTestSession, endSession, openWorksheet, homeRow, resetLayout, marked, keepOnly, hideAlerts, hideSameFolderBox } from './marks-kit-a';

// Marked-up pictures of Handoff for its Help walkthrough (web/src/help/topics/handoff.md). A real haiku
// session in the test project is asked for a handoff (as v2-handoff.spec.ts does), a second one is started from it (in the
// test project, with no snapshot), and Home's Handed off card is cropped with only these two sessions' row left. The handoff
// files this makes in the test project's .codeworks folder are removed afterwards. Crops of the Conversation window, of New
// session and of Home's Handed off card (and of the From handoff list, other projects' rows hidden). Each badge is the number
// of the walkthrough step it shows.
const RUN = Date.now().toString(36);
const OLD = `marks handoff old ${RUN}`;
const NEW = `marks handoff new ${RUN}`;
const DIR = path.join(TEST_PROJECT, '.codeworks');
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1300 });
test.setTimeout(600_000);
const before = new Set(fs.existsSync(DIR) ? fs.readdirSync(DIR) : []);
let oldTmux = '';

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    await endSession(page, oldTmux);
    const live = await page.evaluate(async (n) => ((await (await fetch('/api/sessions')).json()).sessions as Array<{ name?: string; tmux?: string }>).filter((s) => s.name === n && s.tmux).map((s) => s.tmux!), NEW).catch(() => [] as string[]);
    for (const t of live) await endSession(page, t);
  } finally { await page.context().close(); }
  for (const f of fs.existsSync(DIR) ? fs.readdirSync(DIR) : []) if (/^handoff-.*\.md$/.test(f) && !before.has(f)) fs.rmSync(path.join(DIR, f), { force: true });
});

test('Handoff: the buttons, asked, written, New session from it, the Handed off card, From handoff', async ({ browser }) => {
  const page = await newPage(browser);
  oldTmux = (await startTestSession(page, OLD, { permissionMode: 'acceptEdits' })).tmux;
  const conv = await openWorksheet(page, OLD);
  await hideAlerts(page);
  await expect(conv.getByText('Loading the conversation')).toHaveCount(0, { timeout: 30_000 });
  const handoff = conv.getByTestId('composer-handoff');
  await expect(handoff).toBeEnabled({ timeout: 30_000 });

  // Walkthrough 1 and 2: the Context meter and the Handoff button.
  await page.mouse.move(0, 0);
  await marked(page, conv, 'v2-handoff-step-button.png', [
    { target: conv.getByTestId('context-meter'), n: 1, shape: 'box', at: 'bottom-right' },
    { target: handoff, n: 2, shape: 'box', at: 'bottom-right' },
  ], [conv.getByTestId('context-meter'), handoff, conv.getByRole('button', { name: /^Mode:/ }).first()], 4, 14);

  // Walkthrough 3: asked.
  await handoff.click();
  const banner = conv.getByTestId('handoff-banner');
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toHaveAttribute('data-stage', 'asked');
  await page.mouse.move(0, 0);
  await marked(page, conv, 'v2-handoff-step-asked.png', [
    { target: banner, n: 3, shape: 'box', at: 'top-right' },
  ], [banner, conv.locator('textarea')], 4, 14);

  // Walkthrough 4: written (acceptEdits may ask before a command in the test project: Yes).
  const yes = conv.getByTestId('approval').locator('[data-testid="approval-choice"][data-label="Yes"]');
  await expect.poll(async () => {
    if (await yes.isVisible().catch(() => false)) await yes.click().catch(() => {});
    return banner.getAttribute('data-stage');
  }, { timeout: 300_000, intervals: [2000] }).toBe('written');
  await page.mouse.move(0, 0);
  await marked(page, conv, 'v2-handoff-step-written.png', [
    { target: banner.getByRole('button', { name: /^(Show|Hide)$/ }), n: 4, shape: 'box', at: 'top-left' },
    { target: conv.getByTestId('handoff-start'), n: 4, shape: 'box', at: 'top-right' },
  ], [banner, conv.locator('textarea')], 4, 14);

  // Walkthrough 5: Start the new session opens New session, filled in from this one.
  await conv.getByTestId('handoff-start').click();
  const dlg = page.getByRole('dialog', { name: 'Start a new Claude session' });
  await expect(dlg.getByTestId('ns-from-handoff')).toBeVisible({ timeout: 20_000 });
  await dlg.getByLabel(/^Name/).fill(NEW);
  // The yellow "other sessions are running in this folder" box lists whatever else runs in the test project just now (other
  // specs' sessions): it is left out of the picture, which also lets the box and the first message show together.
  await hideSameFolderBox(dlg);
  await dlg.getByTestId('ns-from-handoff').scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await marked(page, dlg, 'v2-handoff-step-newsession.png', [
    { target: dlg.getByTestId('ns-from-handoff'), n: 5, shape: 'box', at: 'top-right' },
    { target: dlg.getByLabel(/What should Claude work on/), n: 5, shape: 'box', at: 'top-right' },
  ], [dlg.getByTestId('ns-from-handoff'), dlg.getByLabel(/What should Claude work on/), dlg.getByTestId('ns-folder')], 4, 14);

  // Walkthrough 6: Start session (no snapshot); it has no picture of its own (the new session's row is just a session row).
  const snap = dlg.getByRole('checkbox', { name: /Take a snapshot at start/ });
  if (await snap.count() && await snap.isChecked()) await snap.click(); // home only
  await dlg.getByRole('button', { name: 'Start session' }).click();
  await expect(dlg).toHaveCount(0, { timeout: 40_000 });

  // Walkthrough 7: Home's Handed off card (only these two sessions' row).
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const card = page.getByTestId('handed-off');
  await expect(card.getByTestId('handed-off-row').filter({ hasText: OLD })).toBeVisible({ timeout: 90_000 });
  const undo = await keepOnly(card, '[data-testid="handed-off-row"]', OLD);
  const row = card.getByTestId('handed-off-row').filter({ hasText: OLD });
  await page.mouse.move(0, 0);
  await marked(page, card, 'v2-handoff-step-card.png', [
    { target: row.getByRole('button', { name: /^End / }), n: 7, shape: 'box', at: 'top-left' },
    { target: row.getByRole('button', { name: 'Keep it running' }), n: 7, shape: 'box', at: 'top-right' },
  ], [card.getByRole('heading').or(card.locator(':scope > div').first()), row], 4, 14);
  await undo();

  // Walkthrough 7, the first half: the old session's own line, "Handed off: carried on in ...", with Open it.
  const oldRow = await homeRow(page, OLD);
  await oldRow.getByRole('button', { name: 'Open', exact: true }).click();
  const oldConv = page.locator('[data-win-id][data-view="conversation"]:visible');
  await expect(oldConv).toHaveCount(1, { timeout: 20_000 });
  const done = oldConv.getByTestId('handoff-banner');
  await expect(done).toHaveAttribute('data-stage', 'continued', { timeout: 30_000 });
  await page.mouse.move(0, 0);
  await marked(page, oldConv, 'v2-handoff-step-continued.png', [
    { target: done, n: 7, shape: 'box', at: 'bottom-right', inside: true }, // the badge sits in the empty lower right of the box, not on the line's words
    { target: done.getByRole('button', { name: 'Open it' }), shape: 'box' },
  ], [done, oldConv.locator('textarea')], 4, 14);

  await page.getByRole('button', { name: 'Home', exact: true }).click();
  // From handoff: the picker's list, with only the test project's rows.
  await page.getByTestId('from-handoff').click();
  const list = page.getByTestId('handoff-list');
  await expect(list).toBeVisible();
  const mine = list.getByTestId('handoff-item').filter({ hasText: /\btest\b/ });
  // The picker's list is read when it opens and the server may not have noticed the new file yet: open it again until it lists it.
  await expect.poll(async () => {
    if (await mine.count()) return true;
    await page.keyboard.press('Escape');
    await page.getByTestId('from-handoff').click();
    await page.waitForTimeout(4000);
    return (await mine.count()) > 0;
  }, { timeout: 90_000, intervals: [500] }).toBe(true);
  await expect(mine.first()).toBeVisible();
  const undo2 = await keepOnly(list, '[data-testid="handoff-item"]', /\btest\b/);
  const pdlg = page.getByRole('dialog').last();
  await page.mouse.move(0, 0);
  await marked(page, pdlg, 'v2-handoff-step-from.png', [
    { target: list.getByTestId('handoff-item').first().getByRole('button', { name: 'Start from this' }), label: 'Start from this', shape: 'box', at: 'top-right' },
    { target: list.getByTestId('handoff-item').first().getByRole('button', { name: 'Show' }), label: 'Show', shape: 'box', at: 'top-left' },
  ], [list.getByTestId('handoff-item').first()], 4, 14);
  await undo2();
  await page.keyboard.press('Escape');
  await page.context().close();
});
