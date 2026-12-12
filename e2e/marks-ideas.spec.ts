import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { newPage, resetLayout, startSession, endSession, openWorksheet, addWindow, sizeFloat, region, regionOf, clearRegions, marked, apiPost, TEST_PROJECT, RUN } from './marks-kit-b';

// Marked-up pictures of the Future ideas window for its Help walkthrough (web/src/help/topics/ideas.md), the owner
// Against the live service, in a
// haiku session of its own in the test project, on the test project's own list (its file is put back as it was, with the
// kept versions this run made taken out). Nothing here needs Claude: Claude's suggestions are played by this spec writing
// them into the file. Every picture is a crop of the Future ideas window, one of its dialogs, or the Conversation
// window's message box; each badge is the number of the walkthrough step it shows.
const NAME = `ideas marks ${RUN}`;
const FILE = path.join(TEST_PROJECT, '.codeworks', 'ideas.md');
const HISTORY = path.join(TEST_PROJECT, '.codeworks', 'ideas-history');
const A = 'Drag windows between monitors';
const B = 'Brainstorm window';
const C = 'Quick capture from the phone';
const S1 = 'Shortcut for Add window';
const S2 = 'Plan meter on the tab';
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';
let before: string | null | undefined;
let versionsBefore: string[] | null = null;

