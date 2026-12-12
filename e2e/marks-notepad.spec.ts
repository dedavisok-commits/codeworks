import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { newPage, resetLayout, startSession, endSession, openWorksheet, addWindow, sizeFloat, region, regionOf, clearRegions, marked, shot, TEST_PROJECT, RUN } from './marks-kit-b';
import { markUp } from './helpers';

// Marked-up pictures of the Notepad window for its Help walkthrough (web/src/help/topics/notepad.md). Against the live service, in a haiku session
// of its own in the test project; nothing here needs Claude (Claude's edit of the note is played by this spec writing the
// file). Every picture is a crop of the Notepad window, one of its dialogs, or the Conversation window's message box;
// each badge is the number of the walkthrough step it shows.
const NOTE = `marks note ${RUN}`;
const NOTE2 = `marks other ${RUN}`;
const EXPORT = `docs/marks-note-${RUN}.md`;
const NAME = `notepad marks ${RUN}`;
const NOTES = path.join(TEST_PROJECT, '.codeworks', 'notes');
const noteFile = (n: string) => path.join(NOTES, `${n}.md`);
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';

test.afterAll(async ({ browser }) => {
  for (const f of [noteFile(NOTE), noteFile(NOTE2), path.join(TEST_PROJECT, EXPORT)]) fs.rmSync(f, { force: true });
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  tmux = (await startSession(page, NAME)).tmux;
  await page.context().close();
});

