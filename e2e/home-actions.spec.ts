import { test, expect, type Page } from '@playwright/test';
import { login } from './helpers';

// Home's Sessions table at the widths people really use: Open, End and Resume must be in view and clickable with no sideways
// scrolling (2026-10-31: a table wider than its card pushed them out of sight, and a check of the name alone didn't see it).
// Only reads the page (the checks add pretend buttons and rows in their own browser, never on the server), so it is safe
// against a test copy or the live CodeWorks; it needs at least one session listed.
// 2026-11-23: a running row's Sleep button (the Sleep feature adds a pin and Sleep to the row) sat past the pinned column's
// right edge, and this check saw it only when it happened to measure after the features had loaded. Now it waits for the
// features list and always adds a pretend feature's four buttons to every row first, so what it measures doesn't depend on
// which features are on or how fast they load.

const table = (page: Page) => page.getByTestId('home-sessions').locator('table');

/**
 * Every row's actions cell gets what a feature on the home.sessionRow slot adds (a display: contents group, as Slot draws
 * it) holding four more buttons, like Sleep's pin and Sleep plus two more; returns how many cells got them.
 */
async function addPretendFeature(page: Page) {
  return await table(page).evaluate((t) => {
    const cells = [...t.querySelectorAll<HTMLElement>('[data-testid=row-actions]')];
    for (const c of cells) {
      const host = c.querySelector(':scope > div') ?? c;
      const g = document.createElement('div');
      g.setAttribute('data-slot', 'home.sessionRow');
      g.style.display = 'contents';
      g.innerHTML = '<span style="margin-left:6px;display:inline-flex;gap:4px"><button>Pin</button><button>Sleep</button></span><button>Pretend chip</button><button>Pretend badge</button>';
      host.appendChild(g);
    }
    return cells.length;
  });
}

/**
 * The actions of the first rows (all their buttons), each fully inside its own pinned cell (inside the padding), inside the
 * table's scroller, and on top at its middle.
 */
async function actionsInView(page: Page) {
  return await table(page).evaluate((t) => {
    const sc = t.parentElement!;
    const box = sc.getBoundingClientRect();
    // Boxes are in screen pixels, sizes and padding in CSS pixels: z converts (the Text size zooms the page).
    const z = box.width / sc.offsetWidth;
    const scRight = box.right - (sc.offsetWidth - sc.clientWidth - sc.clientLeft) * z; // the scroller's right edge without its scrollbar
    return [...t.querySelectorAll<HTMLElement>('[data-testid=row-actions]')].slice(0, 12).flatMap((c) => [...c.querySelectorAll<HTMLElement>('button')].map((b) => {
      b.scrollIntoView({ block: 'nearest' }); // down to the row, as a person would; never sideways past the pin
      const cell = c.getBoundingClientRect(), cs = getComputedStyle(c);
      const r = b.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        name: b.textContent,
        left: r.left >= Math.max(box.left, cell.left + parseFloat(cs.paddingLeft) * z) - 1,
        right: r.right <= Math.min(scRight, cell.right - parseFloat(cs.paddingRight) * z) + 1,
        onTop: !!top && (b === top || b.contains(top)),
      };
    }));
  });
}

