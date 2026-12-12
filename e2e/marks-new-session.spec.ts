import { test, expect } from '@playwright/test';
import { newPage as newPageVP, marked, keepOnly, isolate, settled, hideSameFolderBox } from './marks-kit-a';
import { TEST_PROJECT, CLEAN_COPY } from './helpers';

const newPage = (b: import('@playwright/test').Browser) => newPageVP(b, { width: 1920, height: 1080 });

// Marked-up pictures of New session for its Help walkthrough (web/src/help/topics/new-session.md).
// The dialog is opened from the test project's row on Home (so its folder is ~/projects/test) and nothing is started.
// Each badge is the number of the walkthrough step it shows; in the folder browser's picture the numbers are those of
// step 3's six small steps. Pictures are crops of the dialog (or of the "Choose a folder" window) only.
test.setTimeout(120_000);

test('New session: the folder box, Browse, the folder browser, and the options', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const card = page.getByTestId('new-project').locator('xpath=../..');
  await expect(card.getByRole('button', { name: 'New session' }).first()).toBeVisible({ timeout: 20_000 });
  const undo = await keepOnly(card, ':scope > div + div', 'test', 'span');
  await card.locator(':scope > div + div:not([data-e2e-hidden])').first().getByRole('button', { name: 'New session' }).click();
  await undo();
  const dlg = page.getByRole('dialog', { name: 'Start a new Claude session' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId('ns-folder')).toContainText('test');
  const folder = dlg.getByTestId('ns-folder');
  const browse = dlg.getByTestId('ns-browse');
  const kind = dlg.getByTestId('ns-folder-kind');
  await page.mouse.move(0, 0);
  // The yellow "other sessions are running in this folder" box lists whatever else runs in the test project just now:
  // left out of the pictures.
  await hideSameFolderBox(dlg);

  // Walkthrough 2 and 3: the Folder box, the line under it, and Browse….
  await marked(page, dlg, 'v2-new-session-step-folder.png', [
    { target: folder, n: 2, shape: 'box' },
    { target: kind, n: 2, shape: 'box', at: 'top-right' },
    { target: browse, n: 3, shape: 'box' },
  ], [folder, kind, browse], 4);

  // Walkthrough 4 to 10: the rest of the form. Step 9 is the snapshot box at home; the clean edition has none, so there it
  // is the first of the boxes at the bottom (its Help says "the boxes at the bottom").
  const radios = (name: RegExp) => dlg.getByRole('radiogroup', { name });
  await marked(page, dlg, 'v2-new-session-step-options.png', [
    { target: dlg.getByLabel(/^Name/), n: 4, shape: 'box', at: 'top-right' },
    { target: radios(/^Model/), n: 5, shape: 'box', at: 'top-right' },
    { target: radios(/How much should Claude ask you/), n: 6, shape: 'box', at: 'top-right' },
    { target: radios(/^Effort/), n: 7, shape: 'box', at: 'top-right' },
    { target: dlg.getByLabel(/What should Claude work on/), n: 8, shape: 'box', at: 'top-right' },
    { target: dlg.getByRole('checkbox', { name: CLEAN_COPY ? /^Remote Control/ : /Take a snapshot at start/ }), n: 9, shape: 'box', at: 'top-right' },
    { target: dlg.getByRole('button', { name: 'Start session' }), n: 10, shape: 'box', at: 'top-right' },
  ], [dlg.getByLabel(/^Name/), dlg.getByRole('button', { name: 'Start session' })], 4);

  // Coordinator: 1 the box (ticked here; nothing is started), 2 the Opus note it puts under Model.
  const coordBox = dlg.getByRole('checkbox', { name: /^Coordinator/ });
  await coordBox.check();
  await expect(dlg.getByTestId('ns-model-note')).toBeVisible();
  await marked(page, dlg, 'v2-new-session-coordinator.png', [
    { target: coordBox, n: 1, shape: 'box', at: 'top-right' },
    { target: dlg.getByTestId('ns-coordinator-hint'), shape: 'box' },
    { target: dlg.getByTestId('ns-model-note'), n: 2, shape: 'box', at: 'top-right' },
  ], [radios(/^Model/), dlg.getByTestId('ns-coordinator-hint')], 4);
  await coordBox.uncheck();

  // Walkthrough 3: the folder browser.
  await browse.click();
  const fb = page.getByTestId('folder-browser');
  await expect(fb).toBeVisible();
  await expect(fb.getByTestId('fb-path')).toHaveValue(TEST_PROJECT);
  // The tree keeps open every folder on the way, and ~/projects lists other projects' folders: close This computer.
  await fb.locator('[role="treeitem"][data-path="/"]').press('ArrowLeft');
  await expect(fb.getByTestId('fb-tree').locator('[role="treeitem"][data-path^="/"]:not([data-path="/"]):not([data-testid="fb-quick-item"])')).toHaveCount(0);
  await page.mouse.move(0, 0);
  const frame = fb;
  // The folder browser opens over the New session box and the page: wait until it has faded in, then make everything but
  // it invisible, so the picture is the "Choose a folder" window alone (no other project's session or card behind it).
  await settled(fb);
  const undoIso = await isolate(page, fb);
  await marked(page, frame, 'v2-new-session-step-browser.png', [
    { target: fb.getByTestId('fb-quick'), n: 1, shape: 'box' },
    { target: fb.getByTestId('fb-list'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: fb.getByTestId('fb-path'), n: 3, shape: 'box', at: 'top-right', inside: true },
    { target: fb.getByTestId('fb-back'), n: 4, shape: 'box' },
    { target: fb.getByTestId('fb-up'), shape: 'box' },
    { target: fb.getByTestId('fb-refresh'), shape: 'box' },
    { target: fb.getByTestId('fb-selected'), n: 5, shape: 'box', at: 'top-right' },
    { target: fb.getByTestId('fb-pick'), n: 6, shape: 'box' },
  ], [fb], 4);
  await undoIso();
  await fb.getByRole('button', { name: 'Cancel' }).click().catch(() => page.keyboard.press('Escape'));
  await page.keyboard.press('Escape');
  await page.context().close();
});
