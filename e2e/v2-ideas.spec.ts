import { test, expect, type Page, type Browser } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost, TEST_PROJECT } from './helpers';

// The Future ideas window against the real service, on the test project's
// list (~/projects/test/.codeworks/ideas.md): added from Add window; ideas added, edited, moved and removed in the window
// land in the file; a Remove is undone and done again; Claude's suggestions written into the file show up by themselves,
// one is kept and one dropped; Send to Claude fills the message box without sending. The list shows in its own window
// only. The file and its kept versions are put back as they were, and the layout reset, afterwards.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `ideas check ${RUN}`;
const FILE = path.join(TEST_PROJECT, '.codeworks', 'ideas.md');
/** Where each change keeps the version it replaced: the ones this run makes are taken out afterwards. */
const HISTORY = path.join(TEST_PROJECT, '.codeworks', 'ideas-history');
const A = `Drag windows between monitors ${RUN}`;
const A2 = `Drag a window to the other monitor ${RUN}`;
const B = `Brainstorm window ${RUN}`;
const S1 = `Shortcut for Add window ${RUN}`;
const S2 = `Plan meter on the tab ${RUN}`;
const SEND = `Let's work on this idea from Future ideas: ${A2}\n\nBasic version first.\nDocking there later.`;
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';
/** The test project's list as it was before the run (null: there was none); put back afterwards. */
let before: string | null | undefined;
/** The kept versions there were before the run (null: no folder yet). */
let versionsBefore: string[] | null = null;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fileText = () => fs.readFileSync(FILE, 'utf8');

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test.afterAll(async ({ browser }) => {
  if (before !== undefined) {
    if (before === null) fs.rmSync(FILE, { force: true }); else fs.writeFileSync(FILE, before);
    if (versionsBefore === null) fs.rmSync(HISTORY, { recursive: true, force: true });
    else for (const f of fs.existsSync(HISTORY) ? fs.readdirSync(HISTORY) : []) if (!versionsBefore.includes(f)) fs.rmSync(path.join(HISTORY, f), { force: true });
  }
  const page = await newPage(browser);
  await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT').catch(() => undefined); // the Future ideas window floats in this folder's layout
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

test('setup: no list yet, and a test session', async ({ browser }) => {
  before = fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : null;
  versionsBefore = fs.existsSync(HISTORY) ? fs.readdirSync(HISTORY) : null;
  fs.rmSync(FILE, { force: true });
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux;
  sessionId = r.json.sessionId;
  await page.context().close();
});

test("Future ideas: add, edit, move, remove and undo; Claude's suggestions show up, one kept, one dropped; Send to Claude fills the message box unsent", async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Future ideas', exact: true }).click();
  const win = page.getByTestId('future-ideas');
  await expect(win).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('ideas-empty')).toContainText('No future ideas yet');
  await expect(win.getByTestId('ideas-path')).toHaveText(`Saved in ${FILE} (made when the first idea is added)`);

  const idea = (title: string) => win.locator(`[data-testid="idea"][data-title="${title}"]`);
  const titles = (group: 'mine' | 'suggested') => win.locator(`[data-testid="idea"][data-group="${group}"]`).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.title));
  const showDetails = async (title: string) => { if (!(await idea(title).getByTestId('idea-details').isVisible())) await idea(title).getByTestId('idea-toggle').click(); };
  const add = async (title: string, details: string, size: string) => {
    await win.getByRole('button', { name: 'Add idea' }).click();
    const d = page.getByRole('dialog', { name: 'Add idea' });
    await d.getByRole('textbox', { name: 'Idea title' }).fill(title);
    await d.getByRole('textbox', { name: 'Idea details' }).fill(details);
    await d.getByRole('textbox', { name: 'Idea size' }).fill(size);
    await d.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(d).toBeHidden();
    await expect(idea(title)).toBeVisible();
  };

  // Add: each idea lands in the file, at the end of his list, with its note.
  await add(A, 'Basic version first.\nDocking there later.', 'about 2 to 3 hours');
  expect(fileText()).toMatch(new RegExp(`\\n## ${esc(A)}\\n_Added \\d{4}-\\d{2}-\\d{2} by the owner · about 2 to 3 hours_\\n\\nBasic version first\\.\\nDocking there later\\.\\n`));
  expect(fileText()).toMatch(/^<!--\n/); // a new file says how it works
  await add(B, 'Ideas from a helper.', '');
  expect(await titles('mine')).toEqual([A, B]);
  await expect(idea(A).getByTestId('idea-note')).toHaveText(/^Added \d{4}-\d{2}-\d{2} by the owner · about 2 to 3 hours$/);

  // Edit.
  await showDetails(A);
  await idea(A).getByRole('button', { name: 'Edit', exact: true }).click();
  const ed = page.getByRole('dialog', { name: 'Edit idea' });
  await expect(ed.getByRole('textbox', { name: 'Idea details' })).toHaveValue('Basic version first.\nDocking there later.');
  await ed.getByRole('textbox', { name: 'Idea title' }).fill(A2);
  await ed.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(ed).toBeHidden();
  await expect(idea(A2)).toBeVisible();
  expect(fileText()).toContain(`\n## ${A2}\n_Added`);
  expect(fileText()).not.toContain(`## ${A}\n`);

  // Move: B goes above A2, in the window and in the file.
  await idea(B).getByRole('button', { name: 'Move up', exact: true }).click();
  await expect.poll(() => titles('mine')).toEqual([B, A2]);
  expect(fileText().indexOf(`## ${B}\n`)).toBeLessThan(fileText().indexOf(`## ${A2}\n`));

  // Claude writes two suggestions into the file: they show up by themselves, under his list.
  fs.appendFileSync(FILE, `\n## ${S1}\n_Suggested 2026-10-13 by Claude · about 30 minutes_\n\nCtrl+Shift+N opens Add window.\n\n## ${S2}\n_Suggested 2026-10-13 by Claude_\n`);
  await expect(idea(S1)).toBeVisible({ timeout: 15_000 });
  expect(await titles('suggested')).toEqual([S1, S2]);
  await expect(win.getByTestId('ideas-message')).toContainText('changed on disk');

  // Keep one: it moves to the end of his list, noted as Claude's. Drop the other, which asks first.
  await idea(S1).getByRole('button', { name: 'Keep', exact: true }).click();
  await expect.poll(() => titles('mine')).toEqual([B, A2, S1]);
  expect(fileText()).toMatch(new RegExp(`\\n## ${esc(S1)}\\n_Suggested 2026-10-13 by Claude, kept \\d{4}-\\d{2}-\\d{2} · about 30 minutes_\\n\\nCtrl\\+Shift\\+N opens Add window\\.\\n`));
  await idea(S2).getByRole('button', { name: 'Drop', exact: true }).click();
  await page.getByRole('dialog', { name: 'Drop suggestion' }).getByRole('button', { name: 'Drop', exact: true }).click();
  await expect(idea(S2)).toHaveCount(0);
  expect(fileText()).not.toContain(S2);

  // Remove, which asks first; Undo puts the list back as it was (the version before is kept in ideas-history), and it is
  // removed again.
  const remove = async () => {
    await showDetails(B);
    await idea(B).getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByRole('dialog', { name: 'Remove idea' }).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(idea(B)).toHaveCount(0);
    expect(fileText()).not.toContain(B);
  };
  await remove();
  await expect(win.getByTestId('ideas-undo')).toContainText(`Removed "${B}".`);
  await win.getByTestId('ideas-undo').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(idea(B)).toBeVisible();
  expect(await titles('mine')).toEqual([B, A2, S1]);
  expect(fileText()).toContain(`\n## ${B}\n`);
  expect(fs.readdirSync(HISTORY).length).toBeGreaterThan(0);
  await remove();
  expect(await titles('mine')).toEqual([A2, S1]);
  await showDetails(A2);
  await win.screenshot({ path: shot('v2-ideas.png') });

  // Send to Claude: the idea goes into the message box, and stays there unsent.
  await idea(A2).getByRole('button', { name: 'Send to Claude', exact: true }).click();
  const msgBox = page.locator('[data-view="conversation"] textarea');
  await expect(msgBox).toHaveValue(SEND, { timeout: 10_000 });
  await expect(win.getByTestId('ideas-message')).toContainText('The idea is in your message box (Conversation window).');
  await page.waitForTimeout(3000);
  await expect(msgBox).toHaveValue(SEND);
  const sent = await page.evaluate(async (id) => {
    const s = ((await (await fetch('/api/sessions')).json()).sessions as Array<{ id: string; status: string }>).find((x) => x.id === id);
    const h = await fetch(`/api/history/${encodeURIComponent(id)}`);
    return { status: s?.status ?? '', history: h.ok ? JSON.stringify(await h.json()) : '' };
  }, sessionId);
  expect(sent.status).not.toBe('working');
  expect(sent.history).not.toContain('from Future ideas');
  await msgBox.fill('');
  await page.context().close();
});