for (const [width, height] of [[924, 1400], [1200, 900], [1456, 900], [1480, 924], [1848, 1200], [1920, 1080], [2560, 1300], [5120, 1440]]) {
  test(`Home's actions stay in view at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    // The features list (which features add to the rows) has arrived before anything is measured.
    const features = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/features');
    await login(page);
    await features;
    await expect(table(page).locator('[data-testid=row-actions]').first()).toBeVisible();
    expect(await addPretendFeature(page)).toBeGreaterThan(0);
    await table(page).evaluate((t) => { t.parentElement!.scrollLeft = 0; });
    for (const b of await actionsInView(page)) expect(b, `${b.name}`).toMatchObject({ left: true, right: true, onTop: true });
    // The page itself never scrolls sideways, and the pin stays put when the table does.
    await table(page).evaluate((t) => { t.parentElement!.scrollLeft = 9999; });
    for (const b of await actionsInView(page)) expect(b, `${b.name}`).toMatchObject({ right: true, onTop: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });
}

test('on a narrow window the Sessions card takes the whole width, and Text size counts', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await login(page);
  const wide = async () => (await page.getByTestId('home-sessions').boundingBox())!.width;
  expect(await wide()).toBeGreaterThan(1000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect.poll(wide).toBeLessThan(900);
  await page.evaluate(() => document.documentElement.style.setProperty('zoom', '1.25'));
  await expect.poll(wide).toBeGreaterThan(1000);
});

test('focusing a pinned button leaves the table where it is', async ({ page }) => {
  await page.setViewportSize({ width: 1480, height: 924 });
  await login(page);
  const first = table(page).locator('[data-testid=row-actions] button').first();
  await expect(first).toBeVisible();
  const left = await table(page).evaluate((t) => { t.parentElement!.scrollLeft = 120; t.parentElement!.querySelector<HTMLElement>('[data-testid=row-actions] button')!.focus(); return t.parentElement!.scrollLeft; });
  expect(left).toBe(120);
});

// The left column's New project and New session (the Projects card's own buttons): in view with no scrolling at all, on the
// a very wide desktop screen and a large tablet, at Text sizes up to 150% (a feature card with a wide minimum stretched the
// column, so both buttons sat past its right edge; a long Needs you list could push them below the fold). A pretend feature
// card 2000 pixels wide, forty Needs you rows and a pretend Handed off card are put in for the check (only in this
// browser), then the buttons must be fully inside the column's box and the window, and on top at their middle.
async function projectButtonsInView(page: Page) {
  return await page.getByTestId('home-left').evaluate((col) => {
    const box = col.getBoundingClientRect();
    const head = col.querySelector<HTMLElement>('[data-testid=new-project]')!.parentElement!;
    return [...head.querySelectorAll<HTMLElement>('button')].filter((b) => /^(New project|New session)$/.test(b.textContent!.trim())).map((b) => {
      const r = b.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        name: b.textContent!.trim(),
        inColumn: r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1,
        inWindow: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight,
        onTop: !!top && (b === top || b.contains(top)),
      };
    });
  });
}

// [width, height, Text size, touch]: the tablet is a touch screen, where Fluent's buttons are taller.
for (const [width, height, zoom, touch] of [[5120, 1440, 1, false], [5120, 1440, 1.2, false], [5120, 1440, 1.5, false], [5120, 1440, 2, false],
  [1480, 924, 1, true], [1480, 924, 1.12, true], [1480, 924, 1.25, true], [1480, 924, 1.5, true], [924, 1400, 1, true], [924, 1400, 1.5, true],
  [1200, 900, 1, false], [1920, 1080, 1, false]] as const) {
  test(`Home's New project and New session stay in view at ${width} x ${height}, Text size ${Math.round(zoom * 100)}%${touch ? ', touch' : ''}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, ignoreHTTPSErrors: true });
    try {
      const page = await ctx.newPage();
      await login(page);
      const col = page.getByTestId('home-left');
      await expect(col.getByTestId('new-project')).toBeVisible();
      // The Text size as Shell sets it (useWinChrome): the page zoom and --cw-scale.
      const setZoom = () => page.evaluate((z) => { document.documentElement.style.setProperty('zoom', String(z)); document.documentElement.style.setProperty('--cw-scale', String(z)); }, zoom);
      await setZoom();
      const rows = await col.evaluate((c) => {
        // A feature card (home.card slot: a display: contents wrapper round the card) with a 2000-pixel minimum width.
        const slot = document.createElement('div');
        slot.setAttribute('data-slot', 'home.card');
        slot.style.display = 'contents';
        slot.innerHTML = '<section data-testid="wide-card" style="display:grid"><div style="white-space:nowrap;width:max-content;min-width:2000px">A card far wider than the column</div></section>';
        c.appendChild(slot);
        const needs = c.querySelector('[data-testid=home-needs]')!;
        for (let i = 0; i < 40; i++) { const d = document.createElement('div'); d.textContent = `A waiting row ${i}`; d.style.padding = '8px 0'; needs.appendChild(d); }
        // A Handed off card (it sits under Needs you) with one row.
        const handed = document.createElement('div');
        handed.className = needs.className;
        handed.setAttribute('data-testid', 'pretend-handed-off');
        handed.innerHTML = '<b>Handed off</b><div>old handed off to new</div><div>The new session is running. End the old one once you are done with it.</div><div><button>End old</button> <button>Keep it running</button></div>';
        c.querySelector('[data-testid=home-top]')!.appendChild(handed);
        return needs.children.length;
      });
      expect(rows).toBeGreaterThanOrEqual(40);
      await expect(col.getByTestId('wide-card')).toBeAttached();
      await expect(col.getByTestId('pretend-handed-off')).toBeAttached();
      await setZoom(); // again, in case the settings arrived since and Shell set its own
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).zoom)).toBe(String(zoom));
      await col.evaluate((c) => { c.scrollTop = 0; c.scrollLeft = 0; });
      const got = await projectButtonsInView(page);
      expect(got.map((b) => b.name).sort()).toEqual(['New project', 'New session']);
      for (const b of got) expect(b, `${b.name}`).toMatchObject({ inColumn: true, inWindow: true, onTop: true });
      // The column never scrolls sideways; the wide card scrolls inside itself.
      expect(await col.evaluate((c) => c.scrollWidth <= c.clientWidth + 1)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    } finally { await ctx.close(); }
  });
}
