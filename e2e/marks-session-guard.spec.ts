import { test, expect, type Browser, type Page } from '@playwright/test';
import { login, shot, markUp, clipAroundMarks } from './helpers';

// A marked-up picture for the session guard topic's walkthrough (web/src/help/topics/session-guard.md). Against the live service: Settings' Claude
// Code hooks card, cropped to its Session guard part (Status, Guard file, Install guard, Remove guard). Nothing is clicked:
// Install guard would change Claude Code's settings file for every session on this box (the owner installs it himself), so the
// buttons are only marked. The refusal of a command (walkthrough 3) and its red "refused" row in Activity (4) can't be shown
// without the guard installed, so those steps have no picture. Each badge is the number of the walkthrough step it shows.
const VP = { width: 5120, height: 1440 };
test.setTimeout(120_000);

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test('the Session guard part of the hooks card', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const part = page.locator('section[data-card="hooks"] [data-part="guard"]');
  await expect(part).toBeVisible({ timeout: 20_000 });
  const statusRow = part.locator('.set-row').first();
  await expect(statusRow).toContainText(/Off|On|Entry present/, { timeout: 20_000 });
  await part.scrollIntoViewIfNeeded();
  const install = part.getByRole('button', { name: /^(Install guard|Update guard)$/ });
  const remove = part.getByRole('button', { name: 'Remove guard' });
  const card = page.locator('section[data-card="hooks"]');
  const m = await markUp(page, [
    { target: statusRow, n: 1, shape: 'box', at: 'top-right', inside: true },
    { target: install, n: 2, shape: 'box', at: 'top-right' },
    { target: remove, n: 5, shape: 'box', at: 'top-right' },
  ], { within: card });
  try { await page.screenshot({ path: shot('v2-session-guard-step-card.png'), clip: await clipAroundMarks(m, card, [part], 4) }); } finally { await m.clear(); }
  await page.context().close();
});
