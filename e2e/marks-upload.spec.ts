import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark } from './helpers';

// Marked-up pictures for the Upload topic's walkthroughs (web/src/help/topics/upload.md). Against the live service, in a haiku session of
// its own in the test project; nothing here needs Claude's replies (the Conversation window's Upload button, a paste
// and a drop are the window's own parts). The files go to the test project's .codeworks/uploads and are removed again.
// Each badge is the number of the walkthrough step it shows (the three walkthroughs, With Upload, With drag and drop and
// With paste, each count from 1: the caption says which). Pictures are crops of the Conversation window, of the
// drop frame's message, and of the bar at the top of the worksheet (test project only).
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `upload marks ${RUN}`;
const UPLOADS = path.join(TEST_PROJECT, '.codeworks', 'uploads');
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, 20) }); } finally { await m.clear(); }
}

async function openWorksheet(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-win-id][data-view="conversation"]');
  await expect(conv).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(conv.locator('textarea')).toBeVisible({ timeout: 20_000 });
  return conv;
}

/** Remove what this run put in the test project's uploads folder (the names carry this run's id). */
function cleanUploads() {
  try { for (const f of fs.readdirSync(UPLOADS)) if (f.includes(RUN)) fs.rmSync(path.join(UPLOADS, f), { force: true }); } catch { /* none */ }
}

test.afterAll(async ({ browser }) => {
  cleanUploads();
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  await page.context().close();
});

