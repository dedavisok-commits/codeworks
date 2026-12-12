import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Clip, type Mark } from './helpers';

// Marked-up pictures for the Mark up topic's walkthrough (web/src/help/topics/markup.md). Against the live service, in a haiku session of its
// own in the test project; nothing here needs Claude's replies (the picture strip above the message box and the editor
// are the window's own parts). The picture that is marked up is a made-up settings card drawn by this spec, with an
// obviously fake key on it to blur. Its files go to the test project's .codeworks/uploads and are removed again.
// Each badge is the number of the walkthrough step it shows. Pictures are crops of the Conversation window and of the
// editor dialog only.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `markup marks ${RUN}`;
const UPLOADS = path.join(TEST_PROJECT, '.codeworks', 'uploads');
const CARD = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#eef2f7;font:16px system-ui,sans-serif">
<div id="card" style="width:720px;padding:28px;background:#fff;box-sizing:border-box;border-bottom:1px solid #cfd8e3">
<div style="font-size:22px;font-weight:700;margin-bottom:6px">Example app settings</div>
<div style="color:#51606f;margin-bottom:22px">A made-up screen for the Help pictures.</div>
<div style="display:flex;gap:16px;align-items:center;margin-bottom:18px"><div style="width:140px;color:#51606f">Colour theme</div><div id="theme" style="padding:8px 14px;border:1px solid #9fb0c3;border-radius:6px;width:220px">Dark</div></div>
<div style="display:flex;gap:16px;align-items:center;margin-bottom:18px"><div style="width:140px;color:#51606f">Button label</div><div id="label" style="padding:8px 14px;border:1px solid #9fb0c3;border-radius:6px;width:220px">Save changes</div></div>
<div style="display:flex;gap:16px;align-items:center"><div style="width:140px;color:#51606f">Access key</div><div id="key" style="padding:8px 14px;border:1px solid #9fb0c3;border-radius:6px;width:380px;font-family:monospace">sk-example-0000-NOT-A-REAL-KEY</div></div>
</div></body>`;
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

/** An invisible box over the union of these elements, to mark a group (the six colour dots, Undo + Redo + Clear all) as
 * one part. Removed again with overOff. */
async function over(page: Page, locs: Locator[], id: string): Promise<Locator> {
  const boxes: Clip[] = [];
  for (const l of locs) { const b = await l.boundingBox(); if (!b) throw new Error(`over ${id}: an element is not on screen`); boxes.push(b); }
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  const w = Math.max(...boxes.map((b) => b.x + b.width)) - x, h = Math.max(...boxes.map((b) => b.y + b.height)) - y;
  await page.evaluate(({ id, x, y, w, h }) => {
    document.getElementById(id)?.remove();
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const d = document.createElement('div');
    d.id = id; d.setAttribute('data-e2e-over', '1'); d.setAttribute('aria-hidden', 'true');
    d.style.cssText = `position:fixed;left:${x / z}px;top:${y / z}px;width:${w / z}px;height:${h / z}px;pointer-events:none;z-index:2147483000;`;
    document.body.appendChild(d);
  }, { id, x, y, w, h });
  return page.locator(`#${id}`);
}
const overOff = (page: Page) => page.evaluate(() => document.querySelectorAll('[data-e2e-over]').forEach((e) => e.remove()));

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

