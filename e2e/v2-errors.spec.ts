import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { login, apiPost } from './helpers';

// Error inbox, end to end on the live service: a real PHP warning on the sandbox site (Apache :80, DocumentRoot
// ~/projects) lands in sandbox-error.log, CodeWorks picks it up, counts repeats, shows the code, hands it to Claude,
// and flags it when it comes back after being marked fixed.
const VP = { width: 5120, height: 1440 };
const TAG = `cwerr${Date.now().toString(36)}`;
const NAME = `errors ${TAG}`;
const PHP = `/srv/www/test/${TAG}.php`;
const PAGE = `http://192.168.200.100/test/${TAG}.php`; // the sandbox site only lets the LAN in
test.setTimeout(240_000);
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
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT');
const hit = async () => { const r = await fetch(PAGE); expect(r.status).toBe(200); };

/** Remove what this spec put in the owner's error inbox. */
async function forget() {
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(path.join(process.env.CODEWORKS_DATA_DIR ?? path.join(os.homedir(), '.codeworks'), 'codeworks.db'));
  try { db.pragma('busy_timeout = 5000'); db.prepare('DELETE FROM errors WHERE message LIKE ? OR file = ?').run(`%${TAG}%`, PHP); } finally { db.close(); }
}

test.afterAll(async ({ browser }) => {
  fs.rmSync(PHP, { force: true });
  await forget().catch(() => undefined);
  const page = await newPage(browser);
  await resetLayout(page).catch(() => undefined);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

test('a PHP warning shows once with its count, its code, and goes to Claude unsent', async ({ browser }) => {
  fs.writeFileSync(PHP, `<?php\n$parts = [];\n$x = $parts['${TAG}'];\necho "ok";\n`);
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 30_000 }).toBeGreaterThan(0);

  for (let i = 0; i < 3; i++) await hit();
  const find = () => page.evaluate(async (tag) => ((await (await fetch('/api/errors?status=all')).json()).items as Array<{ message: string; count: number }>).find((x) => x.message.includes(tag)), TAG);
  await expect.poll(async () => (await find())?.count ?? 0, { timeout: 30_000, intervals: [1000] }).toBe(3);

  // Open the worksheet and add the Error inbox window.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Error inbox' }).click();
  const inbox = page.getByTestId('error-inbox');
  await expect(inbox).toBeVisible();
  // The next test reopens the worksheet and needs this window in the folder's remembered layout. It is saved 800 ms
  // after the last change, and this test closes the page sooner than that: wait for the save.
  await expect.poll(() => page.evaluate(async () => ((await (await fetch('/api/layouts?folder=%2Fsrv%2Fwww%2Ftest')).json()).layout?.floats ?? [])
    .some((f: { view: string }) => f.view === 'errors')), { timeout: 10_000 }).toBe(true);
  const item = inbox.getByTestId('error-row').filter({ hasText: TAG });
  await expect(item).toContainText('PHP');
  await expect(item).toContainText('×3');
  await expect(item).toContainText('test');
  await item.click();
  await expect(inbox.getByTestId('error-message')).toContainText(`Undefined array key "${TAG}"`);
  await expect(inbox).toContainText(`${PHP}:3`);
  await expect(inbox.getByTestId('error-code')).toContainText(`$x = $parts['${TAG}'];`);
  // No picture here: this inbox is the whole box's list (other projects' errors too). marks-errors takes Help's
  // v2-error-inbox.png of the test project's errors only.

  // Fix with Claude: the whole story lands in this worksheet's message box, not sent.
  await inbox.getByTestId('fix-with-claude').click();
  const box = page.locator('[data-view="conversation"]').first().getByRole('textbox');
  await expect(box).toHaveValue(/Fix this error from CodeWorks' error inbox/);
  await expect(box).toHaveValue(new RegExp(`File: "${PHP.replace(/[.]/g, '\\.')}" line 3`)); // quoted: the path comes from a log
  await expect(box).toHaveValue(/>3 {2}\$x = \$parts/);
  const evs = await page.evaluate(async (id) => (await (await fetch(`/api/events?session=${id}&kind=prompt`)).json()), sessionId);
  expect((evs.events ?? evs).length).toBe(0);
  await box.fill('');
  await page.context().close();
});

test('marked fixed, it comes back when it happens again, and the title bar says so', async ({ browser }) => {
  test.skip(!tmuxName, 'needs the first test');
  const page = await newPage(browser);
  // The title-bar alert covers every error in the owner's live inbox that came back, not only this spec's, and a real one
  // may already be showing. So the checks are about this spec's error: the alert's tooltip lists each one that came
  // back ("<project>: <message>"), and only ours holds TAG.
  const ours = page.locator(`[data-testid="error-alert"][title*="${TAG}"]`);
  const othersBack = () => page.evaluate(async (tag) => ((await (await fetch('/api/errors/summary')).json()).cameBack as Array<{ message: string }>)
    .filter((x) => !x.message.includes(tag)).length, TAG);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
  const inbox = page.getByTestId('error-inbox');
  await expect(inbox).toBeVisible({ timeout: 20_000 });
  await inbox.getByTestId('error-row').filter({ hasText: TAG }).click();
  await inbox.getByRole('button', { name: 'Mark fixed' }).click();
  await expect(inbox.getByTestId('error-row').filter({ hasText: TAG })).toHaveCount(0); // gone from Open
  await expect(ours).toHaveCount(0);
  if (await othersBack() === 0) await expect(page.getByTestId('error-alert')).toHaveCount(0);
  // A repeat inside the first minute after "fixed" doesn't count (requests already in flight); after it, it comes back.
  await page.waitForTimeout(62_000);
  await hit();
  await expect(ours).toBeVisible({ timeout: 30_000 });
  const others = await othersBack();
  await expect(ours).toContainText(others === 0 ? 'Error came back' : `${others + 1} errors came back`);
  const item = inbox.getByTestId('error-row').filter({ hasText: TAG });
  await expect(item).toContainText('came back');
  await expect(item).toContainText('×4');
  // Ignoring it takes it out of the alert (which goes when nothing else came back).
  await item.click();
  await inbox.getByRole('button', { name: 'Ignore' }).click();
  await expect(ours).toHaveCount(0);
  if (await othersBack() === 0) await expect(page.getByTestId('error-alert')).toHaveCount(0);
  await page.context().close();
});
