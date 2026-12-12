import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark, type Clip } from './helpers';

// Shared parts of the marked-up Help picture specs (e2e/marks-<topic>.spec.ts): a haiku session in the test project,
// its worksheet opened from Home in the standard layout, a window added to it, and the marked crop itself. Pictures are
// single-window (or single-dialog) crops of the test project only.
export const VP = { width: 5120, height: 1440 };
export const RUN = Date.now().toString(36);

export async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
export const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

export interface Started { tmux: string; sessionId: string }
/** A haiku session in the test project, started (its session_start seen). */
export async function startSession(page: Page, name: string, permissionMode = 'manual'): Promise<Started> {
  // Other specs start sessions in the test project at the same time: a clash on the next free tmux name is tried again.
  let r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode, snapshot: false, name });
  for (let i = 0; i < 6 && r.status === 400 && JSON.stringify(r.json).includes('duplicate session'); i++) {
    await page.waitForTimeout(500 + Math.random() * 2500);
    r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode, snapshot: false, name });
  }
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const started = { tmux: String(r.json.tmux), sessionId: String(r.json.sessionId) };
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, started.sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  return started;
}
export async function endSession(page: Page, tmux: string) {
  if (tmux) await apiPost(page, `/api/sessions/${tmux}`, {}, 'DELETE').catch(() => undefined);
}

/** Open the session's worksheet from Home in the standard 4×2 layout; returns its Conversation window. */
export async function openWorksheet(page: Page, name: string): Promise<Locator> {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: name }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-win-id][data-view="conversation"]');
  await expect(conv).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(conv.locator('textarea')).toBeVisible({ timeout: 20_000 });
  return conv;
}

/** Add a window from the menu bar's Add window menu (it floats in the middle); returns its frame. */
export async function addWindow(page: Page, menuName: string | RegExp, view: string): Promise<Locator> {
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: menuName, exact: typeof menuName === 'string' }).click();
  const frame = page.locator(`[data-win-id][data-view="${view}"]`);
  await expect(frame).toBeVisible({ timeout: 20_000 });
  return frame;
}

/** A marked-up crop around the marks and `also`, cut to `frame` (a window, or a dialog). */
export async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number, room = 20) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, room) }); } finally { await m.clear(); }
}

/** A marked-up crop with a clip of your own (the marks still stay inside `frame`). */
export async function markedClip(page: Page, frame: Locator, name: string, marks: Mark[], clip: (m: { extent: Clip }) => Promise<Clip>, pad?: number) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { await page.screenshot({ path: shot(name), clip: await clip(m) }); } finally { await m.clear(); }
}

/** Make a floating window (what Add window makes) this big, in CSS pixels, and where it sits (left/top, optional): a
 * narrower window makes a picture whose text stays readable when Help shows it at its own width. The page's resize
 * observer takes the new size into the layout. */
export async function sizeFloat(page: Page, frame: Locator, w: number, h: number, at?: { left: number; top: number }) {
  await frame.evaluate((el, a) => {
    const f = el.closest('[data-testid="float-window"]') as HTMLElement | null;
    if (!f) throw new Error('sizeFloat: not a floating window');
    const host = f.parentElement as HTMLElement; // positioned in fractions of this grid
    f.style.width = `${a.w}px`; f.style.height = `${a.h}px`;
    if (a.at) { f.style.left = `${(a.at.left / host.clientWidth) * 100}%`; f.style.top = `${(a.at.top / host.clientHeight) * 100}%`; }
  }, { w, h, at });
  await page.waitForTimeout(400);
}

let regionN = 0;
/** An invisible box laid over `base` (grown by `grow` on every side, in screen pixels), to mark or crop to a part of the
 * page that has no element of its own (the dialog and a margin around it, the first lines of a text box). */
export async function region(page: Page, base: Locator, grow = 0, part?: { x: number; y: number; w: number; h: number }): Promise<Locator> {
  const b = await base.boundingBox();
  if (!b) throw new Error('region: the element is not on screen');
  const id = `cw-e2e-region-${regionN++}`;
  const r = part ? { x: b.x + part.x, y: b.y + part.y, width: part.w, height: part.h } : b;
  await page.evaluate(({ id, r, grow }) => {
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const d = document.createElement('div');
    d.id = id; d.setAttribute('aria-hidden', 'true');
    d.style.cssText = `position:fixed;pointer-events:none;opacity:0;left:${(r.x - grow) / z}px;top:${(r.y - grow) / z}px;width:${(r.width + 2 * grow) / z}px;height:${(r.height + 2 * grow) / z}px;`;
    document.body.appendChild(d);
  }, { id, r, grow });
  return page.locator(`#${id}`);
}
/** An invisible box over the union of these elements, grown by `grow` (for a picture of a popup together with what it opened from). */
export async function regionOf(page: Page, locs: Locator[], grow = 0): Promise<Locator> {
  const bs = await Promise.all(locs.map(async (l) => { const b = await l.boundingBox(); if (!b) throw new Error('regionOf: an element is not on screen'); return b; }));
  const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
  const r = Math.max(...bs.map((b) => b.x + b.width)), bt = Math.max(...bs.map((b) => b.y + b.height));
  const root = page.locator('html');
  const hb = (await root.boundingBox())!;
  return region(page, root, grow, { x: x - hb.x, y: y - hb.y, w: r - x, h: bt - y });
}
export async function clearRegions(page: Page) {
  await page.evaluate(() => document.querySelectorAll('[id^="cw-e2e-region-"]').forEach((e) => e.remove()));
}

export { shot, apiPost, TEST_PROJECT, login };
