import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { login, shot, apiPost, TMUX_SOCKET } from './helpers';

// A session's label says its folder ("test › e2e-sub"), a folder's
// sessions can be hidden and shown again, and a tab's × closes only the tab (the session keeps running).
const VP = { width: 5120, height: 1440 };
const SUB = '/srv/www/test/e2e-sub';
const NAME_FREE = 'e2e-sub'; // no custom name: the label is the folder form
test.setTimeout(240_000);
let tmuxName = '';
let sessionId = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const footer = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' });
type View = { id: string; tmux?: string; status?: string; hidden?: boolean };
const viewOf = (page: Page, id: string) => page.evaluate(async (sid) => ((await (await fetch('/api/sessions')).json()).sessions as View[]).find((s) => s.id === sid) ?? null, id);

test('folder label, hide a folder and show it again, and the tab × closes only the tab', async ({ browser }) => {
  fs.mkdirSync(SUB, { recursive: true });
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: SUB, model: 'haiku', permissionMode: 'manual', snapshot: false });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  // One short message, so the conversation is saved and Home lists it.
  await expect.poll(footer, { timeout: 60_000 }).toMatch(/─{8,}/);
  await apiPost(page, `/api/sessions/${tmuxName}/input`, { text: 'Reply with only the word KIWI.', submit: true });
  await expect.poll(footer, { timeout: 90_000 }).toMatch(/KIWI/);

  // Its tab is labelled with the folder below the project.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME_FREE });
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.first().getByRole('button', { name: /^(Open|Resume)/ }).first().click();
  const tab = page.getByTestId('sheet-tab').filter({ hasText: 'test › e2e-sub' });
  await expect(tab).toHaveCount(1, { timeout: 20_000 });
  await tab.hover();
  await tab.screenshot({ path: shot('v2-hide-tab-label.png'), style: '[data-testid="tab-close"] { outline: 3px solid #ff00ff !important; outline-offset: 2px }' });

  // The × closes the tab only: the session keeps running.
  await tab.getByTestId('tab-close').click();
  await expect(tab).toHaveCount(0);
  const v = await viewOf(page, sessionId);
  expect(v?.tmux).toBe(tmuxName);
  expect(v?.status).not.toBe('done');

  // Hide the folder: the session leaves Home's lists; Show them brings it back; Unhide clears it.
  const hide = await apiPost(page, '/api/hidden/folders', { path: SUB, below: false, hidden: true }, 'PUT');
  expect(hide.status).toBe(200);
  await expect.poll(async () => (await viewOf(page, sessionId))?.hidden ?? false, { timeout: 15_000 }).toBe(true);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.locator('tr', { hasText: NAME_FREE })).toHaveCount(0, { timeout: 20_000 });
  const toggle = page.getByTestId('home-show-hidden');
  await expect(toggle).toBeVisible();
  // The switch with its words ("1 hidden · Show them"), marked: a clip around it, nothing else of the page.
  const tb = (await toggle.boundingBox())!;
  await page.addStyleTag({ content: '[data-testid="home-show-hidden"] { outline: 3px solid #ff00ff !important; outline-offset: 3px }' });
  await page.screenshot({ path: shot('v2-hide-show-toggle.png'), clip: { x: Math.max(0, tb.x - 12), y: Math.max(0, tb.y - 10), width: 360, height: tb.height + 20 } });
  await toggle.click();
  await expect(page.locator('tr', { hasText: NAME_FREE }).first()).toBeVisible({ timeout: 20_000 });
  expect((await viewOf(page, sessionId))?.status).not.toBe('done'); // hiding never stopped it
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  await apiPost(page, '/api/hidden/folders', { path: SUB, below: false, hidden: false }, 'PUT').catch(() => undefined);
  await page.evaluate(() => { try { localStorage.removeItem('cw-show-hidden'); } catch { /* none */ } });
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT').catch(() => undefined);
  await page.context().close();
  try { fs.rmSync(SUB, { recursive: true, force: true }); } catch { /* left */ }
});
