import { test, expect, type Page, type Browser } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { login, shot, apiPost, chooseWindowKind, TMUX_SOCKET } from './helpers';

// The Design board in a 2.0 worksheet (ported from the 1.x board.spec, plus the 2.0 additions).
const VP = { width: 5120, height: 1440 };
const PROJECT = '/srv/www/test';
const DIR = path.join(PROJECT, 'docs', 'design');
const NAME = 'e2e-wire';
const FILE = path.join(DIR, `${NAME}.excalidraw`);
const SNAME = `board check ${Date.now().toString(36)}`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
type Api = { getSceneElements(): Array<Record<string, unknown>>; getSceneElementsIncludingDeleted(): Array<Record<string, unknown>>; updateScene(o: unknown): void; getAppState(): Record<string, unknown> };
const count = (page: Page) => page.evaluate(() => (window as unknown as { __cwExcalidrawAPI?: Api }).__cwExcalidrawAPI?.getSceneElements().length ?? -1);
const diskElements = (): Array<Record<string, unknown>> => JSON.parse(fs.readFileSync(FILE, 'utf8')).elements;
const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', tmuxName], { encoding: 'utf8' });

function cleanup() {
  for (const n of [NAME, 'e2e-flow', 'e2e-erd', 'e2e-renamed', 'e2e-tmp']) for (const ext of ['excalidraw', 'png', 'add.json']) fs.rmSync(path.join(DIR, `${n}.${ext}`), { force: true });
}

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

/** Open the test session's worksheet with its Files window turned into a Design board on the test project. */
async function openBoard(page: Page) {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: SNAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await chooseWindowKind(page, 'files', 'Design board');
  const panel = page.getByTestId('board-panel');
  await panel.waitFor();
  await panel.getByLabel('Project', { exact: true }).selectOption(PROJECT);
  return panel;
}

async function newBoard(page: Page, name: string, template: string) {
  await page.getByTestId('board-panel').getByRole('button', { name: '+ New board' }).first().click();
  const dlg = page.getByRole('dialog', { name: 'New board' });
  await dlg.locator('#bd-name').fill(name);
  await dlg.locator(`[data-template="${template}"]`).click();
  await dlg.getByTestId('board-dialog-ok').click();
}

test.beforeAll(() => cleanup());
test.afterAll(async ({ browser }) => {
  cleanup();
  // Serial mode skips the cleanup test after a failure: always end the test session here too.
  if (!tmuxName) return;
  const page = await newPage(browser);
  await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

test('setup: a test session', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: SNAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux;
  await page.context().close();
});

test('wireframe board: render, no spurious save, draw where clicked, autosave, live reload, conflict', async ({ browser }) => {
  const page = await newPage(browser);
  const panel = await openBoard(page);
  await newBoard(page, NAME, 'wireframe');
  await expect.poll(() => count(page)).toBeGreaterThan(15);
  await expect(panel.locator('.board-status')).toHaveText('Saved');
  const initialDisk = diskElements().length;
  const initialCount = await count(page);
  await page.waitForTimeout(1500);

  // No spurious save from a click on empty canvas.
  const canvas = panel.locator('.excalidraw canvas.interactive');
  const box = (await canvas.boundingBox())!;
  const mtime0 = fs.statSync(FILE).mtimeMs;
  await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.75); // empty canvas (clear of the zoom buttons bottom-left)
  await page.waitForTimeout(1500);
  expect(fs.statSync(FILE).mtimeMs).toBe(mtime0);

  // Draw a rectangle: it must land where the mouse was (CodeWorks' page zoom used to shift it ~20%).
  const before = await page.evaluate(() => (window as unknown as { __cwExcalidrawAPI: Api }).__cwExcalidrawAPI.getSceneElements().map((e) => e.id as string));
  await page.keyboard.press('r');
  const px = box.x + box.width * 0.1, py = box.y + box.height * 0.4;
  await page.mouse.move(px, py);
  await page.mouse.down();
  await page.mouse.move(px + 120, py + 60, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => count(page)).toBe(initialCount + 1);
  const where = await page.evaluate((known) => {
    const a = (window as unknown as { __cwExcalidrawAPI: Api }).__cwExcalidrawAPI;
    // The new one (not simply the last: drawn inside a frame, Excalidraw keeps it with the frame's other elements).
    const r = a.getSceneElements().find((e) => !known.includes(e.id as string)) as { x: number; y: number };
    const st = a.getAppState() as { scrollX: number; scrollY: number; zoom: { value: number }; offsetLeft: number; offsetTop: number };
    // Scene → client coordinates (what Excalidraw's sceneCoordsToViewportCoords does).
    return { x: (r.x + st.scrollX) * st.zoom.value + st.offsetLeft, y: (r.y + st.scrollY) * st.zoom.value + st.offsetTop };
  }, before);
  expect(Math.abs(where.x - px)).toBeLessThan(12);
  expect(Math.abs(where.y - py)).toBeLessThan(12);
  await expect(panel.locator('.board-status')).toHaveText('Saved');
  await expect.poll(() => diskElements().length).toBe(initialDisk + 1);
  // Only the Design board window: a whole page can show other projects' names.
  await page.locator('[data-win-id][data-view="design"]').screenshot({ path: shot('v2-board.png') });

  // Claude edits the file on disk: the board reloads live.
  const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  doc.elements.push({
    id: 'disk-rect-1', type: 'rectangle', x: 1200, y: 40, width: 120, height: 80, angle: 0, strokeColor: '#e03131', backgroundColor: '#ffc9c9',
    fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null,
    seed: 4242, version: 1, versionNonce: 4243, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
  });
  fs.writeFileSync(FILE, JSON.stringify(doc, null, 2));
  await expect.poll(() => count(page), { timeout: 10_000 }).toBe(initialCount + 2);
  await expect(panel.locator('.board-status')).toHaveText('Changed on disk, reloaded');

  // Conflict: a local unsaved edit, then the file changes underneath; "Keep mine" wins.
  await page.evaluate(() => {
    const a = (window as unknown as { __cwExcalidrawAPI: Api }).__cwExcalidrawAPI;
    const els = a.getSceneElementsIncludingDeleted().map((e, i) => (i === 0 ? { ...e, x: (e.x as number) + 7, version: (e.version as number) + 1, versionNonce: 99 } : e));
    a.updateScene({ elements: els });
  });
  const doc2 = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  doc2.elements = doc2.elements.filter((e: { id: string }) => e.id !== 'disk-rect-1');
  fs.writeFileSync(FILE, JSON.stringify(doc2, null, 2));
  await expect(panel.locator('.board-banner')).toContainText('Changed on disk');
  await panel.getByRole('button', { name: 'Keep mine' }).click();
  await expect(panel.locator('.board-status')).toHaveText('Saved');
  await expect(panel.locator('.board-banner')).toHaveCount(0);
  expect(diskElements().find((e) => e.id === 'disk-rect-1')).toBeDefined();
  await page.context().close();
});

