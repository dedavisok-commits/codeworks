import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { login, shot, apiPost, TEST_PROJECT, markUp, clipAroundMarks, type Mark, type Clip } from './helpers';

// Shared by the marks-<topic>.spec.ts files that make the marked-up Help pictures of the start, home, new-session,
// new-project, interview, sessions, handoff, layouts, windows, screens, top-bar, settings, help and shortcuts topics
//. Every picture is a crop of the test project's own UI (a window, a card, a dialog, the tab bar):
// anything else on the page (other projects, real sessions, alerts) is hidden or left out of the crop.
export const VP = { width: 5120, height: 1440 };

export async function newPage(browser: Browser, vp = VP): Promise<Page> {
  const ctx = await browser.newContext({ viewport: vp, screen: vp, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
export const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT');

/** A haiku session in the test project, started over the API; waits until CodeWorks has heard it start. */
export async function startTestSession(page: Page, name: string, extra: Record<string, unknown> = {}): Promise<{ tmux: string; sessionId: string }> {
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name, ...extra });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const sessionId = r.json.sessionId as string;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 40_000 }).toBeGreaterThan(0);
  return { tmux: r.json.tmux as string, sessionId };
}
export async function endSession(page: Page, tmux: string) { if (tmux) await apiPost(page, `/api/sessions/${tmux}`, {}, 'DELETE').catch(() => undefined); }

/** Home: the Sessions list row of the named session (refreshing until it is listed). */
export async function homeRow(page: Page, name: string): Promise<Locator> {
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: name }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  return row;
}
/** Open the named session's worksheet from Home in the standard 4x2 layout; returns its Conversation window. */
export async function openWorksheet(page: Page, name: string): Promise<Locator> {
  const row = await homeRow(page, name);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  const conv = page.locator('[data-win-id][data-view="conversation"]');
  await expect(conv).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout', exact: true }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await expect(conv.locator('textarea')).toBeVisible({ timeout: 20_000 });
  return conv;
}

/** A marked-up picture: a crop of `frame` around the marks and `also`. */
export async function marked(page: Page, frame: Locator, name: string, marks: Mark[], also: Locator[] = [], pad?: number, margin = 20, tweak?: (c: Clip) => Clip) {
  const m = await markUp(page, marks, { within: frame, pad });
  try { const c = await clipAroundMarks(m, frame, also, margin); await page.screenshot({ path: shot(name), clip: tweak ? tweak(c) : c }); } finally { await m.clear(); }
}

/** Hide (display:none) every element of `rows` inside `root` except those `keep` matches, so a picture of a card shows
 * only the test project's rows. Returns the undo. */
export async function keepOnly(root: Locator, rowSel: string, keepText: string | RegExp, exactSel?: string): Promise<() => Promise<void>> {
  const src = keepText instanceof RegExp ? keepText.source : keepText;
  const isRe = keepText instanceof RegExp;
  // The rows may still be loading (Home lists its projects a moment after its buttons show): try again for up to 15 s.
  const hide = () => root.evaluate((el, a: { rowSel: string; src: string; isRe: boolean; exactSel?: string }) => {
    const re = a.isRe ? new RegExp(a.src) : null;
    let kept = 0;
    el.querySelectorAll<HTMLElement>(a.rowSel).forEach((r) => {
      const t = a.exactSel ? (r.querySelector(a.exactSel)?.textContent ?? '').trim() : r.textContent ?? '';
      const ok = a.exactSel ? t === a.src : re ? re.test(t) : t.includes(a.src);
      if (ok) { kept++; return; }
      r.dataset.e2eWas = r.style.display; r.style.display = 'none'; r.dataset.e2eHidden = '1';
    });
    return kept;
  }, { rowSel, src, isRe, exactSel });
  let n = await hide();
  for (let i = 0; n === 0 && i < 30; i++) { await root.page().waitForTimeout(500); n = await hide(); }
  if (n === 0) throw new Error(`keepOnly: no ${rowSel} matches ${String(keepText)}`);
  return async () => { await root.evaluate((el) => el.querySelectorAll<HTMLElement>('[data-e2e-hidden]').forEach((r) => { r.style.display = r.dataset.e2eWas ?? ''; delete r.dataset.e2eHidden; })); };
}

/** Hide the top bar's alert pills (the elements between the ribbon and the limit meters): they name real sessions, so no
 * picture shows them; and blank the limit meters' numbers (blankMeters). Returns how many alert elements it hid. */
export async function hideAlerts(page: Page) {
  const n = await page.evaluate(() => {
    const tb = document.querySelector('header [role="toolbar"]');
    let n = 0;
    for (let el = tb?.nextElementSibling as HTMLElement | null; el && el.getAttribute('data-testid') !== 'usage-meters'; el = el.nextElementSibling as HTMLElement | null) {
      if (el.getBoundingClientRect().width > 0 || el.textContent?.trim()) { el.style.visibility = 'hidden'; n++; }
    }
    return n;
  });
  await blankMeters(page);
  return n;
}

