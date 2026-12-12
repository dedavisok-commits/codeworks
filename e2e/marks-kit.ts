import fs from 'node:fs';
import path from 'node:path';
import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark, SERVER, keyFor } from './helpers';

// The shared parts of the marks-<topic>.spec.ts files: marked-up pictures of single windows of the test project for the
// Help walkthroughs.
// Each spec starts a haiku session of its own in the test project the way the pilot specs
// (v2-conversation-marks.spec.ts, v2-waiting-on-you.spec.ts) do; this file only holds what they all repeat.
export const VP = { width: 5120, height: 1440 };
export const RUN = Date.now().toString(36);
export { TEST_PROJECT };


export async function newPage(browser: Browser, vp = VP): Promise<Page> {
  const ctx = await browser.newContext({ viewport: vp, screen: vp, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
export const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

/** A call to the bridge or the hooks, from this box (as the codeworks-bridge mod and Claude Code's hooks send them). `tmux` is the
 * pane the call speaks for: it sends that pane's own key; without it the shared hook token goes (a call naming no session, or a made-up one). */
export async function local(route: string, body: Record<string, unknown>, tmux?: string) {
  const r = await fetch(`${SERVER}${route}`, { method: 'POST', headers: { authorization: `Bearer ${keyFor(tmux)}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) as Record<string, unknown> | null };
}

export interface TestSession { tmux: string; sessionId: string; name: string }
/** Start a haiku session in the test project and wait until Claude Code is up. */
export async function startSession(browser: Browser, name: string, permissionMode = 'manual'): Promise<TestSession> {
  const page = await newPage(browser);
  try {
    await resetLayout(page);
    const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode, snapshot: false, name });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const s = { tmux: r.json.tmux as string, sessionId: r.json.sessionId as string, name };
    await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, s.sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
    return s;
  } finally { await page.context().close(); }
}
/** End the session and give the folder's layout back (the floating windows a spec added are part of it). */
export async function endSession(browser: Browser, s: TestSession | null) {
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    if (s?.tmux) await apiPost(page, `/api/sessions/${s.tmux}`, {}, 'DELETE').catch(() => undefined);
  } finally { await page.context().close(); }
  // After the session has ended, so nothing writes them again: its step checklist and its question list.
  if (s) for (const f of [`task-${s.sessionId.slice(0, 8)}.md`, `ask-${s.sessionId.slice(0, 8)}.json`]) fs.rmSync(path.join(TEST_PROJECT, '.codeworks', f), { force: true });
}

/** Open the test session's worksheet from Home in the standard 4×2 layout. */
export async function openWorksheet(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const homeRow = page.locator('tr', { hasText: name }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return homeRow.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await homeRow.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-win-id][data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(page.locator('[data-dock-id]')).toHaveCount(8, { timeout: 20_000 });
}
/** A window of the worksheet by its kind. */
export const win = (page: Page, view: string) => page.locator(`[data-win-id][data-view="${view}"]`).first();
/** Add a floating window from the Sessions ribbon (its menu item's name) and return it. */
export async function addWindow(page: Page, menuItem: string, view: string): Promise<Locator> {
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: menuItem, exact: true }).click();
  const w = win(page, view);
  await expect(w).toBeVisible({ timeout: 20_000 });
  return w;
}

/** A marked-up crop of the window `frame` around the marks and `also`, saved as docs/screenshots/<name>. */
export async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number, markPad?: number) {
  const m = await markUp(page, marks, { within: frame, pad: markPad });
  try { await page.screenshot({ path: shot(name), clip: await clipAroundMarks(m, frame, also, pad ?? 20) }); } finally { await m.clear(); }
}

/**
 * An invisible box laid over the page at these page coordinates (screen pixels), for a part that has no element of its
 * own (a line of the terminal's canvas). Returns a locator for it; ghostsOff takes them away.
 */
export async function ghost(page: Page, box: { x: number; y: number; width: number; height: number }, id: string): Promise<Locator> {
  await page.evaluate(({ box, id }) => {
    document.getElementById(id)?.remove();
    const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const d = document.createElement('div');
    d.id = id; d.setAttribute('data-marks-ghost', '1'); d.setAttribute('aria-hidden', 'true');
    d.style.cssText = `position:fixed;left:${box.x / z}px;top:${box.y / z}px;width:${box.width / z}px;height:${box.height / z}px;pointer-events:none;z-index:2147483000;`;
    document.body.appendChild(d);
  }, { box, id });
  return page.locator(`#${id}`);
}
/**
 * An invisible box over the union of these elements (or, with textOnly, of the text inside them: a label in a grid cell
 * that is much wider than its words), for a mark that should ring just that. Returns its locator.
 */
export async function ghostOver(page: Page, locs: Locator[], id: string, o: { textOnly?: boolean } = {}): Promise<Locator> {
  const boxes: Array<{ x: number; y: number; width: number; height: number }> = [];
  for (const l of locs) {
    const b = o.textOnly
      ? await l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })
      : await l.boundingBox();
    if (!b) throw new Error(`ghostOver ${id}: an element is not on screen`);
    boxes.push(b);
  }
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  return ghost(page, { x, y, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: Math.max(...boxes.map((b) => b.y + b.height)) - y }, id);
}
export async function ghostsOff(page: Page) { await page.evaluate(() => document.querySelectorAll('[data-marks-ghost]').forEach((e) => e.remove())); }

/** Wait for a session's status. */
export const statusOf = (page: Page, sessionId: string): Promise<string> => page.evaluate(async (sid) =>
  ((await (await fetch('/api/sessions')).json()).sessions as Array<{ id: string; status: string }>).find((s) => s.id === sid)?.status ?? '', sessionId);

/** A window's coloured header (its name and its − + ✕ buttons): put it in a picture's `also` so the picture says which window it is. */
export const head = (w: Locator) => w.locator(':scope > div').first();
