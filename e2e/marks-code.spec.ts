import { test, expect, type Locator } from '@playwright/test';
import { newPage, resetLayout, endSession, apiPost, openWorksheet, addWindow, sizeFloat, marked, regionOf, clearRegions, TEST_PROJECT } from './marks-kit-b';

// The Code window through a real browser, behind a test copy's CodeWorks sign-in, and the
// pictures for its Help walkthrough (web/src/help/topics/code.md). Never against the live CodeWorks or the live
// code-server: a TEST COPY of the server (own port, data folder and tmux socket) pointed at a TEST code-server (own
// user-data and extensions folders), e.g.
//
//   EXTENSIONS_GALLERY='{}' /usr/bin/code-server --config ~/cw-code-test/code-server.yaml     (socket ~/cw-code-test/code.sock,
//                                                                             auth none, user-data-dir ~/cw-code-test/cs-data)
//   cd server && CODEWORKS_PORT=7820 CODEWORKS_PREVIEW_PORT=7821 CODEWORKS_DATA_DIR=~/cw-code-test/data \
//     CODEWORKS_TMUX_SOCKET=cwcodetest CODEWORKS_CODE_SERVER_SOCKET=~/cw-code-test/code.sock CODEWORKS_CODE_SERVER_DATA=~/cw-code-test/cs-data npx tsx src/index.ts
//   CW_COPY=code CW_URL=http://localhost:7820 CODEWORKS_DATA_DIR=~/cw-code-test/data CODEWORKS_TMUX_SOCKET=cwcodetest \
//     npx playwright test -c e2e/playwright.config.ts marks-code
//
// The add-on test installs one small add-on from Open VSX through the window (a real download, checksum checked) into the
// test code-server and removes it again at the end. Pictures are single-window crops of the test project.
test.skip(process.env.CW_COPY !== 'code' || !/^http:\/\/localhost:\d+/.test(process.env.CW_URL ?? ''),
  'The Code window is tested only against a test copy (CW_COPY=code, CW_URL=http://localhost:<port>); see the comment at the top.');
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

const NAME = 'Code test copy';
const ADDON = 'xdebug.php-debug';
let tmux = '';

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    // The add-on the walkthrough installed comes off the test code-server again.
    await page.evaluate(async (id) => {
      const csrf = (await (await fetch('/api/me')).json()).csrf;
      await fetch(`/api/code/extensions/${id}/uninstall`, { method: 'POST', headers: { 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: '{}' });
    }, ADDON).catch(() => undefined);
    await endSession(page, tmux);
  } finally { await page.context().close(); }
});

test('without a CodeWorks sign-in, code-server is not reachable', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const r = await page.goto('/code-server/?folder=' + encodeURIComponent(TEST_PROJECT));
  expect(r?.status()).toBe(401);
  await expect(page.getByText('Sign in', { exact: false }).first()).toBeVisible();
  await ctx.close();
});

test('the Code window shows the editor on the project, and its checked add-ons', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  // No waiting for session_start: a test copy's sessions report to the live port's hooks, not to the copy.
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmux = String(r.json.tmux);
  await openWorksheet(page, NAME);
  const win = await addWindow(page, 'Code', 'code');
  await sizeFloat(page, win, 1400, 820, { left: 60, top: 60 });
  await expect(win.getByTestId('code-bar')).toContainText('runs code-server');
  await expect(win.getByTestId('code-bar')).not.toContainText(/VS Code|Visual Studio/);

  // The editor itself: code-server's workbench, loaded through CodeWorks' proxy (its websocket too), on the test project.
  const frame = win.getByTestId('code-frame');
  await expect(frame).toBeVisible({ timeout: 30_000 });
  expect(await frame.getAttribute('src')).toBe(`/code-server/?folder=${encodeURIComponent(TEST_PROJECT)}`);
  const editor = frame.contentFrame();
  await expect(editor.locator('.monaco-workbench')).toBeVisible({ timeout: 60_000 });
  // The explorer lists the project's own files: the remote side answered over the websocket.
  await expect(editor.getByRole('treeitem', { name: /index\.php/ }).first()).toBeVisible({ timeout: 60_000 });
  await page.mouse.move(2400, 1200);
  await page.waitForTimeout(1500);
  const tools = await regionOf(page, [win.getByTestId('code-reload'), win.getByTestId('code-newtab')], 4);
  await marked(page, win, 'v2-code-step-editor.png', [
    { target: win.getByTestId('code-bar'), n: 1, shape: 'box', at: 'bottom-left' },
    { target: win.getByTestId('code-stage'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: win.getByTestId('code-tab-addons'), n: 3, shape: 'ring', at: 'bottom-left' },
    { target: tools, n: 4, shape: 'box', at: 'bottom-right' },
  ], [win], 4, 4);
  await clearRegions(page);

  // Add-ons: the checked list; one small add-on installed through the window (downloaded from Open VSX, checksum checked).
  await win.getByTestId('code-tab-addons').click();
  const rows = win.getByTestId('code-addon');
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  const row = (id: string): Locator => rows.and(win.locator(`[data-id="${id}"]`));
  await expect(row('anthropic.claude-code').getByTestId('code-addon-claude-note')).toBeVisible();
  await expect(win.getByTestId('code-store-off')).toBeVisible();
  if (await row(ADDON).getByTestId('code-addon-install').isVisible()) {
    await row(ADDON).getByTestId('code-addon-install').click();
  }
  await expect(row(ADDON).getByTestId('code-addon-installed')).toBeVisible({ timeout: 180_000 });
  await expect(win.getByTestId('code-addon-error')).toHaveCount(0);
  await sizeFloat(page, win, 1400, 1380, { left: 60, top: 20 }); // the list in one picture
  await win.getByTestId('code-addons').evaluate((el) => { el.scrollTop = el.scrollHeight; }); // the end of the list: the Claude Code row and the store line
  await page.mouse.move(2400, 1200);
  await page.waitForTimeout(600);
  await marked(page, win, 'v2-code-step-addons.png', [
    { target: win.getByTestId('code-addons'), n: 3, shape: 'box', at: 'top-right', inside: true },
    { target: row(ADDON).getByTestId('code-addon-installed'), label: 'installed', shape: 'ring', at: 'top-left' },
    { target: row('anthropic.claude-code').getByTestId('code-addon-claude-note'), label: 'yours to install', shape: 'box', at: 'bottom-right' },
    { target: win.getByTestId('code-store-off'), label: 'store turned off', shape: 'box', at: 'bottom-right' },
  ], [win], 4, 4);
  await page.context().close();
});