test('the Notepad pictures', async ({ browser }) => {
  const page: Page = await newPage(browser);
  const conv = await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Notepad', 'notepad');
  await sizeFloat(page, frame, 900, 470, { left: 1350, top: 100 });
  const pad = page.getByTestId('notepad');
  await expect(pad).toBeVisible();
  const box = pad.getByRole('textbox', { name: 'Note text' });
  const status = pad.getByTestId('notepad-status');
  const toolbar = pad.locator(':scope > div').first();
  const select = pad.getByRole('combobox', { name: 'Note' });
  const newButton = pad.getByRole('button', { name: 'New', exact: true });

  // Walkthrough 3: New note, the dialog (a margin of the page around it, so the badges sit outside).
  await newButton.click();
  const nd = page.getByRole('dialog', { name: 'New note' });
  await expect(nd).toBeVisible();
  await expect(nd.getByRole('textbox', { name: 'Note name' })).toHaveValue(/^note \d{4}-\d{2}-\d{2}/); // the suggested, dated name: the picture shows it as the text says
  await page.waitForTimeout(700); // the dialog's opening animation
  const ndWide = await region(page, nd, 50);
  await marked(page, ndWide, 'v2-notepad-step-new.png', [
    { target: nd.getByRole('textbox', { name: 'Note name' }), n: 3, label: 'a name (suggested)', shape: 'box', at: 'bottom-left' },
    { target: nd.getByRole('button', { name: 'Create' }), n: 3, label: 'Create', shape: 'box', at: 'bottom-right' },
  ], [nd], 4, 0);
  await clearRegions(page);
  await nd.getByRole('textbox', { name: 'Note name' }).fill(NOTE); // then renamed, so the rest of the run has a note of its own
  await nd.getByRole('button', { name: 'Create' }).click();
  await expect(select).toHaveValue(NOTE);

  // Walkthrough 2 and 3: type; the status; the disk icon; the dropdown and New for other notes.
  await box.click();
  await box.pressSequentially('Rules tab plan:\n1. read CLAUDE.md\n2. add the missing section\n3. save it');
  await expect(status).toHaveText('Saved', { timeout: 10_000 });
  const saveIcon = pad.getByRole('button', { name: 'Save', exact: true });
  await marked(page, frame, 'v2-notepad-step-type.png', [
    { target: box, n: 2, label: 'type here: it saves by itself', shape: 'box', at: 'bottom-left', inside: true },
    { target: status, n: 2, shape: 'box', at: 'bottom-left' },
    { target: saveIcon, n: 2, shape: 'box', at: 'bottom-right' },
    { target: select, n: 3, shape: 'box', at: 'bottom-right' }, // below its right end: at its top left the badge covers the window title, at its bottom left the note's first letter
    { target: newButton, n: 3, shape: 'box', at: 'bottom-right' },
  ], [frame], 4);

  // Walkthrough 4: Give to Claude and its arrow; then the path in the message box.
  const primary = pad.getByRole('button', { name: /Give to Claude/ }).first();
  const arrow = pad.locator('button[aria-haspopup="menu"]').last();
  await arrow.click();
  const menu = page.getByRole('menuitem', { name: /Put its path/ });
  await expect(menu).toBeVisible();
  const menuText = page.getByRole('menuitem', { name: /Put its text/ });
  await expect(menuText).toBeVisible();
  await page.waitForTimeout(600); // the menu's opening animation
  const pop = await regionOf(page, [menu, menuText], 4);
  {
    // One box around the whole menu (its two choices), badges outside its left corners so no text is covered.
    const a = (await toolbar.boundingBox())!; const b = (await pop.boundingBox())!;
    const wide = await region(page, toolbar, 0, { x: -10, y: -6, w: a.width + 20, h: b.y + b.height - a.y + 18 });
    await marked(page, wide, 'v2-notepad-step-give.png', [
      { target: primary, n: 4, shape: 'box', at: 'top-left' },
      { target: arrow, n: 4, shape: 'box', at: 'top-right' },
      { target: pop, n: 4, label: 'path first, text second', shape: 'box', at: 'top-left' },
    ], [toolbar, pop], 4, 6);
  }
  await clearRegions(page);
  await menu.click();
  const msgBox = conv.locator('textarea');
  await expect(msgBox).toHaveValue(new RegExp(NOTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), { timeout: 10_000 });
  await marked(page, conv, 'v2-notepad-step-give-box.png', [
    { target: msgBox, n: 4, label: "the note's path, not sent", shape: 'box', at: 'top-right', inside: true },
    { target: conv.getByRole('button', { name: 'Send', exact: true }), n: 4, shape: 'box', at: 'top-left' },
  ], [msgBox], 4);
  await msgBox.fill('');

  // Walkthrough 5: Save as file…, the dialog and the bar that offers the file to Claude.
  await pad.getByRole('button', { name: 'Save as file…' }).click();
  const ex = page.getByRole('dialog', { name: 'Save as file' });
  await expect(ex).toBeVisible();
  await ex.getByRole('textbox', { name: 'File path' }).fill(EXPORT);
  await page.waitForTimeout(700); // the dialog's opening animation
  const exWide = await region(page, ex, 50);
  await marked(page, exWide, 'v2-notepad-step-saveas.png', [
    { target: ex.getByRole('textbox', { name: 'File path' }), n: 5, label: 'where, inside the project', shape: 'box' },
    { target: ex.getByRole('button', { name: 'Save copy' }), n: 5, shape: 'box', at: 'bottom-right' },
  ], [ex], 4, 0);
  await clearRegions(page);
  await ex.getByRole('button', { name: 'Save copy' }).click();
  const message = pad.getByTestId('notepad-message');
  await expect(message).toContainText('Saved a copy as');
  await marked(page, frame, 'v2-notepad-step-saved-copy.png', [
    { target: message.getByRole('button', { name: 'Give that file to Claude' }), n: 5, shape: 'box', at: 'bottom-left' },
  ], [frame], 4);
  await message.getByRole('button', { name: 'Dismiss' }).click();

  // Walkthrough 6: Claude edits the note (the file changes on disk): it reloads; then a clash while typing.
  fs.writeFileSync(noteFile(NOTE), 'Plan for the Rules tab:\n1. read CLAUDE.md\n2. add the missing section\n3. save it\nClaude: step 1 done, the file has no gaps');
  await expect(box).toHaveValue(/Claude: step 1 done/, { timeout: 15_000 });
  await expect(message).toContainText('changed on disk');
  const lastLine = await region(page, box, 0, { x: 0, y: 89, w: 520, h: 24 });
  await marked(page, frame, 'v2-notepad-step-reload.png', [
    { target: message, n: 6, shape: 'box', at: 'top-left' },
    { target: lastLine, n: 6, label: "Claude's new line", shape: 'box', at: 'bottom-right' },
  ], [frame], 2);
  await clearRegions(page);
  await message.getByRole('button', { name: 'Dismiss' }).click();
  await box.click();
  await box.press('Control+End');
  await box.pressSequentially('\nmine: also check the memory tab');
  fs.writeFileSync(noteFile(NOTE), 'Plan for the Rules tab:\nsomething Claude wrote at the same moment');
  const conflict = pad.getByTestId('notepad-conflict');
  await expect(conflict).toBeVisible({ timeout: 10_000 });
  await marked(page, frame, 'v2-notepad-step-conflict.png', [
    { target: conflict.getByRole('button', { name: 'Keep mine' }), n: 6, shape: 'box', at: 'bottom-left' },
    { target: conflict.getByRole('button', { name: 'Load theirs' }), n: 6, shape: 'box', at: 'bottom-right' },
  ], [frame], 4);
  await conflict.getByRole('button', { name: 'Keep mine' }).click();
  await expect(status).toHaveText('Saved', { timeout: 10_000 });

  // Walkthrough 7: rename (pencil) and delete (bin).
  const rename = pad.getByRole('button', { name: 'Rename' });
  const del = pad.getByRole('button', { name: 'Delete' });
  await marked(page, frame, 'v2-notepad-step-tidy.png', [
    { target: rename, n: 7, shape: 'box', at: 'top-left' },
    { target: del, n: 7, shape: 'box', at: 'top-right' },
  ], [frame], 4);
  await del.click();
  const dd = page.getByRole('dialog', { name: 'Delete note' });
  await expect(dd).toBeVisible();
  await page.waitForTimeout(700); // the dialog's opening animation
  const ddWide = await region(page, dd, 50);
  await marked(page, ddWide, 'v2-notepad-step-delete.png', [
    { target: dd.getByRole('button', { name: 'Delete' }), n: 7, shape: 'box', at: 'bottom-right' },
    { target: dd.getByRole('button', { name: 'Cancel' }), n: 7, shape: 'box', at: 'bottom-left' },
  ], [dd], 4, 14);
  await clearRegions(page);
  await dd.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => fs.existsSync(noteFile(NOTE))).toBe(false);
  await page.context().close();
});
