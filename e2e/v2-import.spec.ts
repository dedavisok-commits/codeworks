import { test, expect, type Page, type Browser } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost, chooseWindowKind } from './helpers';

// Page import, against the real service and a real page: a small page this spec writes into the test project, served
// by the sandbox site (Apache :80, DocumentRoot ~/projects, LAN only, so the LAN address and not localhost). The Design
// board's "Import page", "Send changes to Claude", and the Browser window's "To Design board".
const VP = { width: 5120, height: 1440 };
const PROJECT = '/srv/www/test';
const DIR = path.join(PROJECT, 'docs', 'design');
const TAG = `cwimp${Date.now().toString(36)}`;
const HTML = path.join(PROJECT, `${TAG}.html`);
const PAGE = `http://192.168.200.100/test/${TAG}.html`;
const BOARD = 'e2e-import';
const TAB_BOARD = 'e2e-tab';
const NAME = `import check ${TAG}`;
// Known, stable content: a heading, a form with fields, buttons and a link. The empty icon keeps the browser from
// asking for a favicon that isn't there.
const BODY = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Import check ${TAG}</title><link rel="icon" href="data:,">
<style>body{font:16px system-ui,sans-serif;margin:0;background:#f4f5f7;color:#222}header{background:#1f3a5f;color:#fff;padding:16px 32px}
main{max-width:520px;margin:40px auto;background:#fff;border:1px solid #ccd;border-radius:8px;padding:24px 32px}label{display:block;margin:12px 0 4px}
input{width:100%;padding:8px;box-sizing:border-box}.row{display:flex;gap:12px;margin-top:20px}button{padding:8px 20px}</style></head>
<body><header><h1>Import check</h1></header><main><h2>Sign up</h2><form onsubmit="return false"><label for="n">Name</label><input id="n" name="name">
<label for="e">Email</label><input id="e" name="email" type="email"><div class="row"><button type="submit" id="save">Save</button>
<button type="button" id="cancel">Cancel</button></div></form><p>Read the <a href="#help">help</a> first.</p></main></body></html>
`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
type El = { id: string; type: string; x: number; version: number; isDeleted?: boolean; customData?: Record<string, unknown> };
type Api = { getSceneElements(): El[]; getSceneElementsIncludingDeleted(): El[]; updateScene(o: unknown): void };
const scene = (page: Page) => page.evaluate(() => (window as unknown as { __cwExcalidrawAPI?: Api }).__cwExcalidrawAPI?.getSceneElements() ?? []);
const frameMeta = async (page: Page) => (await scene(page)).find((e) => e.customData?.cwPageFrame)?.customData?.cwPageFrame as { url: string; source?: { file?: string | null } } | undefined;

function cleanup() {
  // Also any page left by an earlier run that was killed before afterAll (each run has its own TAG).
  for (const f of fs.readdirSync(PROJECT)) if (/^cwimp[0-9a-z]+\.html$/.test(f)) fs.rmSync(path.join(PROJECT, f), { force: true });
  for (const n of [BOARD, TAB_BOARD]) for (const ext of ['excalidraw', 'png', 'add.json']) fs.rmSync(path.join(DIR, `${n}.${ext}`), { force: true });
  fs.rmSync(HTML, { force: true });
}

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

async function openSheet(page: Page) {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
}

test.beforeAll(() => { cleanup(); fs.writeFileSync(HTML, BODY); });
test.afterAll(async ({ browser }) => {
  cleanup();
  const page = await newPage(browser);
  // The Browser and Design board windows these tests added float in this folder's remembered layout: forget it, so
  // the next spec on ~/projects/test starts from the default worksheet.
  await apiPost(page, '/api/layouts', { folder: PROJECT, layout: null }, 'PUT').catch(() => undefined);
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

test('Design board: Import page draws a test page as an editable frame; Send changes to Claude lists what moved', async ({ browser }) => {
  const page = await newPage(browser);
  await openSheet(page);
  // The Files window's own list, which must fit on the screen (it opened off the top of it, 2026-11-23).
  await chooseWindowKind(page, 'files', 'Design board');
  const panel = page.getByTestId('board-panel');
  await panel.getByLabel('Project', { exact: true }).selectOption(PROJECT);
  await panel.getByRole('button', { name: '+ New board' }).first().click();
  const nb = page.getByRole('dialog', { name: 'New board' });
  await nb.locator('#bd-name').fill(BOARD);
  await nb.locator('[data-template="blank"]').click();
  await nb.getByTestId('board-dialog-ok').click();
  await expect(panel.locator('.board-status')).toHaveText('Saved', { timeout: 20_000 });

  await panel.getByRole('button', { name: '🌐 Import page' }).click();
  const dlg = page.getByRole('dialog', { name: 'Import a page' });
  await dlg.getByRole('textbox', { name: 'Page address' }).fill(PAGE);
  await dlg.getByTestId('import-page-go').click();
  await expect(dlg).toBeHidden({ timeout: 60_000 });
  await expect.poll(async () => (await scene(page)).filter((e) => e.customData?.cwPage).length, { timeout: 20_000 }).toBeGreaterThan(3);
  const meta = (await frameMeta(page))!;
  expect(meta.url).toBe(PAGE);
  expect(meta.source?.file).toBe(HTML); // the sandbox site serves /test/<file> from ~/projects/test/<file>
  await expect(panel.locator('.board-status')).toHaveText('Saved', { timeout: 20_000 });
  expect(JSON.parse(fs.readFileSync(path.join(DIR, `${BOARD}.excalidraw`), 'utf8')).elements.some((e: El) => e.customData?.cwPageFrame)).toBe(true);
  await panel.screenshot({ path: shot('v2-import-page.png') });

  // Move one imported element (keeping the frame selected), then send the changes.
  await page.evaluate(() => {
    const a = (window as unknown as { __cwExcalidrawAPI: Api }).__cwExcalidrawAPI;
    const els = a.getSceneElementsIncludingDeleted();
    const i = els.findIndex((e) => (e.customData?.cwPage as { kind?: string } | undefined)?.kind === 'button') >= 0
      ? els.findIndex((e) => (e.customData?.cwPage as { kind?: string } | undefined)?.kind === 'button')
      : els.findIndex((e) => e.customData?.cwPage && e.type === 'rectangle');
    a.updateScene({ elements: els.map((e, j) => (j === i ? { ...e, x: e.x + 160, version: e.version + 1 } : e)) });
  });
  await panel.getByRole('button', { name: '📤 Send changes to Claude' }).click();
  const box = page.locator('[data-view="conversation"] textarea');
  await expect(box).toHaveValue(/moved 160px right/, { timeout: 30_000 });
  const text = await box.inputValue();
  expect(text).toContain(PAGE);
  expect(text).toContain(`Source file: ${HTML}`);
  const png = /(\/srv\/www\/test\/\.codeworks\/uploads\/\S+\.png)/.exec(text)?.[1];
  expect(png && fs.readFileSync(png).subarray(1, 4).toString()).toBe('PNG');
  await box.fill(''); // leave the message box empty
  await page.context().close();
});

test("Browser window: To Design board draws the page as shown on a new board, opened in the worksheet's Design board window", async ({ browser }) => {
  const page = await newPage(browser);
  await openSheet(page);
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
  const view = page.getByTestId('browser-view');
  const address = view.getByRole('textbox', { name: 'Address' });
  await address.click();
  await address.fill(PAGE);
  await address.press('Enter');
  await expect(address).toHaveValue(PAGE, { timeout: 30_000 });
  await view.getByRole('button', { name: 'To Design board' }).click();
  const dlg = page.getByRole('dialog', { name: 'Send this page to a Design board' });
  await dlg.getByRole('textbox', { name: 'New board name' }).fill(TAB_BOARD);
  await dlg.getByRole('button', { name: 'Send to board' }).click();
  await expect(dlg).toBeHidden({ timeout: 60_000 });
  const panel = page.getByTestId('board-panel');
  await expect(panel).toBeVisible({ timeout: 20_000 });
  await expect(panel.getByLabel('Board', { exact: true })).toHaveValue(TAB_BOARD, { timeout: 20_000 });
  // It comes to the front (a new floating window used to open behind the Browser window, which was active).
  expect(await panel.evaluate((el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && el.contains(hit); })).toBe(true);
  await expect.poll(async () => (await frameMeta(page))?.url ?? '', { timeout: 30_000 }).toBe(PAGE);
  expect((await frameMeta(page))?.source?.file).toBe(HTML);
  await expect.poll(() => fs.existsSync(path.join(DIR, `${TAB_BOARD}.excalidraw`)) && JSON.parse(fs.readFileSync(path.join(DIR, `${TAB_BOARD}.excalidraw`), 'utf8')).elements.some((e: El) => e.customData?.cwPageFrame), { timeout: 20_000 }).toBe(true);
  await panel.screenshot({ path: shot('v2-browser-to-board.png') });
  await page.context().close();
});
