import { test, expect } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT } from './helpers';

test.setTimeout(180000);
const NAME = `win check ${Date.now().toString(36)}`;
// CodeWorks 2.0 at a monitor size: Home, then a session opened as a worksheet. The pictures are crops of the
// test project only: Home's project list and the other sessions name other projects, so the session
// opened is this spec's own one in the test project, and it ends afterwards.
test('2.0 at 5120x1440: Home and a Sessions worksheet', async ({ browser }) => {
  const vp = { width: 5120, height: 1440 };
  const ctx = await browser.newContext({ viewport: vp, screen: vp, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.addInitScript(() => { sessionStorage.clear(); });
  await login(page);
  let tmuxName = '';
  try {
    await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT'); // the default worksheet, with its Conversation window
    const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
    expect(r.status).toBe(200);
    tmuxName = r.json.tmux;
    await page.waitForTimeout(2500);
    // The test project's own row in Home's Projects card (the deepest block holding its name and an Interview me button).
    const testRow = page.locator('div', { has: page.getByText('test', { exact: true }) }).filter({ has: page.getByRole('button', { name: 'Interview me' }) }).last();
    await expect(testRow).toBeVisible({ timeout: 20_000 });
    await testRow.screenshot({ path: shot('v2-home.png') });
    const row = page.locator('tr', { hasText: NAME }).first();
    await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
    await row.getByRole('button', { name: 'Open', exact: true }).click();
    const conv = page.locator('[data-dock-id][data-view="conversation"]').first();
    await expect(conv).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(4000);
    await conv.screenshot({ path: shot('v2-sessions.png') }); // the test session's Conversation window
    expect(errs).toEqual([]);
  } finally {
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
    await ctx.close();
  }
});
