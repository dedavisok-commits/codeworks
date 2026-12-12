import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { TEST_RESULTS } from './helpers';
import { RUN, TEST_PROJECT, startSession, endSession, newPage, openWorksheet, addWindow, head, marked, ghostOver, type TestSession } from './marks-kit';

// Marked-up pictures of Mark up a page (the Browser window's Mark up) for its Help section
// (web/src/help/topics/browser.md › Mark up a page). The page is a made-up three-page proposal shown as one picture per
// page (the case the owner named), served by Python's http.server on a free port of this box from a demo folder in the test
// project (marks-page-markup/). Pictures are crops of the Browser window; each badge is the step of the section it shows.
//
// It starts a haiku session of its own in the test project, as the other marks specs do (on a test copy of CodeWorks, with
// CW_URL and CODEWORKS_DATA_DIR pointing at the copy, whatever `claude` the copy starts). Nothing is sent to Claude: the
// marked pages go into the message box and stay there until the session ends.
const NAME = `marks page markup ${RUN}`;
const DEMO = 'marks-page-markup';
const DEMO_DIR = path.join(TEST_PROJECT, DEMO);
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
const STARTED = Date.now();
let s: TestSession | null = null;
let server: ChildProcess | null = null;
let port = 0;

/** One page of the made-up proposal, as a picture (an SVG file: the page itself has no text, only pictures). */
const pageSvg = (n: number) => {
  const lines = Array.from({ length: 9 }, (_, i) => `<rect x="70" y="${250 + i * 44}" width="${800 - (i % 3) * 120}" height="14" rx="4" fill="#c9cfd8"/>`).join('');
  const titles = ['Proposal: new shop floor', 'Costs and timeline', 'Terms'];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="700" viewBox="0 0 1000 700"><rect width="1000" height="700" fill="#ffffff"/>
<text x="70" y="120" font-family="sans-serif" font-size="44" font-weight="700" fill="#1a2233">${titles[n - 1]}</text>
<text x="70" y="180" font-family="sans-serif" font-size="24" fill="#4b5563">Prepared March 3, 2026 · page ${n} of 3</text>${lines}
<text x="70" y="660" font-family="sans-serif" font-size="20" fill="#6b7280">Total: $48,500 · valid 30 days</text></svg>`;
};
const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Proposal ${RUN}</title>
<style>body{margin:0;background:#525659}img{display:block;margin:12px auto;width:min(94vw,calc(92vh / .7));box-shadow:0 2px 8px #0006}</style></head>
<body>${[1, 2, 3].map((n) => `<img src="page-${n}.svg" alt="page ${n}">`).join('')}</body></html>`;

const freePort = () => new Promise<number>((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const p = (srv.address() as net.AddressInfo).port; srv.close(() => resolve(p)); });
  srv.on('error', reject);
});

test.afterAll(async ({ browser }) => {
  server?.kill('SIGTERM');
  await endSession(browser, s);
  fs.rmSync(DEMO_DIR, { recursive: true, force: true });
  // The marked pages this run saved.
  const uploads = path.join(TEST_PROJECT, '.codeworks', 'uploads');
  try { for (const f of fs.readdirSync(uploads)) if (/^markup-/.test(f) && fs.statSync(path.join(uploads, f)).mtimeMs >= STARTED - 5000) fs.rmSync(path.join(uploads, f), { force: true }); } catch { /* none */ }
});

test('setup: a picture-only proposal on a free port, and a session', async ({ browser }) => {
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  fs.writeFileSync(path.join(DEMO_DIR, 'index.html'), HTML);
  for (const n of [1, 2, 3]) fs.writeFileSync(path.join(DEMO_DIR, `page-${n}.svg`), pageSvg(n));
  port = await freePort();
  server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: DEMO_DIR, stdio: 'ignore' });
  await expect.poll(async () => { try { return (await fetch(`http://127.0.0.1:${port}/`)).status; } catch { return 0; } }, { timeout: 15_000 }).toBe(200);
  s = await startSession(browser, NAME);
});

/** A freehand loop around a box on the page, drawn with the mouse. */
async function loop(page: Page, cx: number, cy: number, rx: number, ry: number) {
  await page.mouse.move(cx + rx, cy);
  await page.mouse.down();
  for (let a = 0; a <= Math.PI * 2.1; a += Math.PI / 18) await page.mouse.move(cx + rx * Math.cos(a), cy + ry * Math.sin(a));
  await page.mouse.up();
}
async function line(page: Page, x0: number, y0: number, x1: number, y1: number) {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 12, y0 + ((y1 - y0) * i) / 12);
  await page.mouse.up();
}

