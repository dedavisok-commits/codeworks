import { test, expect } from '@playwright/test';
import { login } from './helpers';

// On a large tablet (about 1480 x 924 to the browser) the top bar ran off the right
// edge, so its end (alerts, usage, "New version available · Reload") was cut off behind a sideways scrollbar. When the
// bar doesn't fit, the ribbon wraps onto a second row instead.
for (const vp of [{ width: 1480, height: 924 }, { width: 1280, height: 800 }]) {
  test(`the top bar fits a ${vp.width} px tablet: nothing cut off, nothing to scroll sideways`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: vp, screen: vp, ignoreHTTPSErrors: true, hasTouch: true });
    const page = await ctx.newPage();
    await login(page);
    await page.getByRole('button', { name: /^Sessions/ }).first().click();
    const bar = page.locator('header.cw-titlebar');
    await expect(bar).toBeVisible();
    const m = await bar.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const kids = [...el.querySelectorAll<HTMLElement>('button, [role="toolbar"]')].map((k) => k.getBoundingClientRect()).filter((k) => k.width > 0);
      return { scroll: el.scrollWidth - el.clientWidth, right: r.right, past: kids.filter((k) => k.right > r.right + 1).length };
    });
    expect(m.scroll, 'sideways scroll inside the top bar').toBeLessThanOrEqual(1);
    expect(m.past, 'controls past the right edge').toBe(0);
    await ctx.close();
  });
}
