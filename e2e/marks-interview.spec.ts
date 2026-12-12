import { execFileSync } from 'node:child_process';
import { test, expect, type Locator } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { apiPost, TMUX_SOCKET, TEST_PROJECT, noSnapshot } from './helpers';
import { newPage as newPageVP, marked, keepOnly, hideTemp } from './marks-kit-a';

// Marked-up pictures of Interview mode for its Help walkthrough (web/src/help/topics/interview.md).
// A real haiku interview in the test project, as v2-interview.spec.ts does: the dialog (step 1), the first question (3 to
// 5), an answered question with its Change button (6), the finished spec and Send to planning (7, 8). Send to planning is
// not pressed (it would have Claude write PLAN.md). The idea, the spec file and PLAN.md are put back afterwards. Pictures are
// crops of the dialog or of the Interview window only; each badge is the number of the walkthrough step it shows.
const PROJECT = TEST_PROJECT;
const RUN = Date.now().toString(36);
const IDEA = `A one-page site that shows today's date in big text, run ${RUN}`;
const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 2560, height: 1300 });
test.setTimeout(900_000);
test.describe.configure({ mode: 'serial' });
test.use({ trace: 'off' });

let tmuxName = '';
let specAbs = '';
const PLAN = path.join(PROJECT, 'PLAN.md');
let planBefore: Buffer | null = null;
let specsDirExisted = false;
const screen = () => (tmuxName ? execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' }) : '');

test.beforeAll(() => {
  try { planBefore = fs.readFileSync(PLAN); } catch { planBefore = null; }
  specsDirExisted = fs.existsSync(path.join(PROJECT, 'docs', 'specs'));
});

test('the dialog, the first question, Change, and the finished spec', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const card = page.getByTestId('new-project').locator('xpath=../..');
  await expect(card.getByRole('button', { name: 'Interview me' }).first()).toBeVisible({ timeout: 20_000 });
  const undo = await keepOnly(card, ':scope > div + div', 'test', 'span');
  await card.locator(':scope > div + div:not([data-e2e-hidden])').first().getByRole('button', { name: 'Interview me' }).click();
  await undo();
  const dlg = page.getByRole('dialog', { name: 'Interview me' });
  await expect(dlg).toBeVisible();
  await dlg.getByLabel('Your idea').fill(IDEA);
  await dlg.getByRole('radio', { name: /^Haiku/ }).check();
  await noSnapshot(dlg); // test sessions skip the snapshot
  await page.mouse.move(0, 0);
  await expect(dlg.getByRole('combobox').first()).toContainText('test');
  await marked(page, dlg, 'v2-interview-step-dialog.png', [
    { target: dlg.getByRole('combobox').first(), n: 1, shape: 'box', at: 'top-right' },
    { target: dlg.getByLabel('Your idea'), n: 1, shape: 'box', at: 'top-right' },
    { target: dlg.getByRole('radiogroup', { name: /Model/ }).or(dlg.getByRole('radio', { name: /^Haiku/ }).locator('xpath=../..')).first(), n: 1, shape: 'box', at: 'top-right' },
    { target: dlg.getByTestId('iv-coordinator').locator('xpath=../..'), n: 1, shape: 'box', at: 'top-right' }, // left unticked: this interview starts
    { target: dlg.getByRole('button', { name: 'Start the interview' }), n: 1, shape: 'box' },
  ], [dlg.getByRole('button', { name: 'Start the interview' })], 4);
  await dlg.getByRole('button', { name: 'Start the interview' }).click();
  await expect(dlg).toHaveCount(0);

  const frame = page.locator('[data-win-id][data-view="interview"]').first();
  const view = page.locator('[data-testid="interview-view"]');
  await expect(view).toBeVisible({ timeout: 20_000 });
  const live = await page.evaluate(async (idea) => {
    const r = await (await fetch('/api/sessions')).json() as { sessions: Array<{ id: string; tmux?: string; interview?: { idea: string; spec: string } }> };
    return r.sessions.find((s) => s.interview?.idea === idea && s.tmux) ?? null;
  }, IDEA);
  expect(live).not.toBeNull();
  tmuxName = live!.tmux!;
  specAbs = live!.interview!.spec;

  // Walkthrough 3 to 5: the first question, the bar above it, the spec on the right.
  const options = view.getByRole('radio');
  await expect(options.first()).toBeEnabled({ timeout: 240_000 });
  await expect(view.getByTestId('interview-progress')).toHaveText(/^Question 1 of about \d+/, { timeout: 15_000 });
  await expect(view.getByTestId('interview-spec')).toBeVisible({ timeout: 60_000 });
  await page.mouse.move(0, 0);
  const askBox = view.getByPlaceholder('Type something else…');
  const optionMarks = Array.from({ length: await options.count() }, (_, i) => ({ target: options.nth(i), n: i === 0 ? 3 : undefined, shape: 'box' as const, at: 'top-right' as const }));
  await marked(page, frame, 'v2-interview-step-question.png', [
    ...optionMarks,
    { target: askBox, n: 3, shape: 'box', at: 'bottom-right' },
    { target: view.getByTestId('decide-for-me'), n: 3, shape: 'box', at: 'bottom-left' },
    { target: view.getByRole('button', { name: "Don't answer" }), n: 3, shape: 'box', at: 'bottom-right' },
    { target: view.getByTestId('interview-progress'), n: 4, shape: 'box', at: 'top-right' },
    { target: view.getByTestId('interview-spec'), n: 5, shape: 'box', at: 'bottom-right', inside: true },
  ], [view.getByTestId('decide-for-me'), view.getByTestId('interview-progress'), view.getByTestId('interview-spec')], 4, 16);
  await options.first().click();
  await expect(view.getByTestId('interview-answered')).toHaveCount(1, { timeout: 60_000 });

  // Question 2: "Not sure, you decide"; then the spec, and the answers list with Change.
  await expect(view.getByTestId('decide-for-me')).toBeEnabled({ timeout: 240_000 });
  await view.getByTestId('decide-for-me').click();
  await expect(view.getByTestId('interview-answered')).toHaveCount(2, { timeout: 60_000 });
  await expect(view.getByTestId('interview-spec')).toBeVisible({ timeout: 240_000 });
  await expect(view.getByRole('radio').or(view.getByRole('checkbox')).first()).toBeEnabled({ timeout: 240_000 });
  const first = view.getByTestId('interview-answered').first();
  await first.getByRole('button', { name: 'Change' }).click();
  await first.getByLabel(/^New answer for:/).fill('Both the shop floor and the office');
  await page.mouse.move(0, 0);
  await marked(page, frame, 'v2-interview-step-change.png', [
    { target: first.getByRole('button', { name: 'Change answer' }), n: 6, shape: 'box', at: 'top-right' },
    { target: first.getByLabel(/^New answer for:/), n: 6, shape: 'box', at: 'top-right' },
  ], [first, view.getByTestId('interview-answered').nth(1)], 4, 16);
  await first.getByRole('button', { name: 'Change answer' }).click();
  await expect(view.getByText('Sent. Claude will update the spec, then carry on.')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => (fs.existsSync(specAbs) ? fs.readFileSync(specAbs, 'utf8') : ''), { timeout: 240_000 }).toMatch(/shop floor[^\n]*office|office[^\n]*shop floor/i);

  // Wrap it up from the Conversation window; the finished spec, and Send to planning (not pressed).
  await expect(view.getByRole('radio').or(view.getByRole('checkbox')).first()).toBeEnabled({ timeout: 240_000 });
  const conv = page.locator('[data-dock-id][data-view="conversation"]');
  await conv.locator('textarea').fill('That is enough questions. Decide everything left yourself, finish the spec now and set its status line to "Status: finished". Ask nothing more.');
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(view.getByTestId('interview-finished')).toBeVisible({ timeout: 300_000 });
  await expect(view.getByTestId('interview-progress')).toHaveText(/^Finished/);
  const send = view.getByRole('button', { name: /Send to planning/ });
  await expect(send).toBeEnabled({ timeout: 120_000 });
  // The green "Sent. Claude will update the spec…" line is left over from the answer changed earlier (step 6): the button
  // has not been pressed, so no picture shows it. A wider window lets the spec's "updated …" text show in full.
  const sentLine = view.getByText(/^Sent\./);
  if (await sentLine.count()) await hideTemp(sentLine);
  await page.setViewportSize({ width: 3100, height: 1300 });
  await page.waitForTimeout(800);
  await page.mouse.move(0, 0);
  const badge = frame.getByText('Finished', { exact: true }).first();
  await marked(page, frame, 'v2-interview-step-finished.png', [
    { target: view.getByTestId('interview-finished'), n: 7, shape: 'box', at: 'top-right' },
    { target: badge, n: 7, shape: 'box', at: 'top-left' },
    { target: send, n: 8, shape: 'box', at: 'bottom-right' },
  ], [view.getByTestId('interview-finished'), badge, view.getByTestId('interview-spec').locator('xpath=preceding-sibling::*[1]')], 4, 16);
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
  if (specAbs) fs.rmSync(specAbs, { force: true });
  if (!specsDirExisted) try { fs.rmdirSync(path.join(PROJECT, 'docs', 'specs')); } catch { /* not empty or gone */ }
  if (planBefore) fs.writeFileSync(PLAN, planBefore); else fs.rmSync(PLAN, { force: true });
});
void (null as unknown as Locator);
void screen;
