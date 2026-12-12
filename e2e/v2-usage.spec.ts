import { HOME_PROFILE } from '../server/src/profile/home';
import { test, expect, type Page, type Browser } from '@playwright/test';
import { login, apiPost } from './helpers';

// Limit reset times by the meters; tokens used on the project (top bar chip and To-do & Plan window).
const VP = { width: 5120, height: 1440 };
const NAME = `usage check ${Date.now().toString(36)}`;
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });
let tmuxName = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test('setup', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  tmuxName = r.json.tmux;
  await page.context().close();
});

test('meters show when each limit resets; worksheet shows tokens used on its project', async ({ browser }) => {
  const page = await newPage(browser);
  // Reset times: "resets 1:10 PM · in 47m" (or "reset …" once passed, until new numbers arrive).
  const limits = await page.evaluate(async () => (await (await fetch('/api/limits')).json()).limits);
  if (limits?.fiveHour?.resetsAt) await expect(page.getByTestId('meter-5h')).toContainText(/reset/);
  if (limits?.week?.resetsAt) await expect(page.getByTestId('meter-week')).toContainText(/reset/);
  // Tokens: API, top bar chip, To-do & Plan window.
  const t = await page.evaluate(async () => (await (await fetch('/api/tokens?project=%2Fsrv%2Fwww%2Ftest')).json()));
  expect(t.project.total).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(page.getByTestId('project-tokens')).toContainText(/test tokens/);
  await expect(page.locator('[data-view="todo"]').getByTestId('token-summary')).toContainText('Total, all sessions');
  await page.context().close();
});

test('Tools & connectors window: connectors, skills, agents, and this server status', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.locator('[data-dock-id][data-view="status"]').getByRole('button', { name: 'Choose what this window shows' }).click();
  await page.getByRole('menuitem', { name: 'Tools & connectors' }).click();
  const view = page.getByTestId('tools-view');
  await expect(view).toBeVisible({ timeout: 20_000 });
  await expect(view.getByText('Skills', { exact: true })).toBeVisible();
  await expect(view.getByText('Agents', { exact: true })).toBeVisible();
  // OpenClaw's gateway, or one of the profile's own services (their name prefix, read from the home profile)
  const unitPrefix = HOME_PROFILE.extraUnitGlobs[0]?.replace(/\*$/, '');
  await expect(view.getByTestId('box-status')).toContainText(unitPrefix ? new RegExp(`OpenClaw gateway|${unitPrefix}`) : /OpenClaw gateway/);
  // Secrets never reach the page.
  const html = await view.innerHTML();
  expect(html).not.toMatch(/sk-ant-|Bearer |api[_-]?key=/i);
  await page.context().close();
});

test('cleanup', async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  await page.context().close();
});

// Serial mode skips the cleanup test after a failure: always end the test session here too (ending it twice is harmless).
test.afterAll(async ({ browser }) => {
  if (!tmuxName) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});
