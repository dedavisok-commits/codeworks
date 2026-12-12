import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { login, shot, apiPost } from './helpers';

// Clipboard history on the live service, at 5120×1440 (the page is zoomed 1.2×, which moves fixed popups).
const VP = { width: 5120, height: 1440 };
const TAG = `cwclip${Date.now().toString(36)}`;
const NAME = `clipboard ${TAG}`;
const TRANSCRIPTS = path.join(os.homedir(), '.claude', 'projects', '-srv-www-test');
test.setTimeout(180_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

/** Remove every history item this spec made (they all contain TAG). */
async function cleanHistory(page: Page) {
  const items = await page.evaluate(async () => (await (await fetch('/api/clipboard')).json()).items as Array<{ id: number }>);
  for (const it of items) {
    const text = await page.evaluate(async (id) => (await (await fetch(`/api/clipboard/${id}`)).json()).text as string, it.id);
    if (text?.includes(TAG)) await apiPost(page, `/api/clipboard/${it.id}`, {}, 'DELETE');
  }
}

/** Specs share ~/projects/test's remembered worksheet layout: start and end from the default one. */
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: '/srv/www/test', layout: null }, 'PUT');

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page).catch(() => undefined);
  await cleanHistory(page).catch(() => undefined);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

async function openSheet(page: Page) {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-view="conversation"]').first();
  await expect(conv).toBeVisible({ timeout: 20_000 });
  return conv;
}

test('a copied code block is in the list, and picking it pastes at the message box cursor without sending', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  // Write into the transcript only once Claude has started: a transcript that already exists at launch makes
  // `claude --session-id` refuse the id and exit.
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 30_000 }).toBeGreaterThan(0);
  fs.mkdirSync(TRANSCRIPTS, { recursive: true });
  fs.appendFileSync(path.join(TRANSCRIPTS, `${sessionId}.jsonl`), JSON.stringify({
    type: 'assistant', sessionId, cwd: '/srv/www/test', timestamp: new Date().toISOString(),
    message: { id: `msg_${TAG}`, role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: `Run this:\n\n\`\`\`bash\nnpm run build # ${TAG}\n\`\`\`` }] },
  }) + '\n');
  const conv = await openSheet(page);

  // Copy the code block with its Copy button.
  await expect(conv.getByText(`npm run build # ${TAG}`)).toBeVisible({ timeout: 20_000 });
  await conv.getByTitle('Copy this block').click();

  // Put the cursor in the middle of a half-typed message, then open the list from the message box's Clipboard button.
  const box = conv.getByRole('textbox');
  await box.fill('First:  then commit');
  await box.evaluate((el: HTMLTextAreaElement) => { el.focus(); el.setSelectionRange(7, 7); });
  const btn = conv.getByRole('button', { name: 'Clipboard', exact: true });
  await btn.click();
  const panel = page.getByRole('dialog', { name: 'Clipboard history' });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('paste it into the message box');
  // It opens right above the button (the page zoom is accounted for).
  const [pb, bb] = [await panel.boundingBox(), await btn.boundingBox()];
  expect(Math.abs(pb!.x - bb!.x)).toBeLessThan(20);
  expect(Math.abs(pb!.y + pb!.height - bb!.y)).toBeLessThan(20);
  const item = panel.getByTestId('clip-item').filter({ hasText: TAG }).first();
  await expect(item).toContainText('Conversation');
  // The picture: the list alone, with only this spec's item in it (the others are what the owner copied, and could name
  // anything); the page around it is left out.
  await item.evaluate((el) => el.setAttribute('data-e2e-keep', ''));
  await panel.screenshot({ path: shot('v2-clipboard.png'), style: '[data-cw-clipboard] [role="listbox"] > :not([data-e2e-keep]) { display: none !important }' }); // the Pinned and Recent labels too
  await item.evaluate((el) => el.removeAttribute('data-e2e-keep'));
  await item.click();
  await expect(panel).toBeHidden();
  await expect(box).toHaveValue(`First: npm run build # ${TAG} then commit`);
  const evs = await page.evaluate(async (id) => (await (await fetch(`/api/events?session=${id}&kind=prompt`)).json()), sessionId);
  expect((evs.events ?? evs).length).toBe(0); // nothing was sent
  await box.fill('');

  // Typing in the box and copying with Ctrl+C records it as "Message box".
  await box.fill(`selected words ${TAG}`);
  await box.evaluate((el: HTMLTextAreaElement) => el.select());
  await page.keyboard.press('Control+c');
  await btn.click();
  await expect(panel.getByTestId('clip-item').first()).toContainText(`selected words ${TAG}`);
  await expect(panel.getByTestId('clip-item').first()).toContainText('Message box');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await box.fill('');
  await page.context().close();
});

