import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { login, apiPost, TEST_PROJECT } from './helpers';

// The Conversation window's Upload button opens a file picker and puts the picked files in the message box (desktop and
// tablet), and on a tablet the message box moves up when the on-screen keyboard appears.
const NAME = `upload check ${Date.now().toString(36)}`;
const VP = { width: 1480, height: 924 };
test.setTimeout(120_000);

test('Upload puts picked files in the message box; the message box stays on screen when the keyboard takes the bottom', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  const tmux = r.json.tmux as string;
  const saved: string[] = [];
  try {
    // As on a tablet: the Conversation window runs the full height of its column.
    await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: { cols: [
      { id: 'c1', size: 55, windows: [{ id: 'w1', view: 'conversation', size: 100, scale: 1 }] },
      { id: 'c2', size: 45, windows: [{ id: 'w2', view: 'terminal', size: 100, scale: 1 }] },
    ] } }, 'PUT');
    await page.reload();
    await page.getByRole('button', { name: 'New session' }).first().waitFor();
    await page.locator('tr', { hasText: NAME }).first().getByRole('button', { name: 'Open', exact: true }).click();
    const conv = page.locator('[data-dock-id][data-view="conversation"]');
    await expect(conv.getByTestId('composer-upload')).toBeVisible();

    // Upload: the file explorer's pick goes up with the session's files, and its path goes into the message box.
    await conv.getByTestId('composer-upload-input').setInputFiles([
      { name: `notes ${NAME}.txt`, mimeType: 'text/plain', buffer: Buffer.from('uploaded from the e2e\n') },
      { name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('89504e470d0a1a0a', 'hex') },
    ]);
    const box = conv.locator('textarea');
    await expect(box).toHaveValue(/\.codeworks\/uploads\/.*\.codeworks\/uploads\//, { timeout: 20_000 }); // both paths are in
    const value = await box.inputValue();
    for (const m of value.matchAll(/"([^"]+)"|(\/\S+)/g)) saved.push(m[1] ?? m[2]); // first, so the files are always cleaned up
    expect(saved).toHaveLength(2);
    expect(value).toMatch(/notes_upload_check_[a-z0-9]+\.txt/); // the server swaps spaces in file names for underscores
    for (const f of saved) { expect(f.startsWith(`${TEST_PROJECT}/`)).toBe(true); expect(fs.existsSync(f)).toBe(true); }

    // The on-screen keyboard: the page asks to be shrunk rather than covered, and in a shorter page the box is on screen.
    expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('interactive-widget=resizes-content');
    const kb = Math.round(VP.height * 0.6); // An on-screen keyboard takes about 40% of the screen in landscape
    await page.setViewportSize({ width: VP.width, height: kb });
    await page.waitForTimeout(400);
    const b = (await box.boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.y + b.height).toBeLessThanOrEqual(kb);
  } finally {
    for (const f of saved) { try { fs.unlinkSync(f); } catch { /* gone */ } }
    await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');
    await apiPost(page, `/api/sessions/${tmux}`, {}, 'DELETE');
    await ctx.close();
  }
});
