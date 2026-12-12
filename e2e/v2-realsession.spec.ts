import { execFileSync } from 'node:child_process';
import { test, expect, type Page, type Browser } from '@playwright/test';
import { login, shot, apiPost, TMUX_SOCKET, TEST_PROJECT_OPTION, noSnapshot, CLEAN_COPY } from './helpers';

// The 1.x realsession.spec, ported to 2.0 and slimmed to one cheap haiku turn: a real Claude session started from
// Home's New session dialog and driven from the Conversation window. (The 1.x run also had Claude spawn two subagents,
// edit a file and hit a permission prompt on Sonnet; that part is left out to keep the suite cheap and fast.)
const VP = { width: 5120, height: 1440 };
const NAME = `real check ${Date.now().toString(36)}`; // unique per run: ended rows from earlier runs share the old name
// The answer appears nowhere in the prompt, so seeing it in the Conversation window means Claude replied.
const A = 1000 + Math.floor(Math.random() * 8000);
let B = 1000 + Math.floor(Math.random() * 8000);
while (`${A}${B}`.includes(String(A + B))) B++;
const SUM = A + B;
const PROMPT = `What is ${A} + ${B}? Reply with only the number. Do not use any tools.`;
const ANSWER = new RegExp(`\\b${String(SUM).replace(/\B(?=(\d{3})+$)/g, ',?')}\\b`); // 5555 or 5,555
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let ended = false;
const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' });

type Live = { id: string; tmux?: string; name?: string; model?: string; permissionMode?: string };
/** Our session, as the server lists it (found by its unique name). */
const findLive = (page: Page) => page.evaluate(async (name) => {
  const r = await (await fetch('/api/sessions')).json() as { sessions: Live[] };
  return r.sessions.find((s) => s.name === name && s.tmux) ?? null;
}, NAME);

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test('a real session: New session dialog → prompt from the Conversation window → reply, working → idle, Activity', async ({ browser }) => {
  const page = await newPage(browser);
  // Start it from Home's New session dialog: test project, Haiku, "Ask me first", no snapshot.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'New session' }).first().click();
  const dlg = page.getByRole('dialog', { name: /new Claude session/i });
  await dlg.getByRole('combobox').first().click();
  await page.getByRole('option').filter({ hasText: TEST_PROJECT_OPTION }).click();
  await dlg.getByLabel(/^Name/).fill(NAME);
  await dlg.getByRole('radio', { name: /^Haiku/ }).check();
  await dlg.getByRole('radio', { name: 'Ask me first', exact: true }).check();
  const low = dlg.getByRole('radio', { name: 'Low', exact: true }); // the Effort choice, where the build has it
  if (await low.count()) await low.check();
  await noSnapshot(dlg);
  if (!CLEAN_COPY) await expect(dlg.getByRole('checkbox', { name: /Skip the snapshot/ })).not.toBeChecked();
  await dlg.getByRole('checkbox', { name: /Remote Control/ }).setChecked(false);
  await dlg.getByRole('button', { name: 'Start session' }).click();
  await expect(dlg).toHaveCount(0);

  // Its worksheet opens at once.
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => findLive(page), { timeout: 20_000 }).not.toBeNull();
  const live = (await findLive(page))!;
  tmuxName = live.tmux!;
  expect(live.model).toMatch(/haiku/);
  expect(live.permissionMode).toBe('manual');
  await expect.poll(screen, { timeout: 30_000 }).toMatch(/─{8,}/); // Claude's input box is up
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();

  // Record every status this session goes through, as the app sees it.
  await page.evaluate((id) => {
    const w = window as unknown as { __statuses: string[]; __cwStore: { getState(): { sessions: Array<{ id: string; status: string }> }; subscribe(f: () => void): () => void } };
    w.__statuses = [];
    let last = '';
    const rec = () => { const s = w.__cwStore.getState().sessions.find((x) => x.id === id); if (s && s.status !== last) { last = s.status; w.__statuses.push(s.status); } };
    rec();
    w.__cwStore.subscribe(rec);
  }, live.id);
  const statuses = () => page.evaluate(() => (window as unknown as { __statuses: string[] }).__statuses);

  // Send a prompt from the Conversation window's message box.
  const conv = page.locator('[data-dock-id][data-view="conversation"]');
  await conv.locator('textarea').fill(PROMPT);
  await conv.getByRole('button', { name: 'Send' }).click();
  await expect(conv.locator('textarea')).toHaveValue('');

  // The reply shows in the Conversation window.
  await expect(conv.getByText(ANSWER)).toBeVisible({ timeout: 90_000 });
  await expect(conv.getByRole('button', { name: 'Copy message' }).first()).toBeVisible();
  // Status went working → idle, and the Status window says Idle.
  await expect.poll(async () => { const s = await statuses(); return s.includes('working') && s[s.length - 1] === 'idle' && s.lastIndexOf('idle') > s.indexOf('working'); }, { timeout: 60_000 }).toBe(true);
  await expect(page.locator('[data-dock-id][data-view="status"]').getByText('Idle', { exact: true })).toBeVisible();
  // The Activity window shows the prompt event.
  await expect(page.locator('[data-dock-id][data-view="activity"]').getByText(`Prompt: ${PROMPT}`)).toBeVisible({ timeout: 20_000 });
  // Only the Conversation window: a whole page can show other projects' names.
  await conv.screenshot({ path: shot('v2-realsession.png') });
  // The Status and Activity help topics get a picture of their own window (both show only this session).
  // Once the bridge has checked in (every 15 s), so the Heard line shows both.
  const statusWin = page.locator('[data-dock-id][data-view="status"]');
  await expect(statusWin.getByText(/bridge \d+ s ago/)).toBeVisible({ timeout: 45_000 });
  await statusWin.screenshot({ path: shot('v2-status.png') });
  await page.locator('[data-dock-id][data-view="activity"]').screenshot({ path: shot('v2-activity.png') });
  await page.context().close();
});

async function endSession(browser: Browser) {
  if (ended) return;
  const page = await newPage(browser);
  const tmux = tmuxName || (await findLive(page))?.tmux; // a failure may have come before we learned its tmux name
  if (tmux) await apiPost(page, `/api/sessions/${tmux}`, {}, 'DELETE');
  ended = true;
  await page.context().close();
}

test('cleanup: end the test session', async ({ browser }) => { await endSession(browser); });
// Serial mode skips the remaining tests (this cleanup too) after a failure; afterAll still ends the session.
test.afterAll(async ({ browser }) => { await endSession(browser); });