test('passwords and keys are hidden until Show; search, pin and remove work from the title-bar button', async ({ browser }) => {
  const page = await newPage(browser);
  await apiPost(page, '/api/clipboard', { text: `DB_PASSWORD=Sup3rS3cret-${TAG}`, source: 'notepad' });
  await apiPost(page, '/api/clipboard', { text: `plain note ${TAG}`, source: 'notepad' });
  await page.getByTestId('clipboard-open').click();
  const panel = page.getByRole('dialog', { name: 'Clipboard history' });
  await expect(panel).toBeVisible();
  await panel.getByPlaceholder('Search what you copied…').fill(TAG);
  const plain = panel.getByTestId('clip-item').filter({ hasText: `plain note ${TAG}` });
  await expect(plain).toHaveCount(1);
  // The secret doesn't match a search on its text, and its row shows nothing of it.
  await panel.getByPlaceholder('Search what you copied…').fill('');
  const secret = panel.getByTestId('clip-item').filter({ hasText: 'Hidden: looks like a password or key' }).first();
  await expect(secret).toBeVisible();
  expect(await panel.innerText()).not.toContain('Sup3rS3cret');
  await secret.getByRole('button', { name: 'Show' }).click();
  await expect(panel).toContainText(`DB_PASSWORD=Sup3rS3cret-${TAG}`);

  // Pin → it moves to a Pinned group at the top; unpin; remove.
  await plain.getByRole('button', { name: 'Pin' }).click();
  await expect(panel.getByText('Pinned', { exact: true })).toBeVisible();
  await expect(panel.getByTestId('clip-item').first()).toContainText(`plain note ${TAG}`);
  await panel.getByTestId('clip-item').first().getByRole('button', { name: 'Unpin' }).click();
  await expect(panel.getByText('Pinned', { exact: true })).toBeHidden();
  await panel.getByTestId('clip-item').filter({ hasText: `plain note ${TAG}` }).getByRole('button', { name: 'Remove' }).click();
  await expect(panel.getByTestId('clip-item').filter({ hasText: `plain note ${TAG}` })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.context().close();
});

test('the terminal right-click menu opens the list and a pick is pasted into the terminal', async ({ browser }) => {
  test.skip(!tmuxName, 'needs the session from the first test');
  const page = await newPage(browser);
  await apiPost(page, '/api/clipboard', { text: `echo ${TAG}`, source: 'other' });
  await openSheet(page);
  const term = page.locator('[data-view="terminal"] .xterm').first();
  await expect(term).toBeVisible({ timeout: 20_000 }); // the default worksheet has a Terminal window
  await term.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Clipboard history…' }).click();
  const panel = page.getByRole('dialog', { name: 'Clipboard history' });
  await expect(panel).toContainText('paste it into the terminal');
  await panel.getByTestId('clip-item').filter({ hasText: `echo ${TAG}` }).first().click();
  await expect(panel).toBeHidden();
  await expect.poll(async () => page.evaluate(async (t) => (await (await fetch(`/api/sessions/${t}/screen`)).json()).text as string, tmuxName), { timeout: 15_000 }).toContain(`echo ${TAG}`);
  await page.context().close();
});
