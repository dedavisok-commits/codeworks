import { test, expect, type Page, type Browser } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost, TEST_PROJECT } from './helpers';

// The Notepad window, against the real service: notes are files in <project>/.codeworks/notes/, saved as you type,
// reloaded when Claude changes them, never overwritten silently, and handed to Claude through the message box.
const VP = { width: 5120, height: 1440 };
const PROJECT = TEST_PROJECT;
const RUN = Date.now().toString(36);
const NOTE = `e2e note ${RUN}`;
const NOTE2 = `e2e renamed ${RUN}`;
const NOTES = path.join(PROJECT, '.codeworks', 'notes');
const EXPORT = `docs/e2e-note-${RUN}.md`;
const NAME = `notepad check ${RUN}`;
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
const noteFile = (n: string) => path.join(NOTES, `${n}.md`);

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test.afterAll(async ({ browser }) => {
  for (const f of [noteFile(NOTE), noteFile(NOTE2), path.join(PROJECT, EXPORT)]) fs.rmSync(f, { force: true });
  const page = await newPage(browser);
  await apiPost(page, '/api/layouts', { folder: PROJECT, layout: null }, 'PUT').catch(() => undefined); // the Notepad window floats in this folder's layout
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

test('setup: a test session', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  await page.context().close();
});

test('Notepad: new note, saves as you type, reloads changes made on disk, keeps mine on a clash, gives it to Claude, save as, rename, delete', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Notepad' }).click();
  const pad = page.getByTestId('notepad');
  await expect(pad).toBeVisible({ timeout: 20_000 });
  const status = pad.getByTestId('notepad-status');
  const box = pad.getByRole('textbox', { name: 'Note text' });

  // New note, typed, saved by itself.
  await pad.getByRole('button', { name: 'New', exact: true }).click();
  const nd = page.getByRole('dialog', { name: 'New note' });
  await nd.getByRole('textbox', { name: 'Note name' }).fill(NOTE);
  await nd.getByRole('button', { name: 'Create' }).click();
  await expect(pad.getByRole('combobox', { name: 'Note' })).toHaveValue(NOTE);
  await box.click();
  await box.pressSequentially('Rules tab first\nthen nudges');
  await expect(status).toHaveText('Saved', { timeout: 10_000 });
  expect(fs.readFileSync(noteFile(NOTE), 'utf8')).toBe('Rules tab first\nthen nudges');

  // Claude edits the file: the window reloads it.
  fs.writeFileSync(noteFile(NOTE), 'Rules tab first\nthen nudges\nClaude: done the rules tab');
  await expect(box).toHaveValue(/Claude: done the rules tab/, { timeout: 15_000 });
  await expect(pad.getByTestId('notepad-message')).toContainText('changed on disk');

  // A clash: typed here while the file changed on disk. Nothing is overwritten until the owner picks; Keep mine wins.
  await box.click();
  await box.press('End');
  await box.pressSequentially(' (mine)');
  fs.writeFileSync(noteFile(NOTE), 'someone else');
  await expect(pad.getByTestId('notepad-conflict')).toBeVisible({ timeout: 10_000 });
  expect(fs.readFileSync(noteFile(NOTE), 'utf8')).toBe('someone else');
  await pad.getByTestId('notepad-conflict').getByRole('button', { name: 'Keep mine' }).click();
  await expect(status).toHaveText('Saved', { timeout: 10_000 });
  expect(fs.readFileSync(noteFile(NOTE), 'utf8')).toMatch(/Claude: done the rules tab \(mine\)$/);
  await pad.screenshot({ path: shot('v2-notepad.png') });

  // Give to Claude: the note's path goes into the message box (not sent).
  await pad.getByRole('button', { name: 'Give to Claude' }).first().click();
  const msgBox = page.locator('[data-view="conversation"] textarea');
  await expect(msgBox).toHaveValue(new RegExp(`"${noteFile(NOTE).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"`), { timeout: 10_000 });
  await msgBox.fill('');

  // Save as file: a copy in the project.
  await pad.getByRole('button', { name: 'Save as file…' }).click();
  const ex = page.getByRole('dialog', { name: 'Save as file' });
  await ex.getByRole('textbox', { name: 'File path' }).fill(EXPORT);
  await ex.getByRole('button', { name: 'Save copy' }).click();
  await expect(pad.getByTestId('notepad-message')).toContainText('Saved a copy as');
  expect(fs.readFileSync(path.join(PROJECT, EXPORT), 'utf8')).toMatch(/\(mine\)$/);

  // Rename, then delete.
  await pad.getByRole('button', { name: 'Rename' }).click();
  const rd = page.getByRole('dialog', { name: 'Rename note' });
  await rd.getByRole('textbox', { name: 'Note name' }).fill(NOTE2);
  await rd.getByRole('button', { name: 'Rename' }).click();
  await expect(pad.getByRole('combobox', { name: 'Note' })).toHaveValue(NOTE2);
  expect(fs.existsSync(noteFile(NOTE))).toBe(false);
  expect(fs.existsSync(noteFile(NOTE2))).toBe(true);
  await pad.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete note' }).getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => fs.existsSync(noteFile(NOTE2))).toBe(false);
  await page.context().close();
});
