import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { RUN, TEST_PROJECT, newPage, startSession, endSession, openWorksheet, addWindow, head, marked, ghostOver, type TestSession } from './marks-kit';
import { TMUX_SOCKET } from './helpers';

// Marked-up pictures of the Browser window for its Help walkthrough (web/src/help/topics/browser.md). Against the live service, in a haiku session
// of its own in the test project. The page is a small demo page served by Python's http.server on a free port of this box,
// from a demo folder in the test project (marks-browser/). The Project pages menu and the empty window's site list name
// every project on this box, so no picture opens or shows them. Pictures are crops of the Browser window (and of the
// To Design board box); each badge is the number of the walkthrough step it shows.
const VP = { width: 5120, height: 1440 };
const NAME = `marks browser ${RUN}`;
const DEMO = 'marks-browser';
const DEMO_DIR = path.join(TEST_PROJECT, DEMO);
const HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Parts ${RUN}</title>
<style>body{margin:0;font:16px sans-serif;background:#fff;color:#1a2233}#save{position:absolute;left:40px;top:60px;width:200px;height:50px;background:#dc2626;color:#fff;border:0;font-size:18px}
h1{position:absolute;left:40px;top:160px;margin:0;font-size:26px;width:420px;height:40px}</style></head>
<body><button id="save" class="btn primary">Save order</button><h1 class="page-title">Parts on hand</h1></body></html>
`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
const STARTED = Date.now();
let s: TestSession | null = null;
let server: ChildProcess | null = null;
let port = 0;

const freePort = () => new Promise<number>((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => resolve(p)); });
  srv.on('error', reject);
});

test.afterAll(async ({ browser }) => {
  server?.kill('SIGTERM');
  await endSession(browser, s);
  fs.rmSync(DEMO_DIR, { recursive: true, force: true });
  // The before- and after- pictures Snap before and Compare now saved for this run.
  const uploads = path.join(TEST_PROJECT, '.codeworks', 'uploads');
  try { for (const f of fs.readdirSync(uploads)) if (/^(before|after)-/.test(f) && fs.statSync(path.join(uploads, f)).mtimeMs >= STARTED - 5000) fs.rmSync(path.join(uploads, f), { force: true }); } catch { /* none */ }
});

test('setup: a demo page on a free port, and a haiku session', async ({ browser }) => {
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  fs.writeFileSync(path.join(DEMO_DIR, 'index.html'), HTML);
  port = await freePort();
  server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: DEMO_DIR, stdio: 'ignore' });
  await expect.poll(async () => { try { return (await fetch(`http://127.0.0.1:${port}/`)).status; } catch { return 0; } }, { timeout: 15_000 }).toBe(200);
  s = await startSession(browser, NAME);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
});

