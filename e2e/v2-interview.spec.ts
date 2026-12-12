import { execFileSync } from 'node:child_process';
import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost, TMUX_SOCKET, TEST_PROJECT, TEST_PROJECT_OPTION, noSnapshot } from './helpers';

// Interview mode (feature #4), against the real service and a real haiku session: Home › Interview me, the worksheet
// opens on the Interview window (and the project's saved layout is not touched), Claude asks one question at a time as
// big cards with a progress bar, one click answers, "Not sure, you decide" answers for the owner, Change sends a new answer
// for an earlier question, the spec builds up live, and once it is finished Send to planning has Claude write PLAN.md.
// Its pictures are crops of the dialog or the Interview window, never the whole page.
const VP = { width: 5120, height: 1440 };
const PROJECT = TEST_PROJECT;
const RUN = Date.now().toString(36);
const IDEA = `A one-page site that shows today's date in big text, run ${RUN}`;
test.setTimeout(900_000);
test.describe.configure({ mode: 'serial' });
// No failure screenshot or trace (playwright.config.ts would save both): they hold whole pages, and this spec starts on Home's project list.
test.use({ screenshot: 'off', trace: 'off' });

let tmuxName = '';
let specAbs = '';
const PLAN = path.join(PROJECT, 'PLAN.md');
let planBefore: Buffer | null = null;
let specsDirExisted = false;
const screen = () => (tmuxName ? execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' }) : '');

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const layoutOf = (page: Page) => page.evaluate(async (f) => JSON.stringify((await (await fetch(`/api/layouts?folder=${encodeURIComponent(f)}`)).json()).layout ?? null), PROJECT);

test.beforeAll(() => {
  try { planBefore = fs.readFileSync(PLAN); } catch { planBefore = null; }
  specsDirExisted = fs.existsSync(path.join(PROJECT, 'docs', 'specs'));
});

test('an interview from Home to a finished spec and Send to planning', async ({ browser }) => {
  const page = await newPage(browser);
  const layoutBefore = await layoutOf(page);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Interview me' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'Interview me' });
  await dlg.getByRole('combobox').first().click();
  await page.getByRole('option').filter({ hasText: TEST_PROJECT_OPTION }).click();
  await dlg.getByLabel('Your idea').fill(IDEA);
  await dlg.getByRole('radio', { name: /^Haiku/ }).check();
  await noSnapshot(dlg); // test sessions skip the snapshot
  await dlg.screenshot({ path: shot('v2-interview-dialog.png') });
  await dlg.getByRole('button', { name: 'Start the interview' }).click();
  await expect(dlg).toHaveCount(0);

  const view = page.locator('[data-testid="interview-view"]');
  await expect(view).toBeVisible({ timeout: 20_000 });
  const live = await page.evaluate(async (idea) => {
    const r = await (await fetch('/api/sessions')).json() as { sessions: Array<{ id: string; tmux?: string; interview?: { idea: string; spec: string } }> };
    return r.sessions.find((s) => s.interview?.idea === idea && s.tmux) ?? null;
  }, IDEA);
  expect(live).not.toBeNull();
  tmuxName = live!.tmux!;
  specAbs = live!.interview!.spec;
  expect(specAbs.startsWith(path.join(PROJECT, 'docs', 'specs') + '/')).toBe(true);
  // The worksheet: Interview window, Conversation and Terminal; the project's own saved layout is unchanged.
  await expect(page.locator('[data-dock-id][data-view="conversation"]')).toBeVisible();
  await expect(page.locator('[data-dock-id][data-view="terminal"]')).toBeVisible();

  // Question 1: one click on the recommended (first) option.
  const options = view.getByRole('radio');
  await expect(options.first()).toBeEnabled({ timeout: 240_000 });
  await expect(view.getByTestId('interview-progress')).toHaveText(/^Question 1 of about \d+/, { timeout: 15_000 });
  await view.screenshot({ path: shot('v2-interview-question.png') });
  const firstLabel = (await options.first().innerText()).split('\n')[0].trim();
  await options.first().click();
  await expect(view.getByTestId('interview-answered')).toHaveCount(1, { timeout: 60_000 });
  await expect(view.getByTestId('interview-answered').first()).toContainText(firstLabel);

  // Question 2: "Not sure, you decide".
  await expect(view.getByTestId('decide-for-me')).toBeEnabled({ timeout: 240_000 });
  await expect(view.getByTestId('interview-progress')).toHaveText(/^Question 2 of about \d+/);
  await view.getByTestId('decide-for-me').click();
  await expect(view.getByTestId('interview-answered')).toHaveCount(2, { timeout: 60_000 });
  await expect(view.getByTestId('interview-answered').nth(1)).toContainText('Not sure, you decide');

  // The spec exists and the owner sees it live.
  await expect(view.getByTestId('interview-spec')).toBeVisible({ timeout: 240_000 });
  await expect.poll(() => fs.existsSync(specAbs), { timeout: 60_000 }).toBe(true);

  // Change the first answer while question 3 is open: the question closes and the change arrives as the reply.
  // Claude decides whether a question is one choice (radio) or "pick any" (checkbox).
  await expect(view.getByRole('radio').or(view.getByRole('checkbox')).first()).toBeEnabled({ timeout: 240_000 });
  const first = view.getByTestId('interview-answered').first();
  await first.getByRole('button', { name: 'Change' }).click();
  await first.getByLabel(/^New answer for:/).fill(`Changed in run ${RUN}: both the shop floor and the office`);
  await first.getByRole('button', { name: 'Change answer' }).click();
  await expect(view.getByText('Sent. Claude will update the spec, then carry on.')).toBeVisible({ timeout: 30_000 });
  await expect.poll(screen, { timeout: 30_000 }).toMatch(new RegExp(`Changed in run ${RUN}`));
  await expect.poll(() => (fs.existsSync(specAbs) ? fs.readFileSync(specAbs, 'utf8') : ''), { timeout: 240_000 }).toMatch(/shop floor[^\n]*office|office[^\n]*shop floor/i);

  // Wrap it up from the Conversation window, then Send to planning.
  // Claude decides whether a question is one choice (radio) or "pick any" (checkbox).
  await expect(view.getByRole('radio').or(view.getByRole('checkbox')).first()).toBeEnabled({ timeout: 240_000 });
  const conv = page.locator('[data-dock-id][data-view="conversation"]');
  await conv.locator('textarea').fill('That is enough questions. Decide everything left yourself, finish the spec now and set its status line to "Status: finished". Ask nothing more.');
  await conv.getByRole('button', { name: 'Send' }).click();
  await expect(view.getByTestId('interview-finished')).toBeVisible({ timeout: 300_000 });
  await expect(view.getByTestId('interview-progress')).toHaveText(/^Finished/);
  await view.screenshot({ path: shot('v2-interview-finished.png') });
  await view.getByRole('button', { name: 'Send to planning' }).click();
  await expect(view.getByRole('button', { name: 'Sent to planning' })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => { try { const b = fs.readFileSync(PLAN); return planBefore ? !b.equals(planBefore) : b.length > 0; } catch { return false; } }, { timeout: 300_000 }).toBe(true);
  expect(fs.readFileSync(PLAN, 'utf8')).toMatch(/- \[ \]/);
  expect(await layoutOf(page)).toBe(layoutBefore);
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
  // Put the project back as it was.
  if (specAbs) fs.rmSync(specAbs, { force: true });
  if (!specsDirExisted) try { fs.rmdirSync(path.join(PROJECT, 'docs', 'specs')); } catch { /* not empty or gone */ }
  if (planBefore) fs.writeFileSync(PLAN, planBefore); else fs.rmSync(PLAN, { force: true });
});