test('Mark up: the button, the tools with marks and notes, Next page and Send to Claude', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Browser', 'browser');
  const bw = frame.getByTestId('browser-view');
  const address = bw.getByLabel('Address');
  await address.fill(`localhost:${port}`);
  await address.press('Enter');
  await expect(address).toHaveValue(`http://localhost:${port}/`, { timeout: 40_000 });
  const button = bw.getByTestId('page-markup-toggle');
  await expect(button).toBeEnabled({ timeout: 30_000 });
  await page.waitForTimeout(1500);

  // Step 1: Mark up, next to Pick.
  await marked(page, frame, 'v2-browser-markup-step-button.png', [
    { target: button, n: 1, label: 'Mark up', shape: 'box', at: 'bottom-right' },
  ], [head(frame), bw.getByTestId('pick-toggle'), bw.locator('canvas').first()], 20, 3);

  // Step 2: the tools, a red loop and a yellow highlight on the page, and two numbered notes (the second one open).
  await button.click();
  const layer = bw.getByTestId('page-markup');
  const canvas = layer.getByTestId('page-markup-canvas');
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await expect(layer.getByTestId('page-markup-status')).toHaveText('Page 1 of 3', { timeout: 15_000 });
  const b = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) => [b.x + b.width * fx, b.y + b.height * fy] as const;
  // The page picture fills the middle of the frozen window: its title at about a fifth of the way down.
  const [tx, ty] = at(0.33, 0.2);
  await loop(page, tx, ty, b.width * 0.24, b.height * 0.07);
  await layer.getByTestId('page-markup-tool-highlight').click();
  const [hx0, hy] = at(0.14, 0.27), [hx1] = at(0.5, 0.27);
  await line(page, hx0, hy, hx1, hy);
  await layer.getByTestId('page-markup-tool-note').click();
  const [n1x, n1y] = at(0.66, 0.2);
  await page.mouse.click(n1x, n1y);
  const note = layer.getByTestId('page-markup-note');
  await note.locator('textarea').fill('call it "Proposal: shop floor upgrade"');
  await note.getByTestId('page-markup-note-done').click();
  const [n2x, n2y] = at(0.62, 0.86);
  await page.mouse.click(n2x, n2y);
  await note.locator('textarea').fill('the total is $46,900 now');
  await expect(layer.getByTestId('page-markup-status')).toHaveText('Page 1 of 3 · 1 pen, 1 highlight, 2 notes');
  await page.mouse.move(0, 0);
  await marked(page, frame, 'v2-browser-markup-step-tools.png', [
    { target: await ghostOver(page, [layer.getByTestId('page-markup-tool-pen'), layer.getByTestId('page-markup-tool-note')], 'g-tools'), n: 2, shape: 'box', at: 'top-left' },
    { target: await ghostOver(page, [canvas], 'g-marks'), n: 3, label: 'drawn on the page', shape: 'box', at: 'top-left', inside: true },
    { target: note, n: 4, label: 'a numbered note', shape: 'box', at: 'top-right' },
  ], [head(frame)], 20, 3);
  await note.getByTestId('page-markup-note-done').click();

  // Steps 3 and 4: which page it is, Next page and Send to Claude.
  await marked(page, frame, 'v2-browser-markup-step-send.png', [
    { target: layer.getByTestId('page-markup-status'), n: 5, shape: 'box', at: 'bottom-left' },
    { target: await ghostOver(page, [layer.getByTestId('page-markup-next'), layer.getByTestId('page-markup-send')], 'g-send'), n: 6, shape: 'box', at: 'bottom-right' },
  ], [head(frame), layer.getByTestId('page-markup-notes')], 20, 3);

  // Next page really sends this page and moves on to page 2 (its notes start at 1 again); then Send to Claude ends it.
  await layer.getByTestId('page-markup-next').click();
  await expect(layer.getByTestId('page-markup-status')).toHaveText('Page 2 of 3 · 1 sent', { timeout: 30_000 });
  await expect(layer.getByTestId('page-markup-notes')).toHaveCount(0);
  const [px, py] = at(0.4, 0.5);
  await layer.getByTestId('page-markup-tool-note').click();
  await page.mouse.click(px, py);
  await note.locator('textarea').fill('move this part to page 1');
  await note.getByTestId('page-markup-note-done').click();
  await layer.getByTestId('page-markup-send').click();
  await expect(layer).toHaveCount(0, { timeout: 30_000 });
  await expect(bw.getByText('2 marked pages are in the message box. Read it and press Send.')).toBeVisible();
  const saved = fs.readdirSync(path.join(TEST_PROJECT, '.codeworks', 'uploads')).filter((f) => /^markup-.*-[12]\.png$/.test(f) && fs.statSync(path.join(TEST_PROJECT, '.codeworks', 'uploads', f)).mtimeMs >= STARTED);
  expect(saved.length).toBe(2);
  // A copy of each marked page for a look (test-results is never committed); the uploads' own go after the run.
  for (const f of saved) fs.copyFileSync(path.join(TEST_PROJECT, '.codeworks', 'uploads', f), path.join(TEST_RESULTS, f));
  await page.context().close();
});