test('With Upload, With paste and With drag and drop', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openWorksheet(page);
  const box = conv.locator('textarea');
  const upload = conv.getByTestId('composer-upload');
  const send = conv.getByRole('button', { name: 'Send', exact: true });
  await expect(upload).toBeVisible();

  // How to open it: the Upload button in the toolbar, and the message box where Ctrl+V pastes (no step numbers here: these
  // are the ways in, not the walkthrough's steps).
  await page.mouse.move(0, 0);
  await marked(page, conv, 'v2-upload-open.png', [
    { target: upload, label: 'Upload', shape: 'box', at: 'top-left' },
    { target: box, label: 'paste here with Ctrl+V', shape: 'box', at: 'bottom-left', inside: true },
  ], [box, upload, send, conv.getByRole('button', { name: /^Mode:/ }).first(), conv.getByTestId('composer-error-cleanup')]);

  // With Upload 1 and 2: click in the box where the path should go; click Upload (it opens the computer's file window).
  await box.fill('Please read ');
  await box.focus();
  await marked(page, conv, 'v2-upload-step-button.png', [
    { target: box, n: 1, label: 'the cursor: the path goes here', shape: 'box', at: 'bottom-left', inside: true },
    { target: upload, n: 2, label: 'Upload: pick files', shape: 'box', at: 'top-left' },
  ], [box, upload, conv.getByRole('button', { name: /^Mode:/ }).first(), conv.getByTestId('composer-error-cleanup')]);

  // With Upload 3 and 4: the picked file's path is in the message box; write around it and Send.
  await conv.getByTestId('composer-upload-input').setInputFiles([{ name: `report-${RUN}.txt`, mimeType: 'text/plain', buffer: Buffer.from('uploaded for the Help pictures\n') }]);
  await expect(box).toHaveValue(new RegExp(`report-${RUN}\\.txt`), { timeout: 20_000 });
  await marked(page, conv, 'v2-upload-step-path.png', [
    { target: box, n: 3, label: "the file's path is at the cursor", shape: 'box', at: 'bottom-left', inside: true },
    { target: send, n: 4, shape: 'box', at: 'bottom-right' },
  ], [box, send]);

  // With paste 2: a picture pasted into the box is saved and its path goes in (the picture shows as a thumbnail above).
  await box.fill('');
  // A made-up picture to paste (drawn on a canvas: some boxes and a line of text), so the thumbnail is plainly "a picture", not a piece of CodeWorks.
  const pngB64 = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 200;
    const g = c.getContext('2d')!;
    g.fillStyle = '#dbeafe'; g.fillRect(0, 0, 320, 200);
    g.fillStyle = '#2563eb'; g.fillRect(0, 0, 320, 36);
    g.fillStyle = '#ffffff'; g.font = 'bold 18px sans-serif'; g.fillText('A copied screenshot', 12, 24);
    g.fillStyle = '#93c5fd'; g.fillRect(16, 56, 130, 60); g.fillRect(166, 56, 138, 60);
    g.fillStyle = '#1e3a8a'; g.fillRect(16, 136, 288, 10); g.fillRect(16, 158, 200, 10);
    return c.toDataURL('image/png').split(',')[1];
  });
  await box.focus();
  await box.evaluate((el, a) => {
    const bin = atob(a.b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], a.name, { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { b64: pngB64, name: `pasted-${RUN}.png` });
  await expect(box).toHaveValue(new RegExp(`pasted-${RUN}\\.png`), { timeout: 20_000 });
  const thumb = conv.getByTestId('composer-picture').first();
  await expect(thumb.locator('img')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => thumb.locator('img').evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), { timeout: 20_000 }).toBe(true);
  await marked(page, conv, 'v2-upload-step-paste.png', [
    { target: box, n: 2, label: 'Ctrl+V: the pasted picture is saved and its path goes in', shape: 'box', at: 'bottom-left', inside: true },
    { target: thumb, n: 2, shape: 'box', at: 'top-right', inside: true }, // the thumbnail, with Mark up: its badge inside its top-right corner (the blank part of the picture), clear of the toolbar above and the path below
  ], [box, thumb, conv.getByTestId('composer-error-cleanup')]);
  await box.fill('');

  // With drag and drop 2 and 3: let go over the Conversation window. The bar at the top of the worksheet says it, and the
  // paths are added at the end of the box.
  const files = async () => page.evaluateHandle((name) => {
    const dt = new DataTransfer();
    dt.items.add(new File(['dropped for the Help pictures\n'], `notes-${name}.txt`, { type: 'text/plain' }));
    dt.items.add(new File(['more\n'], `list-${name}.txt`, { type: 'text/plain' }));
    return dt;
  }, RUN);
  const dt = await files();
  await box.dispatchEvent('drop', { dataTransfer: dt });
  const bar = page.getByTestId('sheet-message');
  await expect(bar).toBeVisible({ timeout: 10_000 });
  await expect(bar).toContainText(/Uploaded: /, { timeout: 30_000 });
  await expect(box).toHaveValue(new RegExp(`notes-${RUN}\\.txt`), { timeout: 10_000 });
  {
    // The bar sits at the top middle of the worksheet, over whatever window is there: those are hidden for this picture
    // (only the bar and the background show), then shown again.
    const wins = page.locator('[data-win-id]');
    await wins.evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).dataset.cwWasVisible = (e as HTMLElement).style.visibility; (e as HTMLElement).style.visibility = 'hidden'; }));
    // The menu bar's Allow, Deny and Stop Claude show faintly behind the bar's corner: hidden too, so only the bar shows.
    const ribbon = page.getByRole('button', { name: /^(Allow|Deny|Stop Claude)$/ });
    await ribbon.evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).dataset.cwWasVisible = (e as HTMLElement).style.visibility; (e as HTMLElement).style.visibility = 'hidden'; }));
    // Its badge sits under the bar's left end (at the bottom), clear of everything above it.
    const m = await markUp(page, [{ target: bar, n: 3, label: 'the bar at the top of the worksheet', shape: 'box', at: 'bottom-left' }]);
    try {
      const bb = (await bar.boundingBox())!;
      const x = Math.max(0, Math.min(bb.x, m.extent.x) - 24), y = Math.max(0, Math.min(bb.y, m.extent.y) - 24);
      const right = Math.max(bb.x + bb.width, m.extent.x + m.extent.width) + 24, bottom = Math.max(bb.y + bb.height, m.extent.y + m.extent.height) + 24;
      await page.screenshot({ path: shot('v2-upload-step-bar.png'), clip: { x, y, width: right - x, height: bottom - y } });
    } finally {
      await m.clear();
      await ribbon.evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).style.visibility = (e as HTMLElement).dataset.cwWasVisible ?? ''; }));
      await wins.evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).style.visibility = (e as HTMLElement).dataset.cwWasVisible ?? ''; }));
    }
  }
  await marked(page, conv, 'v2-upload-step-dropped.png', [
    { target: box, n: 2, label: 'the dropped files: their paths at the end of the message box', shape: 'box', at: 'bottom-left', inside: true },
  ], [box, send, conv.getByTestId('composer-error-cleanup')]);

  // With drag and drop 1: files dragged over the worksheet show a dashed blue frame with this message. A smaller window
  // for this one picture, and the windows under the frame hidden, so it shows only the frame.
  await page.setViewportSize({ width: 1500, height: 800 });
  await page.waitForTimeout(500);
  const dt2 = await files();
  await box.dispatchEvent('dragenter', { dataTransfer: dt2 });
  const msg = page.getByText(/^Drop to send to (this server|this server)$/); // the clean edition says "this server"
  await expect(msg).toBeVisible();
  const frame = msg.locator('xpath=../..');
  await expect(page.getByTestId('sheet-message')).toHaveCount(0, { timeout: 30_000 }); // the drop's own bar has gone
  await page.locator('[data-win-id]').evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).style.visibility = 'hidden'; }));
  const fb = (await frame.boundingBox())!;
  const m = await markUp(page, [
    { target: msg.locator('xpath=..'), n: 1, label: 'the dashed blue frame round the worksheet, with this message', shape: 'box', at: 'top-right' },
  ], { pad: 8 });
  await page.screenshot({ path: shot('v2-upload-step-dropframe.png'), clip: { x: fb.x, y: fb.y, width: fb.width, height: fb.height } });
  await m.clear();
  await page.context().close();
});
