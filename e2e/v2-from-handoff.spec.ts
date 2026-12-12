import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { login, TEST_PROJECT } from './helpers';

// 
const RUN = Date.now().toString(36);
const FILE = path.join(TEST_PROJECT, '.codeworks', `handoff-e2e-${RUN}.md`);
const VP = { width: 1920, height: 1080 };

test('Home › From handoff lists a handoff and opens New session in its folder, told to read it', async ({ browser }) => {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, `# E2E handoff ${RUN}\n\n## Next steps\n- [ ] nothing real\n`);
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  try {
    await login(page);
    await page.getByRole('button', { name: 'Home' }).first().click();
    await page.getByTestId('from-handoff').click();
    const item = page.getByTestId('handoff-item').filter({ hasText: `E2E handoff ${RUN}` });
    await expect(item).toHaveCount(1);
    await expect(item).toContainText('test');
    await item.getByRole('button', { name: 'Start from this' }).click();
    // New session opens with the handoff's folder and the first message; nothing is started until Start.
    const dlg = page.getByRole('dialog');
    await expect(dlg.getByText('Start a new Claude session')).toBeVisible();
    await expect(dlg.locator('textarea')).toHaveValue(new RegExp(`^Read ${FILE.replace(/[.]/g, '\\.')} first: it is the handoff from the session before this one\\.`));
    await expect(dlg.getByTestId('ns-folder')).toHaveText(/test/);
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally {
    fs.rmSync(FILE, { force: true });
    await ctx.close();
  }
});