test('a picture in the message box: its thumbnail, the editor, the marked copy', async ({ browser }) => {
  const page = await newPage(browser);
  // The made-up picture, drawn in a page of its own and photographed.
  const art = await page.context().newPage();
  await art.setViewportSize({ width: 720, height: 300 });
  await art.setContent(CARD);
  const png = await art.locator('#card').screenshot();
  const keyBox = (await art.locator('#key').boundingBox())!;
  const labelBox = (await art.locator('#label').boundingBox())!;
  const imgBox = (await art.locator('#card').boundingBox())!;
  await art.close();

  const conv = await openWorksheet(page);
  const box = conv.locator('textarea');
  await box.focus();
  const paste = () => box.evaluate((el, a) => {
    const bin = atob(a.b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], a.name, { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { b64: png.toString('base64'), name: `settings-${RUN}.png` });
  await paste();
  await expect(box).toHaveValue(new RegExp(`settings-${RUN}\\.png`), { timeout: 20_000 });
  const tile = conv.getByTestId('composer-picture');
  await expect(tile).toBeVisible({ timeout: 15_000 });
  await expect(tile.locator('img')).toBeVisible();
  await page.waitForTimeout(500);

  // Walkthrough 1 and 2: the picture's thumbnail above the message box, and Mark up under it.
  const markBtn = tile.getByTestId('composer-markup');
  // Room above and below the strip of thumbnails for the badges and labels, so they don't sit on the toolbar or the path (this picture only).
  await conv.getByTestId('composer-pictures').evaluate((el) => { (el as HTMLElement).style.margin = '38px 0 34px'; });
  await marked(page, conv, 'v2-markup-step-thumb.png', [
    { target: tile.locator('img'), n: 1, label: 'the picture, as a thumbnail', shape: 'box', at: 'top-left' },
    { target: markBtn, n: 2, label: 'Mark up (or click the thumbnail)', shape: 'box', at: 'bottom-left' },
  ], [tile, box, conv.getByTestId('composer-error-cleanup')], 1);
  await conv.getByTestId('composer-pictures').evaluate((el) => { (el as HTMLElement).style.margin = ''; });

  // The editor, in a smaller window so the picture is not huge (opened at that size: it fits itself to the window).
  // The worksheet's Conversation window must still have room for the strip of thumbnails at that size.
  await page.setViewportSize({ width: 1700, height: 1000 });
  await page.waitForTimeout(500);
  // At that size the 4×2 worksheet's Conversation window is too short to show the strip, so Mark up is pressed by its
  // click event (the same button, scrolled out of its window).
  // The editor is shown at 100% text size: at a bigger one (Automatic gives 120% on a wide screen) Chromium 156 sizes
  // its 96vw x 92vh box by the page zoom too, so it runs past the window's edges (2026-10-29, reported separately).
  const unzoom = await page.addStyleTag({ content: 'html { zoom: 1 !important; }' });
  await markBtn.dispatchEvent('click');
  const ed = page.getByTestId('markup-editor');
  await expect(ed).toBeVisible();
  const canvas = ed.getByTestId('markup-canvas');
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(900); // the dialog's opening animation
  const cb = (await canvas.boundingBox())!;
  const sc = cb.width / imgBox.width;
  const at = (box: { x: number; y: number; width: number; height: number }, fx: number, fy: number) => ({ x: cb.x + (box.x - imgBox.x + box.width * fx) * sc, y: cb.y + (box.y - imgBox.y + box.height * fy) * sc });
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 }); await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up();
  };
  // Walkthrough 3: tools. An arrow to the button label, a circle round it, words, and a blur over the key.
  await ed.getByTestId('markup-tool-box').click();
  await drag(at(labelBox, -0.02, -0.1), at(labelBox, 1.02, 1.15));
  await ed.getByTestId('markup-tool-arrow').click();
  const tr = at(labelBox, 1, 0);
  await drag({ x: tr.x + 90 * sc, y: tr.y - 20 * sc }, { x: at(labelBox, 1.04, 0.5).x, y: at(labelBox, 1, 0.5).y });
  await ed.getByTestId('markup-tool-text').click();
  await page.mouse.click(tr.x + 70 * sc, tr.y - 60 * sc);
  await ed.getByTestId('markup-text-input').fill('say Send');
  await page.keyboard.press('Enter');
  await ed.getByTestId('markup-tool-blur').click();
  await drag(at(keyBox, 0.2, 0.05), at(keyBox, 0.98, 0.95));
  await expect(ed.getByTestId('markup-save')).toBeEnabled();
  await page.waitForTimeout(300);

  const swatches = ed.getByTestId('markup-color');
  const save = ed.getByTestId('markup-save');
  const eb = (await ed.boundingBox())!;
  console.log(`[markup marks] editor ${Math.round(eb.width)}x${Math.round(eb.height)}, canvas ${Math.round(cb.width)}x${Math.round(cb.height)}`);
  const toolRow = await over(page, [ed.getByTestId('markup-tool-pen'), ed.getByTestId('markup-tool-blur')], 'e2e-over-tools');
  const dots = await over(page, [swatches.first(), swatches.last()], 'e2e-over-dots');
  const history = await over(page, [ed.getByTestId('markup-undo'), ed.getByTestId('markup-redo'), ed.getByTestId('markup-clear')], 'e2e-over-history');
  await marked(page, ed, 'v2-markup-step-tools.png', [
    { target: toolRow, n: 3, shape: 'box', at: 'bottom-left' },
    { target: dots, n: 4, label: 'colour', shape: 'box', at: 'bottom-left' },
    { target: history, label: 'Undo, Redo, Clear all', shape: 'box', at: 'bottom-right' },
    { target: ed.getByTestId('markup-remove-original'), label: 'ticked and locked after a blur', shape: 'box', at: 'top-left' },
    { target: save, n: 5, shape: 'box', at: 'top-right' },
  ], [ed], 3);
  await overOff(page);

  // Walkthrough 5: Save. The marked copy takes the picture's place in the message; the green note says so.
  await save.click();
  await expect(ed).toHaveCount(0, { timeout: 30_000 });
  await unzoom.evaluate((el) => (el as Element).remove());
  await page.setViewportSize(VP);
  await page.waitForTimeout(600);
  const done = conv.getByTestId('composer-markup-done');
  await expect(done).toBeVisible({ timeout: 15_000 });
  await expect(box).toHaveValue(/-marked\.png/);
  await marked(page, conv, 'v2-markup-step-saved.png', [
    { target: done, n: 5, label: 'the marked copy is in your message', shape: 'box', at: 'top-right' },
    { target: conv.getByRole('button', { name: 'Send', exact: true }), n: 6, shape: 'box', at: 'bottom-right' },
  ], [tile, box, done, conv.getByTestId('composer-error-cleanup')]);
  await box.fill('');
  await page.context().close();
});