/** The 5-hour and Weekly limit meters are the owner's live account data: keep their labels and tracks (so a picture shows
 * where they are) but hide the percentages, the reset times and the bars' fill. Harmless when there are no meters. */
export async function blankMeters(page: Page) {
  await page.evaluate(() => {
    const m = document.querySelector('[data-testid="usage-meters"]');
    if (!m) return;
    m.querySelectorAll<HTMLElement>('b').forEach((b) => { b.style.visibility = 'hidden'; });
    m.querySelectorAll<HTMLElement>('[data-testid="meter-5h"], [data-testid="meter-week"]').forEach((d) => {
      const kids = Array.from(d.children) as HTMLElement[]; // the label, the track, the reset line
      if (kids[2]) kids[2].style.visibility = 'hidden';
      const fill = kids[1]?.firstElementChild as HTMLElement | undefined;
      if (fill) fill.style.width = '0';
    });
  });
}

/** Hide these elements for a moment (visibility, layout kept); returns the undo. */
export async function hideTemp(l: Locator): Promise<() => Promise<void>> {
  if (await l.count() === 0) throw new Error('hideTemp: nothing to hide');
  await l.evaluateAll((els) => els.forEach((e) => { const h = e as HTMLElement; h.dataset.e2eVis = h.style.visibility; h.style.visibility = 'hidden'; }));
  return async () => { await l.evaluateAll((els) => els.forEach((e) => { const h = e as HTMLElement; h.style.visibility = h.dataset.e2eVis ?? ''; delete h.dataset.e2eVis; })).catch(() => undefined); };
}

/** Make everything on the page except this dialog (the page, other dialogs) invisible, so a picture of the dialog can't
 * show what is behind it. Returns the undo. */
export async function isolate(page: Page, dlg: Locator): Promise<() => Promise<void>> {
  const handle = await dlg.elementHandle();
  if (!handle) throw new Error('isolate: the dialog is not on the page');
  await page.evaluate((d) => {
    for (const el of Array.from(document.body.children) as HTMLElement[]) {
      if (el.contains(d) || el.tagName === 'SCRIPT') continue;
      el.dataset.e2eIso = el.style.visibility; el.style.visibility = 'hidden';
    }
  }, handle);
  return async () => { await page.evaluate(() => document.querySelectorAll<HTMLElement>('[data-e2e-iso]').forEach((e) => { e.style.visibility = e.dataset.e2eIso ?? ''; delete e.dataset.e2eIso; })); };
}

/** Wait until the element and every ancestor are fully opaque (a dialog fades in; a picture taken earlier shows the page through it). */
export async function settled(l: Locator) {
  await expect.poll(() => l.evaluate((el) => { let o = 1; for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; })).toBe(1);
}

/** An invisible box over the union of these elements (or of their text), grown by `grow` screen pixels on every side, to
 * mark or crop a part that has no element of its own, or to mark a pair of neighbours as one. Remove with overOff. */
export async function over(page: Page, locs: Locator[], id: string, o: { grow?: number; growLeft?: number; textOnly?: boolean } = {}): Promise<Locator> {
  const boxes: Clip[] = [];
  for (const l of locs) {
    const b = o.textOnly
      ? await l.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })
      : await l.boundingBox();
    if (!b) throw new Error(`over ${id}: an element is not on screen`);
    boxes.push(b);
  }
  const g = o.grow ?? 0;
  const x = Math.min(...boxes.map((b) => b.x)) - g - (o.growLeft ?? 0), y = Math.min(...boxes.map((b) => b.y)) - g;
  const w = Math.max(...boxes.map((b) => b.x + b.width)) + g - x, h = Math.max(...boxes.map((b) => b.y + b.height)) + g - y;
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
export async function overOff(page: Page) { await page.evaluate(() => document.querySelectorAll('[data-e2e-over]').forEach((e) => e.remove())); }

/** New session's yellow box "N other sessions are running in this folder" lists whatever else runs in the test project
 * just now (other specs' sessions): hide the whole box (not just its text) for a picture. Harmless when it isn't there. */
export async function hideSameFolderBox(dlg: Locator, page?: Page) {
  const hide = () => dlg.evaluate((root) => {
    const re = /(other sessions? (is|are)|Another session is) running in this folder/;
    const hits = Array.from(root.querySelectorAll<HTMLElement>('div')).filter((d) => re.test(d.textContent ?? '') && parseFloat(getComputedStyle(d).borderTopWidth) > 0);
    // the outermost one that has a border of its own is the box
    const box = hits.find((d) => !hits.some((o) => o !== d && o.contains(d)));
    if (box) box.style.display = 'none';
    return !!box;
  });
  // The box fills in a moment after the dialog opens (it asks which sessions run in the folder): wait for it up to 5 s.
  for (let i = 0; i < 12; i++) { if (await hide()) return; await dlg.page().waitForTimeout(400); }
  void page;
}
