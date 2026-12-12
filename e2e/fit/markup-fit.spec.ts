import { test, expect, type Page, type Locator } from '@playwright/test';
import zlib from 'node:zlib';

// The Mark up editors fit the window at any text size. Text size zooms the whole page (Shell.tsx
// useWinChrome), and under that zoom Chromium grows a box sized in vw/vh with it: the picture editor's 96vw x 92vh box was
// 115% of the window at 120% (Automatic on a 5120 px screen), so its Save button sat off the right edge. Each case opens the
// real editor (web/fit/main.tsx) at a text size and a window size and checks that the editor, its Save (or Send to Claude)
// button and the picture are all inside the window, and that a stroke lands on the picture where the pointer drew it.

/** A plain grey PNG of w x h: the picture being marked up. */
function greyPng(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.alloc(1 + w * 3, 0xc8); row[0] = 0;
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PIC = { w: 1600, h: 1000 };
const PNG = greyPng(PIC.w, PIC.h);

/** Every /api request answered here: nothing reaches a CodeWorks. */
async function answerApi(page: Page) {
  await page.route('**/api/**', async (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/pictures' || u.pathname === '/api/browser/markup/picture') return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    if (u.pathname === '/api/browser/markup/freeze') return route.fulfill({ json: { token: 'fit', width: PIC.w, height: PIC.h, url: 'https://example.com/', title: 'Example page', place: null } });
    if (u.pathname === '/api/me') return route.fulfill({ json: { csrf: 'fit' } });
    return route.fulfill({ json: {} });
  });
}

type Box = { x: number; y: number; width: number; height: number };
async function box(l: Locator): Promise<Box> {
  const b = await l.boundingBox();
  if (!b) throw new Error('not on the page');
  return b;
}
/** `inner` lies inside `outer` (1 px of rounding allowed). */
function expectInside(inner: Box, outer: Box, what: string) {
  const r = (n: number) => Math.round(n * 10) / 10;
  const msg = `${what}: ${JSON.stringify({ x: r(inner.x), y: r(inner.y), right: r(inner.x + inner.width), bottom: r(inner.y + inner.height) })} not inside ${JSON.stringify({ x: r(outer.x), y: r(outer.y), right: r(outer.x + outer.width), bottom: r(outer.y + outer.height) })}`;
  expect(inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1, msg).toBe(true);
}

/** Draws a short stroke at (fx, fy) of the canvas as it shows on screen, then checks the canvas's own pixels there turned
 * red: the mark is where the pointer was, at this text size. */
async function strokeLandsWhereDrawn(page: Page, canvas: Locator, fx: number, fy: number) {
  const b = await box(canvas);
  const x = b.x + b.width * fx, y = b.y + b.height * fy;
  await page.mouse.move(x - 6, y);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.move(x + 6, y, { steps: 3 });
  await page.mouse.up();
  // Polled: the stroke is drawn by React's next effect, a moment after the pointer is let go.
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement, at) => {
    const g = c.getContext('2d')!;
    const px = Math.round(c.width * at.fx), py = Math.round(c.height * at.fy);
    const d = g.getImageData(px - 2, py - 2, 5, 5).data;
    let hits = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] - d[i + 1] > 25 && d[i] - d[i + 2] > 25) hits++; // redder than the grey picture (a thin stroke on a small canvas is pale)
    return hits;
  }, { fx, fy }), { message: `a stroke drawn at ${Math.round(fx * 100)}%, ${Math.round(fy * 100)}% of the picture lands there` }).toBeGreaterThan(0);
}

const SCALES = [0.8, 1, 1.2, 1.25, 1.5];
const WINDOWS = [{ width: 5120, height: 1440 }, { width: 1920, height: 1080 }, { width: 1280, height: 720 }, { width: 1024, height: 640 }];

test.describe('the picture editor (Mark up before it goes to Claude)', () => {
  for (const scale of SCALES) for (const vp of WINDOWS) {
    test(`fits at ${Math.round(scale * 100)}% text size in a ${vp.width} x ${vp.height} window`, async ({ page }) => {
      await page.setViewportSize(vp);
      await answerApi(page);
      await page.goto(`/index.html?show=editor&scale=${scale}`);
      const ed = page.getByTestId('markup-editor');
      const canvas = ed.getByTestId('markup-canvas');
      await expect(canvas).toBeVisible();
      const screen = { x: 0, y: 0, ...vp };
      expectInside(await box(ed), screen, 'the editor');
      expectInside(await box(ed.getByTestId('markup-save')), screen, 'Save');
      expectInside(await box(ed.getByRole('button', { name: 'Cancel' })), screen, 'Cancel');
      expectInside(await box(canvas), await box(ed), 'the picture');
      // The editor uses the room it has: most of the window, not a small box in the middle.
      const e = await box(ed);
      expect(e.width / vp.width).toBeGreaterThan(0.9);
      expect(e.height / vp.height).toBeGreaterThan(0.85);
      await ed.getByTestId('markup-tool-pen').click();
      await strokeLandsWhereDrawn(page, canvas, 0.7, 0.6);
      await expect(ed.getByTestId('markup-save')).toBeEnabled();
    });
  }
});

test.describe('Mark up a page (in the Browser window)', () => {
  const CASES = [
    ...SCALES.map((scale) => ({ scale, win: '1400x900', vp: { width: 1920, height: 1080 } })),
    { scale: 1.2, win: '2400x1100', vp: { width: 5120, height: 1440 } },
    { scale: 1.2, win: '1200x800', vp: { width: 5120, height: 1440 } },
    { scale: 1.25, win: '420x480', vp: { width: 1280, height: 720 } },
    { scale: 1.5, win: '560x400', vp: { width: 1280, height: 720 } },
  ];
  for (const c of CASES) {
    test(`fits its window at ${Math.round(c.scale * 100)}% text size, window ${c.win} in ${c.vp.width} x ${c.vp.height}`, async ({ page }) => {
      await page.setViewportSize(c.vp);
      await answerApi(page);
      await page.goto(`/index.html?show=page&scale=${c.scale}&win=${c.win}`);
      const win = await box(page.getByTestId('fit-window'));
      const pm = page.getByTestId('page-markup');
      const canvas = pm.getByTestId('page-markup-canvas');
      await expect(canvas).toBeVisible();
      expectInside(win, { x: 0, y: 0, ...c.vp }, 'the window');
      expectInside(await box(pm), win, 'Mark up a page');
      expectInside(await box(pm.getByTestId('page-markup-send')), win, 'Send to Claude');
      expectInside(await box(pm.getByTestId('page-markup-next')), win, 'Next page');
      expectInside(await box(pm.getByTestId('page-markup-close')), win, 'Close');
      expectInside(await box(canvas), win, 'the picture');
      await strokeLandsWhereDrawn(page, canvas, 0.3, 0.4);
      await expect(pm.getByTestId('page-markup-send')).toBeEnabled();
    });
  }
});
