import { test, expect, type Page, type Browser } from '@playwright/test';
import { login, apiPost } from './helpers';

// Bug on an ended session started it, but its worksheet tab closed itself at once.
const VP = { width: 5120, height: 1440 };
const NAME = `resume check ${Date.now().toString(36)}`;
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

test('an ended session, resumed from Home, opens its worksheet and keeps it open', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  // One short exchange so the conversation is saved (an empty session can't be resumed), then end it.
  const conv = async () => { await page.getByRole('button', { name: 'Home', exact: true }).click(); };
  await page.waitForTimeout(3000);
  await apiPost(page, `/api/sessions/${tmuxName}/input`, { text: 'Reply with just: ok', submit: true });
  await expect.poll(async () => page.evaluate(async (id) => { const r = await fetch(`/api/history/${id}`); return r.ok ? ((await r.json()).messages ?? []).filter((m: { role: string }) => m.role === 'assistant').length : 0; }, sessionId), { timeout: 90_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  await conv();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.getByRole('button', { name: 'Resume', exact: true }).count(); }, { timeout: 60_000, intervals: [2000] }).toBeGreaterThan(0);
  await expect(row.getByRole('button', { name: 'Resume', exact: true })).toBeVisible({ timeout: 30_000 });
  await row.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(5000); // the old "ended" record must not close the new tab
  await expect(page.locator('[data-view="conversation"]')).toBeVisible();
  await expect(page.getByText('This session has ended')).toHaveCount(0);
  const live = await page.evaluate(async (id) => (await (await fetch('/api/sessions')).json()).sessions.find((s: { id: string }) => s.id === id), sessionId);
  tmuxName = live?.tmux ?? tmuxName;
  await page.context().close();
});

test('cleanup', async ({ browser }) => {
  const page = await newPage(browser);
  const live = await page.evaluate(async (id) => (await (await fetch('/api/sessions')).json()).sessions.find((s: { id: string }) => s.id === id), sessionId);
  if (live?.tmux) await apiPost(page, `/api/sessions/${live.tmux}`, {}, 'DELETE');
  await page.context().close();
});

// Serial mode skips the cleanup test after a failure: always end the test session here too (ending it twice is harmless).
test.afterAll(async ({ browser }) => {
  if (!tmuxName) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});