test('the window: a page opened, the toolbar, Pick with a note, the picks bar, To Design board', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Browser', 'browser');
  const bw = frame.getByTestId('browser-view');
  const address = bw.getByLabel('Address');
  const pick = bw.getByTestId('pick-toggle');

  // Walkthrough 1 and 2: an address typed and opened; the toolbar's buttons.
  await address.fill(`localhost:${port}`);
  await address.press('Enter');
  await expect(address).toHaveValue(`http://localhost:${port}/`, { timeout: 40_000 });
  await expect(pick).toBeEnabled({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const canvas = bw.locator('canvas');
  const k = await canvas.evaluate((c: HTMLCanvasElement) => c.getBoundingClientRect().width / c.clientWidth);
  const reach = bw.getByRole('button', { name: 'Reach' });
  const pages = bw.getByRole('button', { name: /Project pages/ });
  await marked(page, frame, 'v2-browser-step-open.png', [
    { target: pages, n: 1, label: 'pages of this box', shape: 'box', at: 'bottom-left' },
    { target: address, n: 1, label: 'the address: type one and press Enter', shape: 'box', at: 'bottom-right' },
    { target: await ghostOver(page, [bw.getByRole('button', { name: 'Back' }), bw.getByRole('button', { name: 'Reload' })], 'g-nav'), n: 2, shape: 'box', at: 'bottom-right' },
    { target: canvas, n: 2, label: 'the page: click, scroll, type', shape: 'box', at: 'bottom-left', inside: true },
    { target: reach, n: 12, shape: 'box', at: 'bottom-left' },
  ], [head(frame)], 20, 3);

  // Walkthrough 4, 5, 10 and 11: the buttons for sending Claude a picture, picking, comparing and the Design board.
  const whole = bw.getByText('Whole page', { exact: true });
  const toClaude = bw.getByRole('button', { name: 'Send to Claude' });
  const snap = bw.getByTestId('snap-before');
  const toBoard = bw.getByRole('button', { name: 'To Design board' });
  await marked(page, frame, 'v2-browser-step-toolbar.png', [
    { target: pick, n: 5, shape: 'box', at: 'bottom-left' },
    { target: snap, n: 10, shape: 'box', at: 'bottom-left' },
    { target: await ghostOver(page, [bw.getByRole('switch'), whole, toClaude], 'g-send'), n: 4, shape: 'box', at: 'bottom-right' },
    { target: toBoard, n: 11, shape: 'box', at: 'bottom-right' },
  ], [head(frame), canvas], 20, 3);

  // Walkthrough 11: To Design board: the box, new board or existing, the page whole or just what is visible.
  await toBoard.click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'Send this page to a Design board' });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(800); // the box finishes opening before it is measured
  await marked(page, dialog, 'v2-browser-step-board.png', [
    { target: await ghostOver(page, [dialog.getByText('A new board', { exact: true }), dialog.getByRole('textbox')], 'g-new'), n: 11, shape: 'box', at: 'top-right' },
    { target: await ghostOver(page, [dialog.getByText('Whole page (from the top', { exact: false })], 'g-whole', { textOnly: true }), shape: 'box' },
    { target: dialog.getByRole('button', { name: 'Send to board' }), n: 11, shape: 'box', at: 'top-right' },
  ], [dialog], 20, 3);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);

  // Walkthrough 5 and 6: Pick on (Picking…), a part clicked: a numbered outline and its note box.
  const at = (x: number, y: number) => ({ position: { x: x * k, y: y * k } });
  await pick.click();
  await expect(pick).toHaveText('Picking…');
  await canvas.click(at(140, 85));
  const note = bw.getByTestId('pick-note');
  await expect(note).toBeVisible({ timeout: 15_000 });
  await note.getByRole('textbox').fill('make this button green');
  await marked(page, frame, 'v2-browser-step-pick.png', [
    { target: pick, n: 5, shape: 'box', at: 'bottom-left' },
    { target: note, n: 6, label: 'what should change here?', shape: 'box', at: 'bottom-right' },
  ], [head(frame), canvas], 20, 3);
  await note.getByRole('button', { name: 'Done' }).click();

  // Walkthrough 7 and 8: a second pick; the bar above the page lists them; Send all N to Claude.
  await canvas.click(at(140, 180));
  await expect(note).toBeVisible({ timeout: 15_000 });
  await note.getByRole('textbox').fill('say "Parts in stock"');
  await note.getByRole('button', { name: 'Done' }).click();
  const bar = bw.getByTestId('pick-bar');
  await expect(bar).toContainText('2 picked');
  await expect(bw.getByTestId('pick-badge-2')).toBeVisible();
  await marked(page, frame, 'v2-browser-step-picked.png', [
    { target: await ghostOver(page, [bar.locator('xpath=./*[1]'), bar.getByRole('button', { name: /^2 / })], 'g-picks'), n: 7, shape: 'box', at: 'bottom-left' },
    { target: bw.getByTestId('pick-send'), n: 8, shape: 'box', at: 'bottom-right' },
  ], [head(frame), bar, canvas], 20, 3);
  await bar.getByRole('button', { name: 'Clear all' }).click();

  // Walkthrough 9: the Before / after view that opens when Claude's turn ends. Claude's change is played here (the demo page
  // is rewritten between Snap before and Compare now, which is the same view that opens by itself after a Pick).
  if (/Picking/.test(await pick.innerText())) await pick.click(); // Pick is still on from step 5 and 6: sending the picks turns it off
  await snap.click();
  await expect(bw.getByTestId('compare-bar')).toBeVisible({ timeout: 30_000 });
  fs.writeFileSync(path.join(DEMO_DIR, 'index.html'), HTML.replace('#dc2626', '#16a34a').replace('Save order', 'Save order now').replace('Parts on hand', 'Parts in stock'));
  await bw.getByTestId('compare-now').click();
  const view = bw.getByTestId('before-after');
  await expect(view).toBeVisible({ timeout: 60_000 });
  await expect(bw.getByTestId('ba-status')).toContainText(/changed part/, { timeout: 60_000 });
  await page.waitForTimeout(800);
  await page.mouse.move(0, 0);
  await marked(page, frame, 'v2-browser-step-compare.png', [
    { target: await ghostOver(page, [bw.getByTestId('ba-before'), bw.getByTestId('ba-after')], 'g-ba'), n: 9, label: 'the Before / after view, over the page', shape: 'box', at: 'bottom-left', inside: true },
    { target: await ghostOver(page, [bw.getByTestId('ba-notyet'), bw.getByTestId('ba-ok')], 'g-ba-buttons'), n: 9, label: 'Looks right or Not yet', shape: 'box', at: 'bottom-left' },
  ], [head(frame), bw.getByTestId('ba-status')], 20, 3);
  await bw.getByTestId('ba-ok').click();
  await expect(view).toHaveCount(0);
  await page.context().close();
});