test.afterAll(async ({ browser }) => {
  if (before !== undefined) {
    if (before === null) fs.rmSync(FILE, { force: true }); else fs.writeFileSync(FILE, before);
    if (versionsBefore === null) fs.rmSync(HISTORY, { recursive: true, force: true });
    else for (const f of fs.existsSync(HISTORY) ? fs.readdirSync(HISTORY) : []) if (!versionsBefore.includes(f)) fs.rmSync(path.join(HISTORY, f), { force: true });
  }
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('setup: no list yet, and a haiku session in the test project', async ({ browser }) => {
  before = fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : null;
  versionsBefore = fs.existsSync(HISTORY) ? fs.readdirSync(HISTORY) : null;
  fs.rmSync(FILE, { force: true });
  const page = await newPage(browser);
  await resetLayout(page);
  // A test copy's stand-in session (CW_COPY, its `claude` is a script that never starts Claude) never reports session_start.
  if (process.env.CW_COPY) {
    const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    tmux = String(r.json.tmux);
  } else tmux = (await startSession(page, NAME)).tmux;
  await page.context().close();
});

test('the Future ideas pictures', async ({ browser }) => {
  const page: Page = await newPage(browser);
  const conv = await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Future ideas', 'ideas');
  await sizeFloat(page, frame, 760, 560, { left: 1350, top: 100 });
  const win = page.getByTestId('future-ideas');
  await expect(win).toBeVisible();
  const idea = (title: string) => win.locator(`[data-testid="idea"][data-title="${title}"]`);
  const addButton = win.getByRole('button', { name: 'Add idea' });

  // Walkthrough 1 and 2: the empty window, and Add idea.
  await expect(win.getByTestId('ideas-empty')).toContainText('No future ideas yet');
  await marked(page, frame, 'v2-ideas-step-empty.png', [
    { target: addButton, n: 2, shape: 'box', at: 'bottom-left' },
    { target: win.getByTestId('ideas-empty'), n: 1, label: 'nothing yet', shape: 'box', at: 'bottom-right', inside: true },
  ], [frame], 4);

  // Walkthrough 2: the Add idea form.
  await addButton.click();
  const d = page.getByRole('dialog', { name: 'Add idea' });
  await d.getByRole('textbox', { name: 'Idea title' }).fill(A);
  await d.getByRole('textbox', { name: 'Idea details' }).fill('Basic version first.\nDocking there later.');
  await d.getByRole('textbox', { name: 'Idea size' }).fill('about 2 to 3 hours');
  await page.waitForTimeout(700); // the dialog's opening animation
  const dWide = await region(page, d, 50);
  await marked(page, dWide, 'v2-ideas-step-add.png', [
    { target: d.getByRole('textbox', { name: 'Idea title' }), n: 2, label: 'Title (needed)', shape: 'box' },
    { target: d.getByRole('textbox', { name: 'Idea details' }), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: d.getByRole('textbox', { name: 'Idea size' }), n: 2, shape: 'box', at: 'top-right' },
    { target: d.getByRole('button', { name: 'Add', exact: true }), n: 2, shape: 'box', at: 'bottom-right' },
  ], [d], 4, 0);
  await clearRegions(page);
  await d.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(idea(A)).toBeVisible();
  for (const [t, det, size] of [[B, 'Ideas from a helper.', 'a day'], [C, 'Photo to idea in one tap.', 'about 4 hours']]) {
    await addButton.click();
    const dd = page.getByRole('dialog', { name: 'Add idea' });
    await dd.getByRole('textbox', { name: 'Idea title' }).fill(t);
    await dd.getByRole('textbox', { name: 'Idea details' }).fill(det);
    await dd.getByRole('textbox', { name: 'Idea size' }).fill(size);
    await dd.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(idea(t)).toBeVisible();
  }

  // Walkthrough 3: the arrows. C goes up above B (the order the next pictures show: A, C, B).
  await expect(win.getByTestId('ideas-count')).toBeVisible();
  await idea(C).getByRole('button', { name: 'Move up', exact: true }).click();
  await expect.poll(() => win.locator('[data-testid="idea"][data-group="mine"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.title))).toEqual([A, C, B]);
  await page.mouse.move(5, 5); await page.waitForTimeout(500); // the pointer off the arrows: no tooltip in the picture
  const arrows = await regionOf(page, [idea(C).getByRole('button', { name: 'Move up', exact: true }), idea(C).getByRole('button', { name: 'Move down', exact: true })], 0);
  await marked(page, frame, 'v2-ideas-step-order.png', [
    { target: arrows, n: 3, label: 'Move up, Move down', shape: 'box', at: 'top-right' },
    { target: await region(page, idea(A), 0, { x: 34, y: 10, w: 40, h: 22 }), n: 3, label: 'its place', shape: 'box', at: 'top-left' },
  ], [frame], 4);
  await clearRegions(page);

  // Walkthrough 4: an idea opened, with Send to Claude, Edit and Remove.
  await idea(A).getByTestId('idea-toggle').click();
  await expect(idea(A).getByTestId('idea-details')).toBeVisible();
  await marked(page, frame, 'v2-ideas-step-open.png', [
    { target: idea(A).getByTestId('idea-toggle'), n: 4, label: 'click an idea to open it', shape: 'box', at: 'top-right', inside: true },
    { target: idea(A).getByRole('button', { name: 'Send to Claude', exact: true }), n: 7, shape: 'box', at: 'bottom-left' },
    { target: idea(A).getByRole('button', { name: 'Edit', exact: true }), n: 4, shape: 'box', at: 'bottom-left' },
    { target: idea(A).getByRole('button', { name: 'Remove', exact: true }), n: 4, shape: 'box', at: 'bottom-right' },
  ], [frame], 4);

  // Walkthrough 4: Remove asks first; then the Undo note.
  await idea(B).getByTestId('idea-toggle').click();
  await idea(B).getByRole('button', { name: 'Remove', exact: true }).click();
  const rd = page.getByRole('dialog', { name: 'Remove idea' });
  await expect(rd).toBeVisible();
  await rd.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(idea(B)).toHaveCount(0);
  const undo = win.getByTestId('ideas-undo');
  await expect(undo).toContainText(`Removed "${B}".`);
  await marked(page, frame, 'v2-ideas-step-undo.png', [
    { target: undo.getByRole('button', { name: 'Undo', exact: true }), n: 4, label: 'Undo, for 20 seconds', shape: 'box', at: 'bottom-left' },
  ], [frame], 4);
  await undo.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(idea(B)).toBeVisible();

  // Walkthrough 6 and 8: Claude's suggestions arrive by themselves; Keep or Drop.
  fs.appendFileSync(FILE, `\n## ${S1}\n_Suggested 2026-10-16 by Claude · about 30 minutes_\n\nCtrl+Shift+N opens Add window.\n\n## ${S2}\n_Suggested 2026-10-16 by Claude · a day_\n\nShow the Whole plan meter on the worksheet tab.\n`);
  await expect(idea(S1)).toBeVisible({ timeout: 15_000 });
  await expect(win.getByTestId('ideas-message')).toContainText('changed on disk');
  for (const t of [A, B]) if (await idea(t).getByTestId('idea-details').isVisible()) await idea(t).getByTestId('idea-toggle').click();
  const sugg = win.getByTestId('ideas-suggestions');
  // The window shows the part around the suggestions: scroll them into view.
  await sugg.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await page.waitForTimeout(300);
  await marked(page, frame, 'v2-ideas-step-suggestions.png', [
    { target: sugg, n: 6, shape: 'box', at: 'top-right' },
    { target: idea(S1).getByRole('button', { name: 'Keep', exact: true }), n: 6, shape: 'box', at: 'top-left' },
    { target: idea(S1).getByRole('button', { name: 'Drop', exact: true }), n: 6, shape: 'box', at: 'top-right' },
    { target: win.getByTestId('ideas-message'), n: 8, label: 'it reloaded by itself', shape: 'box', at: 'bottom-left' },
  ], [frame], 4);

  // Walkthrough 7: Send to Claude puts the idea in the message box (not sent).
  await idea(A).scrollIntoViewIfNeeded();
  if (!(await idea(A).getByTestId('idea-details').isVisible())) await idea(A).getByTestId('idea-toggle').click();
  await idea(A).getByRole('button', { name: 'Send to Claude', exact: true }).click();
  const msgBox = conv.locator('textarea');
  await expect(msgBox).toHaveValue(/Let's work on this idea from Future ideas/, { timeout: 10_000 });
  await marked(page, conv, 'v2-ideas-step-send.png', [
    { target: msgBox, n: 7, label: 'the idea, not sent: add anything, then Send', shape: 'box', at: 'top-right', inside: true },
    { target: conv.getByRole('button', { name: 'Send', exact: true }), n: 7, shape: 'box', at: 'top-left' },
  ], [msgBox], 4);
  await msgBox.fill('');
  await page.context().close();
});
