import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark, TEST_SITE } from './helpers';

// Marked-up pictures for the Before and after topic's walkthrough (web/src/help/topics/before-after.md), the owner
// Against the live service, in a
// haiku session of its own in the test project, with a Browser window on a made-up page of the test project (served by
// Apache from ~/projects/test/demo). Claude's change is played by this spec: it rewrites that page between Snap before and
// Compare now, so the pictures hold whatever Claude would have done. Each badge is the number of the walkthrough step it
// shows. Pictures are crops of the Browser window only (the test project's own page). The
// page and the before-/after- pictures the run made are removed again.
const VP = { width: 5120, height: 2000 };
const RUN = Date.now().toString(36);
const NAME = `before after marks ${RUN}`;
const PAGE_FILE = path.join(TEST_PROJECT, 'demo', `marks-ba-${RUN}.html`);
const URL = `${TEST_SITE}/demo/marks-ba-${RUN}.html`;
const UPLOADS = path.join(TEST_PROJECT, '.codeworks', 'uploads');
const STARTED = Date.now();
const html = (changed: boolean) => `<!doctype html><meta charset="utf-8"><title>Example page</title>
<body style="margin:0;font:18px system-ui,sans-serif;background:#fff;color:#1b2733">
<div style="padding:40px 60px;max-width:760px">
<h1 style="margin:0 0 ${changed ? 48 : 12}px;font-size:34px;color:${changed ? '#0b7a3b' : '#1b2733'}">Welcome to the example page</h1>
<p style="margin:0 0 28px;line-height:1.5">A made-up page for the Help pictures. Claude changes the heading's colour and the gap under it, and the button.</p>
<div style="display:inline-block;padding:12px 26px;border-radius:8px;font-weight:700;color:#fff;background:${changed ? '#c2410c' : '#2563eb'}">${changed ? 'Save and continue' : 'Save changes'}</div>
<p style="margin:36px 0 0;color:#51606f">Footer text that does not change.</p>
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

function cleanUp() {
  fs.rmSync(PAGE_FILE, { force: true });
  try {
    for (const f of fs.readdirSync(UPLOADS)) {
      if (!/^(before|after)-/.test(f)) continue;
      if (fs.statSync(path.join(UPLOADS, f)).mtimeMs >= STARTED - 5000) fs.rmSync(path.join(UPLOADS, f), { force: true });
    }
  } catch { /* none */ }
}

test.afterAll(async ({ browser }) => {
  cleanUp();
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project, and the page', async ({ browser }) => {
  fs.writeFileSync(PAGE_FILE, html(false));
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  await page.context().close();
});

test('Snap before, the change, Compare now: the view, the slider, Not yet', async ({ browser }) => {
  const page = await newPage(browser);
  const conv = await openWorksheet(page);
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Browser', exact: true }).click();
  const view = page.getByTestId('browser-view');
  await expect(view).toBeVisible();
  const address = view.getByRole('textbox', { name: 'Address' });
  await address.click(); await address.fill(URL); await address.press('Enter');
  await expect(address).toHaveValue(URL, { timeout: 30_000 });
  const canvas = view.locator('canvas');
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => {
    if (c.width < 100) return 0;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set<number>();
    for (let i = 0; i < d.length; i += 4 * 997) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
    return seen.size;
  }), { timeout: 30_000 }).toBeGreaterThan(2);
  await page.waitForTimeout(800);
  const vb = (await view.boundingBox())!;
  console.log(`[before-after marks] browser window ${Math.round(vb.width)}x${Math.round(vb.height)}`);

  // Walkthrough 2: Snap before. The note and the bar under the toolbar.
  const snap = view.getByTestId('snap-before');
  await expect(snap).toBeEnabled();
  await snap.click();
  const bar = view.getByTestId('compare-bar');
  await expect(bar).toBeVisible({ timeout: 30_000 });
  const note = view.getByText(/Before picture taken\. Now ask Claude/);
  await expect(note).toBeVisible();
  await marked(page, view, 'v2-before-after-step-snap.png', [
    { target: snap, n: 2, label: 'Snap before', shape: 'box', at: 'top-left' },
    { target: bar, n: 2, label: 'the bar: when it was taken, and what comes next', shape: 'box', at: 'bottom-right', inside: true },
  ], [snap, bar, note]);

  // The change (Claude's part, played here), then "Compare now": the after picture without waiting for Claude.
  fs.writeFileSync(PAGE_FILE, html(true));
  await view.getByTestId('compare-now').click();
  const ba = view.getByTestId('before-after');
  await expect(ba).toBeVisible({ timeout: 60_000 });
  await expect(view.getByTestId('ba-status')).toContainText(/changed part/, { timeout: 60_000 });
  await page.waitForTimeout(800);

  // Walkthrough 5, 6, 7 and 8: the view: the count of changed parts, the pink outlines, and its buttons.
  const status = view.getByTestId('ba-status');
  const sbs = view.getByTestId('ba-side');
  const slider = view.getByTestId('ba-slider');
  const outline = view.getByTestId('ba-outline');
  await marked(page, view, 'v2-before-after-step-view.png', [
    { target: status, n: 5, label: 'how many parts changed', shape: 'box', at: 'bottom-left' },
    { target: sbs, n: 6, shape: 'box', at: 'top-left' },
    { target: slider, n: 6, shape: 'box', at: 'top-right' },
    { target: view.getByTestId('ba-area-before').first(), n: 5, label: 'pink outline: a part that changed', shape: 'box', at: 'bottom-left' },
    { target: view.getByTestId('ba-area').first(), n: 5, shape: 'box', at: 'bottom-right', inside: true },
    { target: view.getByTestId('ba-notyet'), n: 8, shape: 'box', at: 'top-left' },
    { target: view.getByTestId('ba-ok'), n: 7, shape: 'box', at: 'top-right' },
  ], [view.getByTestId('ba-before'), view.getByTestId('ba-after'), view.getByTestId('ba-area-before').last(), view.getByTestId('ba-area').last(), view.getByTestId('ba-sizes')]);

  // Walkthrough 6: Slider: drag the slider under the picture; left of the pink line is before, right is after.
  await slider.click();
  const range = view.getByTestId('ba-range');
  await expect(range).toBeVisible();
  await range.scrollIntoViewIfNeeded();
  await range.evaluate((el: HTMLInputElement) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(el, '45'); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(400);
  await marked(page, view, 'v2-before-after-step-slider.png', [
    { target: range, n: 6, label: 'drag: left of the line is before, right of it is after', shape: 'box', at: 'top-left' },
    { target: sbs, label: 'Side by side again', shape: 'box', at: 'bottom-left' },
  ], [ba]);
  await sbs.click();

  // Walkthrough 8: Not yet: say what still isn't right.
  await view.getByTestId('ba-notyet').click();
  const nbox = view.getByTestId('ba-notyet-box');
  await expect(nbox).toBeVisible();
  await view.getByTestId('ba-note').fill('the gap under the heading is still too big');
  await marked(page, view, 'v2-before-after-step-notyet.png', [
    { target: view.getByTestId('ba-note'), n: 8, label: 'what still is not right', shape: 'box', at: 'top-right', inside: true },
    { target: view.getByTestId('ba-notyet-send'), n: 8, label: 'puts your note and both pictures in the message box', shape: 'box', at: 'bottom-right' },
  ], [nbox]);
  // Leave nothing in the message box or waiting: Looks right ends the comparison.
  await view.getByTestId('ba-notyet').click();
  await view.getByTestId('ba-ok').click();
  await expect(ba).toHaveCount(0);
  void outline; void conv;
  await page.context().close();
});
