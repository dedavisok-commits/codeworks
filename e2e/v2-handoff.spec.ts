import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { login, apiPost, TEST_PROJECT } from './helpers';

// a button next to Upload that "sends a prompt telling the current session to write a file that creates
// a stopping point and a handoff, so we can start a new session and get away from a full context window".
const NAME = `handoff check ${Date.now().toString(36)}`;
const VP = { width: 1920, height: 1080 };
const DIR = path.join(TEST_PROJECT, '.codeworks');
test.setTimeout(300_000);

test('Handoff asks the session for a handoff file next to its checklist, and it gets written', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  const before = new Set(fs.existsSync(DIR) ? fs.readdirSync(DIR) : []);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'acceptEdits', snapshot: false, name: NAME });
  const tmux = r.json.tmux as string;
  let made: string[] = [];
  try {
    await page.reload();
    await page.getByRole('button', { name: 'New session' }).first().waitFor();
    await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
    const conv = page.locator('[data-dock-id][data-view="conversation"]');
    const box = conv.locator('textarea');
    await box.fill('a draft that Handoff must leave alone');
    await expect(conv.getByTestId('composer-handoff')).toBeEnabled({ timeout: 30_000 });
    await conv.getByTestId('composer-handoff').click();
    await expect(box).toHaveValue('a draft that Handoff must leave alone'); // the box is left as it was

    // The session writes handoff-YYYY-MM-DD-HHMM.md beside its checklist. In Accept edits mode it may ask before a command
    // (git status, say): this is the test's own session in the throwaway project, so those prompts get "Yes".
    const yes = conv.getByTestId('approval').locator('[data-testid="approval-choice"][data-label="Yes"]');
    await expect.poll(async () => {
      if (await yes.isVisible()) await yes.click().catch(() => {});
      made = (fs.existsSync(DIR) ? fs.readdirSync(DIR) : []).filter((f) => /^handoff-\d{4}-\d{2}-\d{2}-\d{4}\.md$/.test(f) && !before.has(f));
      return made.length;
    }, { timeout: 240_000, intervals: [2000] }).toBe(1);
    await expect.poll(() => fs.statSync(path.join(DIR, made[0])).size, { timeout: 60_000 }).toBeGreaterThan(200);
  } finally {
    for (const f of made) { try { fs.unlinkSync(path.join(DIR, f)); } catch { /* gone */ } }
    await apiPost(page, `/api/sessions/${tmux}`, {}, 'DELETE');
    await ctx.close();
  }
});
