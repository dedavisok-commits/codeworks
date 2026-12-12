import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { login, shot, apiPost, TMUX_SOCKET } from './helpers';

// two Claude accounts (Main and claude2). A session started on claude2 reaches Claude's prompt with
// the flags CodeWorks sessions run with (auto mode, Bypass allowed, Remote Control), its tab says "· claude2", and the
// Conversation window's Account button moves the same conversation to Main and back. Costs two one-word Haiku answers
// per account. Needs claude2 signed in.
const VP = { width: 5120, height: 1440 };
const NAME = `accounts ${Date.now().toString(36)}`;
test.setTimeout(300_000);
let tmuxName = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const footer = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' });
type View = { id: string; tmux?: string; account?: string; status?: string; subagents?: unknown[] };
const viewOf = (page: Page, id: string) => page.evaluate(async (sid) => ((await (await fetch('/api/sessions')).json()).sessions as View[]).find((s) => s.id === sid) ?? null, id);
/** The pane's Claude process's config folder (its environment), as the account it really runs on. */
const paneAccount = () => {
  const pid = execFileSync('tmux', ['-L', TMUX_SOCKET, 'display-message', '-p', '-t', `=${tmuxName}:`, '#{pane_pid}'], { encoding: 'utf8' }).trim();
  const env = execFileSync('cat', [`/proc/${pid}/environ`], { encoding: 'utf8' }).split('\0');
  return env.some((e) => /^CLAUDE_CONFIG_DIR=.*\/\.claude2$/.test(e)) ? '2' : '1';
};

test('start on claude2, see it on the tab, move it to Main and back with the same conversation', async ({ browser }) => {
  const page = await newPage(browser);
  const accounts = await page.evaluate(async () => (await (await fetch('/api/accounts')).json()).accounts as Array<{ id: string; loggedIn: boolean }>);
  test.skip(!accounts.some((a) => a.id === '2' && a.loggedIn), 'claude2 is not signed in');
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'auto', allowBypass: true, remoteControl: true, snapshot: false, name: NAME, account: '2' });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  const sessionId = r.json.sessionId as string;
  expect(paneAccount()).toBe('2');
  // Ready for a message (no first-run screen in the way): it answers one.
  await expect.poll(footer, { timeout: 60_000 }).toMatch(/─{8,}/);
  await apiPost(page, `/api/sessions/${tmuxName}/input`, { text: 'Reply with only the word KIWI.', submit: true });
  await expect.poll(footer, { timeout: 90_000 }).toMatch(/KIWI/);
  expect((await viewOf(page, sessionId))?.account).toBe('2');

  // Its tab ends in "· claude2"; the Account button says claude2.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME });
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await expect(row.getByTestId('account-tag')).toHaveText('claude2');
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const tab = page.getByTestId('sheet-tab').filter({ hasText: NAME });
  await expect(tab.getByTestId('account-tag')).toHaveText('· claude2', { timeout: 20_000 });
  await tab.screenshot({ path: shot('v2-accounts-tab.png'), style: '[data-testid="account-tag"] { outline: 3px solid #ff00ff !important; outline-offset: 2px }' });
  const conv = page.locator('[data-dock-id][data-view="conversation"]');
  await expect(conv.getByTestId('account-button')).toContainText('claude2', { timeout: 20_000 });

  // Move to Main: same conversation (it still knows KIWI), now on Main.
  await expect.poll(async () => { const v = await viewOf(page, sessionId); return !!v?.status && v.status !== 'working' && v.subagents?.length === 0; }, { timeout: 60_000 }).toBe(true);
  await conv.getByTestId('account-button').screenshot({ path: shot('v2-accounts-button.png') });
  // A menu like Mode and Effort: the button is never greyed out, the menu item says why it can't move right now.
  await conv.getByTestId('account-button').click();
  const item = page.getByTestId('move-account-item');
  await expect(item).toBeVisible();
  await expect(item).toContainText('Move to Main');
  await expect(item).toBeEnabled();
  await page.locator('[role="menu"]').screenshot({ path: shot('v2-accounts-menu.png'), style: '[data-testid="move-account-item"] { outline: 3px solid #ff00ff !important; outline-offset: -3px }' });
  await item.click();
  const dlg = page.getByRole('dialog', { name: /Move this session to Main/ });
  await expect(dlg).toBeVisible();
  await dlg.screenshot({ path: shot('v2-accounts-move-dialog.png'), style: '[data-testid="move-account"] { outline: 3px solid #ff00ff !important; outline-offset: 3px }' });
  await page.getByTestId('move-account').click();
  await expect.poll(async () => (await viewOf(page, sessionId))?.account ?? '1', { timeout: 30_000 }).toBe('1');
  await expect.poll(async () => (await viewOf(page, sessionId))?.tmux ?? '', { timeout: 30_000 }).not.toBe('');
  tmuxName = (await viewOf(page, sessionId))!.tmux!;
  expect(paneAccount()).toBe('1');
  await expect.poll(footer, { timeout: 60_000 }).toMatch(/─{8,}/);
  await apiPost(page, `/api/sessions/${tmuxName}/input`, { text: 'Which word did you reply with before? Reply with only that word, in lower case.', submit: true });
  await expect.poll(footer, { timeout: 90_000 }).toMatch(/\bkiwi\b/);
  await expect(tab.getByTestId('account-tag')).toHaveCount(0);

  // And back to claude2 through the server, the same way.
  await expect.poll(async () => (await viewOf(page, sessionId))?.status, { timeout: 60_000 }).not.toBe('working');
  const back = await apiPost(page, `/api/sessions/${tmuxName}/move-account`, {});
  expect(back.status).toBe(200);
  expect(back.json.account).toBe('2');
  tmuxName = back.json.tmux;
  expect(paneAccount()).toBe('2');
  await expect.poll(footer, { timeout: 60_000 }).toMatch(/─{8,}/);
  await page.context().close();
});

test("the top bar's fuel gauge has a row for each account, and claude2's fills in by itself", async ({ browser }) => {
  const page = await newPage(browser);
  const accounts = await page.evaluate(async () => (await (await fetch('/api/accounts')).json()).accounts as Array<{ id: string; loggedIn: boolean }>);
  test.skip(!accounts.some((a) => a.id === '2' && a.loggedIn), 'claude2 is not signed in');
  const gauge = page.getByTestId('usage-meters');
  await expect(gauge.getByTestId('usage-row-1')).toBeVisible({ timeout: 30_000 });
  await expect(gauge.getByTestId('usage-row-2')).toBeVisible();
  // CodeWorks checks an account with no recent reading by itself (20 s after a start, then every 5 minutes).
  await expect(gauge.getByTestId('meter-5h-2')).toBeVisible({ timeout: 90_000 });
  await expect(gauge.getByTestId('meter-week-2')).toBeVisible();
  const box = await gauge.boundingBox();
  expect(box!.width).toBeLessThan(340); // about today's single meter pair: fits the tablet's top bar
  await gauge.screenshot({ path: shot('v2-accounts-gauge.png') });
  await gauge.click();
  await expect(page.getByText('Last 24 h on this machine')).toHaveCount(1, { timeout: 60_000 });
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT').catch(() => undefined);
  await page.context().close();
});
