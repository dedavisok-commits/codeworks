import { test, expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { newPage, resetLayout, startSession, endSession, openWorksheet, addWindow, sizeFloat, region, regionOf, clearRegions, marked, TEST_PROJECT, RUN } from './marks-kit-b';

// Marked-up pictures of the Design board window for its Help walkthrough (web/src/help/topics/design.md), the owner
// Against the live service, in a
// haiku session of its own in the test project, on boards of the test project only (made here and removed afterwards, with
// their kept versions). Nothing here needs Claude: Draw, Draw what exists and Send notes are marked but never pressed (they
// would send a request to the session), Build this only fills the message box, and Claude's own drawing is not needed. The
// Import page box lists every site on the box by project, so it is left without a picture. Every picture is a crop of the
// Design board window, of one of its dialogs, or of the Conversation window's message box; each badge is the number of the
// walkthrough step it shows.
const NAME = `design marks ${RUN}`;
const BOARD = `marks board ${RUN}`;
const BOARD2 = `marks flow ${RUN}`;
const DIR = path.join(TEST_PROJECT, 'docs', 'design');
const HISTORY = path.join(TEST_PROJECT, '.codeworks', 'board-history');
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';
let historyBefore: string[] | null = null;
const UPLOADS = path.join(TEST_PROJECT, '.codeworks', 'uploads');
let uploadsBefore: string[] = [];
const files = (n: string) => ['excalidraw', 'png', 'add.json'].map((e) => path.join(DIR, `${n}.${e}`));
const slug = (n: string) => n.replace(/[^A-Za-z0-9_-]+/g, '-');

function cleanup() {
  // Build this saves a picture of the board in the project's uploads folder: take this run's out.
  if (fs.existsSync(UPLOADS)) for (const f of fs.readdirSync(UPLOADS)) if (!uploadsBefore.includes(f)) fs.rmSync(path.join(UPLOADS, f), { force: true });
  for (const n of [BOARD, BOARD2]) for (const f of files(n)) fs.rmSync(f, { force: true });
  // The versions the boards left (each board has a folder of its own in board-history): only the ones this run made.
  if (fs.existsSync(HISTORY)) {
    for (const d of fs.readdirSync(HISTORY)) {
      if (historyBefore?.includes(d)) continue;
      if (d.includes(RUN)) fs.rmSync(path.join(HISTORY, d), { recursive: true, force: true });
    }
  }
}

test.beforeAll(() => { historyBefore = fs.existsSync(HISTORY) ? fs.readdirSync(HISTORY) : null; uploadsBefore = fs.existsSync(UPLOADS) ? fs.readdirSync(UPLOADS) : []; });
test.afterAll(async ({ browser }) => {
  cleanup();
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  tmux = (await startSession(page, NAME)).tmux;
  await page.context().close();
});

type Api = { getSceneElements(): Array<Record<string, unknown>> };
const count = (page: Page) => page.evaluate(() => (window as unknown as { __cwExcalidrawAPI?: Api }).__cwExcalidrawAPI?.getSceneElements().length ?? -1);

test('the Design board pictures', async ({ browser }) => {
  const page: Page = await newPage(browser);
  const conv = await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Design board', 'design');
  await sizeFloat(page, frame, 1400, 780, { left: 1300, top: 90 });
  const panel = page.getByTestId('board-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByLabel('Project', { exact: true })).toHaveValue(TEST_PROJECT);
  const btn = (name: string | RegExp, exact = false) => panel.getByRole('button', { name, exact });

  // Walkthrough 1: + New board, the box: a name, a template, Create.
  await btn('+ New board').first().click();
  const dlg = page.getByRole('dialog', { name: 'New board' });
  await expect(dlg).toBeVisible();
  await dlg.locator('#bd-name').fill(BOARD);
  await dlg.locator('[data-template="wireframe"]').scrollIntoViewIfNeeded();
  await page.waitForTimeout(700);
  await marked(page, dlg, 'v2-board-step-new.png', [
    { target: dlg.locator('#bd-name'), n: 1, label: 'a name', shape: 'box', at: 'top-right', inside: true },
    { target: dlg.locator('[data-template="blank"]'), n: 1, label: 'pick what to start from (a ✓ shows the pick)', shape: 'box', at: 'top-right', inside: true },
    { target: dlg.getByTestId('board-dialog-ok'), n: 1, shape: 'box', at: 'top-left' },
  ], [dlg], 4, 0);
  await dlg.locator('[data-template="wireframe"]').click();
  await dlg.getByTestId('board-dialog-ok').click();
  await expect.poll(() => count(page)).toBeGreaterThan(15);
  const status = panel.locator('.board-status');
  await expect(status).toHaveText('Saved');
  await page.mouse.move(2600, 1300);

  // Walkthrough 2: the tools, the Style panel, the status pill.
  const canvas = panel.locator('.excalidraw');
  const toolbar = panel.locator('.excalidraw .App-toolbar, .excalidraw [data-testid="toolbar-container"], .excalidraw .Island.App-toolbar').first();
  await expect(toolbar).toBeVisible();
  const style = panel.getByTestId('board-style-panel');
  await expect(style).toBeVisible();
  // The Style panel starts folded in a window this size: open it (the brush button) and select a shape, so it shows its settings.
  if (await style.getAttribute('data-collapsed') === 'true') await style.getByRole('button').first().click();
  await expect(style).not.toHaveAttribute('data-collapsed', 'true');
  {
    const c0 = (await panel.locator('.excalidraw canvas.interactive').boundingBox())!;
    await page.mouse.click(c0.x + c0.width * 0.5, c0.y + c0.height * 0.5);
    await page.waitForTimeout(500);
    await page.mouse.move(2600, 1300);
  }
  await marked(page, frame, 'v2-board-step-draw.png', [
    { target: toolbar, n: 2, label: 'pick a tool', shape: 'box', at: 'top-left' },
    { target: style, n: 2, label: 'the Style panel', shape: 'box', at: 'top-left', inside: true },
    { target: status, n: 2, shape: 'box', at: 'bottom-left' },
  ], [frame], 4);

  // Walkthrough 3 to 6: Claude's row. Text typed in the box (nothing is sent: Draw is never pressed).
  const tools = panel.getByTestId('claude-tools');
  await tools.getByRole('textbox', { name: 'Ask Claude to draw' }).fill('a login screen with email, password and a Sign in button');
  await page.mouse.move(2600, 1300);
  // The buttons sit a few pixels apart, so a bare badge at a corner reads as marking the neighbour: each badge carries the
  // button's name beside it, and the labels alternate above and below the row so none touches the next (2026-10-16 review).
  await marked(page, frame, 'v2-board-step-claude.png', [
    { target: tools.getByRole('textbox', { name: 'Ask Claude to draw' }), n: 3, label: 'type what to draw', shape: 'box', at: 'bottom-left' },
    { target: tools.getByRole('button', { name: 'Draw', exact: true }), n: 3, label: 'Draw', shape: 'box', at: 'top-left' },
    { target: tools.getByRole('button', { name: 'Draw what exists' }), n: 4, label: 'Draw what exists', shape: 'box', at: 'bottom-left' },
    { target: tools.getByRole('button', { name: 'Build this' }), n: 6, label: 'Build this', shape: 'box', at: 'top-left' },
    { target: tools.getByRole('button', { name: 'Note', exact: true }), n: 5, label: 'Note', shape: 'box', at: 'bottom-left' },
    { target: tools.getByRole('button', { name: /Send notes/ }), n: 5, label: 'Send notes', shape: 'box', at: 'top-left' },
  ], [tools, frame.locator('.board-status')], 3);
  await tools.getByRole('textbox', { name: 'Ask Claude to draw' }).fill('');

  // Walkthrough 5: a note for Claude: the box, then the sticky note on the board.
  await tools.getByRole('button', { name: 'Note', exact: true }).click();
  const noteBox = page.getByRole('textbox', { name: 'Note text' });
  await expect(noteBox).toBeVisible();
  await noteBox.fill('Make the Sign in button bigger and put it under the password.');
  const surface = page.getByLabel('New note for Claude');
  await page.waitForTimeout(500);
  {
    const r = await regionOf(page, [surface, tools], 20);
    try {
      await marked(page, r, 'v2-board-step-note.png', [
        { target: noteBox, n: 5, shape: 'box', at: 'top-left' },
        { target: surface.getByRole('button', { name: 'Add note' }), n: 5, shape: 'box', at: 'bottom-right' },
      ], [surface, tools], 4, 0);
    } finally { await clearRegions(page); }
  }
  await surface.getByRole('button', { name: 'Add note' }).click();
  await expect(tools.getByRole('button', { name: /Send notes \(1\)/ })).toBeVisible();
  await page.mouse.move(2600, 1300);
  await marked(page, frame, 'v2-board-step-notes-added.png', [
    { target: tools.getByRole('button', { name: /Send notes \(1\)/ }), n: 5, label: 'the number of open notes', shape: 'box', at: 'bottom-right' },
  ], [frame], 4);

  // Walkthrough 6: Build this fills the message box, not sent.
  await sizeFloat(page, frame, 1400, 780, { left: 1300, top: 90 });
  await tools.getByRole('button', { name: 'Build this' }).click();
  const msg = conv.locator('textarea');
  await expect(msg).toHaveValue(/Implement what this design shows/, { timeout: 15_000 });
  await marked(page, conv, 'v2-board-step-build.png', [
    { target: msg, n: 6, shape: 'box', at: 'top-right' },
    { target: conv.getByRole('button', { name: 'Send', exact: true }), n: 6, shape: 'box', at: 'top-left' },
  ], [msg], 4);
  await msg.fill('');

  // Walkthrough 7: Send to Claude (top right), the box.
  await btn('Send to Claude', true).click();
  const sd = page.getByRole('dialog', { name: 'Send to Claude' });
  await expect(sd).toBeVisible();
  await page.waitForTimeout(700);
  await expect(sd.getByLabel('Session')).toBeVisible();
  // The session list holds whatever sessions run on the box: the pick is this test session's, shown closed.
  await sd.getByLabel('Session').selectOption(tmux);
  await marked(page, sd, 'v2-board-step-send.png', [
    { target: sd.getByLabel('Session'), n: 7, shape: 'box', at: 'top-right', inside: true },
    { target: sd.getByLabel('Message'), n: 7, shape: 'box', at: 'top-right', inside: true },
    { target: sd.getByLabel('Send now (press Enter)'), n: 7, shape: 'box', at: 'top-left' },
  ], [sd], 4, 0);
  await sd.getByRole('button', { name: 'Close' }).click();

  // Walkthrough 8: frames. Press F and drag a frame around the content, then open the list.
  for (const t of await page.locator('.board-toast').all()) await t.click().catch(() => undefined);
  const cv = (await panel.locator('.excalidraw canvas.interactive').boundingBox())!;
  await page.mouse.click(cv.x + cv.width * 0.04, cv.y + cv.height * 0.5);
  await page.keyboard.press('f');
  await page.mouse.move(cv.x + cv.width * 0.2, cv.y + cv.height * 0.22);
  await page.mouse.down();
  await page.mouse.move(cv.x + cv.width * 0.62, cv.y + cv.height * 0.8, { steps: 8 });
  await page.mouse.up();
  await btn(/Frames/).click();
  const framesPanel = panel.getByTestId('board-frames-panel');
  await expect(framesPanel).toBeVisible();
  await expect(framesPanel.getByRole('list', { name: 'Frames' }).getByRole('listitem').first()).toBeVisible({ timeout: 10_000 });
  await expect(framesPanel.locator('img').first()).toBeVisible({ timeout: 20_000 }); // the frame's small picture, not its spinner
  await expect(status).toHaveText('Saved', { timeout: 20_000 });
  await page.mouse.move(2600, 1300);
  await marked(page, frame, 'v2-board-step-frames.png', [
    { target: btn(/Frames/), n: 8, shape: 'box', at: 'bottom-left' },
    { target: framesPanel.getByRole('list', { name: 'Frames' }), n: 8, shape: 'box', at: 'top-left' },
    { target: btn('▶ Present', true), n: 9, shape: 'box', at: 'bottom-left' },
  ], [frame], 4);
  await btn(/Frames/).click();

  // Walkthrough 10: history. A second save first, so there is a version to go back to.
  await page.keyboard.press('Escape');
  await page.keyboard.press('r');
  const cb = (await panel.locator('.excalidraw canvas.interactive').boundingBox())!;
  await page.mouse.move(cb.x + cb.width * 0.06, cb.y + cb.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(cb.x + cb.width * 0.06 + 140, cb.y + cb.height * 0.7 + 70, { steps: 6 });
  await page.mouse.up();
  await expect(status).toHaveText('Saved', { timeout: 15_000 });
  await page.waitForTimeout(1200);
  await btn(/History/).click();
  await expect(page.getByTestId('board-history')).toBeVisible({ timeout: 15_000 }).catch(() => undefined);
  await page.mouse.move(2600, 1300);
  await page.waitForTimeout(800);
  await marked(page, frame, 'v2-board-step-history.png', [
    { target: btn(/History/), n: 10, shape: 'box', at: 'bottom-left' },
    { target: panel.getByRole('button', { name: 'Restore this version' }), n: 10, label: 'go back to the version you picked', shape: 'box', at: 'top-left' },
  ], [frame], 4);
  await btn(/History/).click();

  // All boards: every board of the project as cards.
  await btn(/All boards/).click();
  const boards = panel.getByTestId('board-browser');
  await expect(boards).toBeVisible();
  await page.waitForTimeout(800);
  await marked(page, frame, 'v2-board-step-all.png', [
    { target: boards.getByPlaceholder(/Search names and text on boards/), n: 'A', shape: 'box', at: 'bottom-left' },
    { target: boards.getByRole('button', { name: /^(Open|Back to it)$/ }).first(), n: 'B', shape: 'box', at: 'bottom-left' }, // the open board's card says Back to it
  ], [frame], 4);
  await page.keyboard.press('Escape');
  await page.context().close();
});