test('other templates render', async ({ browser }) => {
  const page = await newPage(browser);
  await openBoard(page);
  await newBoard(page, 'e2e-flow', 'dataflow');
  await expect.poll(() => count(page)).toBeGreaterThanOrEqual(5);
  await newBoard(page, 'e2e-erd', 'erd');
  await expect.poll(() => count(page)).toBeGreaterThanOrEqual(8);
  await expect(page.getByTestId('board-panel').getByLabel('Board', { exact: true })).toHaveValue('e2e-erd');
  await page.context().close();
});

test('switching boards right after an edit saves the edit, never an empty board', async ({ browser }) => {
  const page = await newPage(browser);
  const panel = await openBoard(page);
  await panel.getByLabel('Board', { exact: true }).selectOption(NAME);
  await expect.poll(() => count(page)).toBeGreaterThan(15);
  await expect(panel.locator('.board-status')).toHaveText('Saved');
  const before = diskElements().length;
  // An edit, then a board switch well inside the autosave delay: the editor closes with the edit still unsaved.
  const t0 = Date.now();
  await page.evaluate(() => {
    const a = (window as unknown as { __cwExcalidrawAPI: Api }).__cwExcalidrawAPI;
    a.updateScene({ elements: [...a.getSceneElementsIncludingDeleted(), {
      id: 'switch-edit-1', type: 'rectangle', x: 1600, y: 40, width: 120, height: 80, angle: 0, strokeColor: '#1971c2', backgroundColor: 'transparent',
      fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, roundness: null,
      seed: 77, version: 1, versionNonce: 78, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
    }] });
  });
  await panel.getByLabel('Board', { exact: true }).selectOption('e2e-flow');
  expect(Date.now() - t0, 'the switch has to come before the 800 ms autosave, or this test proves nothing').toBeLessThan(700);
  await expect.poll(() => diskElements().some((e) => e.id === 'switch-edit-1'), { timeout: 10_000 }).toBe(true);
  expect(diskElements().length).toBe(before + 1);
  await page.waitForTimeout(6000); // no late save from the closed editor (it used to retry with an empty scene)
  expect(diskElements().length).toBe(before + 1);
  await page.context().close();
});

test('rename and delete', async ({ browser }) => {
  const page = await newPage(browser);
  const panel = await openBoard(page);
  await newBoard(page, 'e2e-tmp', 'blank');
  await panel.getByRole('button', { name: 'Rename' }).click();
  await page.getByRole('dialog', { name: 'Rename board' }).locator('#bd-name').fill('e2e-renamed');
  await page.getByRole('dialog', { name: 'Rename board' }).getByTestId('board-dialog-ok').click();
  await expect(panel.getByLabel('Board', { exact: true })).toHaveValue('e2e-renamed');
  expect(fs.existsSync(path.join(DIR, 'e2e-renamed.excalidraw'))).toBe(true);
  await panel.getByRole('button', { name: 'Delete', exact: true }).first().click();
  await page.getByRole('dialog', { name: 'Delete board' }).getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => fs.existsSync(path.join(DIR, 'e2e-renamed.excalidraw'))).toBe(false);
  await page.context().close();
});

test('Send to Claude: PNG written, prompt lands in the session (not submitted)', async ({ browser }) => {
  const page = await newPage(browser);
  const panel = await openBoard(page);
  await panel.getByLabel('Board', { exact: true }).selectOption(NAME);
  await expect.poll(() => count(page)).toBeGreaterThan(15);
  await panel.getByRole('button', { name: 'Send to Claude' }).click();
  const dlg = page.getByRole('dialog', { name: 'Send to Claude' });
  await expect(dlg).toBeVisible();
  expect(fs.readFileSync(path.join(DIR, `${NAME}.png`)).subarray(1, 4).toString()).toBe('PNG');
  await dlg.getByLabel('Session').selectOption(tmuxName);
  await dlg.getByLabel('Message').fill('turn it into a Bootstrap page.');
  await dlg.getByLabel('Send now (press Enter)').uncheck();
  await dlg.getByRole('button', { name: 'Insert', exact: true }).click();
  await expect.poll(screen, { timeout: 15_000 }).toMatch(/docs\/design\/e2e-wire\.png/);
  execFileSync('tmux', ['-L', TMUX_SOCKET, 'send-keys', '-t', tmuxName, 'C-u']); // leave the input line empty again
  await page.context().close();
});

test('cleanup: end the test session', async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE');
  await page.context().close();
});
