import { expect, type Locator, type Page } from '@playwright/test';
import { apiPost, TEST_PROJECT } from './helpers';

// Shared by window-groups.spec.ts and marks-window-groups.spec.ts: a session in the test project, opening its
// worksheet, and dragging windows by their headers with the real mouse (the drag code listens to pointer events).

/** Start a session in the test project over the API. It does not wait for Claude Code's first report: these specs only
 * need the worksheet, and a test copy's Claude Code reports to the live CodeWorks, not to the copy. */
export async function startPlainSession(page: Page, name: string): Promise<{ tmux: string; sessionId: string }> {
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return { tmux: r.json.tmux as string, sessionId: r.json.sessionId as string };
}

/** Open the named session's worksheet from Home, with whatever layout is saved for the project. */
export async function openSession(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: name }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-win-id][data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
}

/** Layout > Classic 4 × 2 (eight plain windows). */
export async function classic(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Layout', exact: true }).click();
  await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(page.locator('[data-dock-id]')).toHaveCount(8, { timeout: 20_000 });
}

/** The spots (a plain window or a group) of the worksheet, docked and floating. */
export const spots = (page: Page) => page.locator('[data-spot]');
/** A window frame by the kind in front. */
export const frame = (page: Page, view: string) => page.locator(`[data-spot][data-view="${view}"]`).first();
/** The header of a spot (the tab strip of a group). */
export const headerOf = (spot: Locator) => spot.locator('[data-tab-drop]').first();

/** A point on a header where a press starts a whole-spot drag (the empty part, not a tab or a button), in page pixels. */
export async function emptySpot(header: Locator): Promise<{ x: number; y: number }> {
  const handle = await header.elementHandle();
  const p = await handle!.evaluate((h) => {
    const r = h.getBoundingClientRect();
    const y = r.top + r.height / 2;
    for (let x = r.right - 6; x > r.left; x -= 4) if (document.elementFromPoint(x, y) === h) return { x, y };
    return null;
  });
  if (!p) throw new Error('emptySpot: no empty part on this header');
  return p;
}

/** Press at `from`, move in steps to `to`; the button stays down (call drop() to let go). */
export async function dragStart(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 8, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.waitForTimeout(250);
}
export async function drop(page: Page) { await page.mouse.up(); await page.waitForTimeout(500); }

/** The centre of a locator's box. */
export async function centre(l: Locator): Promise<{ x: number; y: number }> {
  const b = await l.boundingBox();
  if (!b) throw new Error('centre: not on screen');
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** The views of a saved layout row, column by column (floats last), tabs included. */
export interface SavedWin { id: string; view: string; size?: number; scale?: number; tabs?: Array<{ view: string }>; front?: string }
export async function savedLayout(page: Page): Promise<{ cols?: Array<{ windows: SavedWin[]; size?: number }>; rows?: unknown; floats?: SavedWin[] } | null> {
  const r = await page.evaluate(async (folder) => (await (await fetch(`/api/layouts?folder=${encodeURIComponent(folder)}`)).json()).layout, TEST_PROJECT);
  return r;
}
