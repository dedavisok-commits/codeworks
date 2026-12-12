import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { platform } from '@floating-ui/dom';

// Fluent's pop-ups under the page zoom (reported 2026-11-09: a floating window's text size and close buttons couldn't be
// clicked while their help showed). Text size zooms <html>; Floating UI, which places Fluent's tooltips, menus and
// popovers, learns that zoom from the portal box each pop-up sits in (its drawn size over its CSS size). Fluent's box is
// 0 px tall, so up and down it read no zoom and every pop-up landed (zoom - 1) x its distance from the top too low: a
// tooltip above a button lower on the page sat on the button. theme.css gives the box a plain height (no border: a
// border's clientTop, unzoomed, skews Floating UI's screen-position maths and hid tooltips from 140 % text size) and
// makes tooltips take no pointer events. The real check in Chromium, mouse and touch, at several text sizes:
// e2e/float-tooltips.spec.ts.

const CSS = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'theme.css'), 'utf8');

/**
 * A portal box as Floating UI sees it under `zoom`: CSS size from its style and offset size, drawn size zoomed. A top
 * border of `border` px pulled up by the same margin (the first try at this fix) puts its drawn top above the page and
 * gives it a clientTop, which (like every client and offset size) is in unzoomed CSS pixels.
 */
function box(cssWidth: number, cssHeight: number, zoom: number, border = 0): HTMLElement {
  const el = document.createElement('div');
  el.style.width = `${cssWidth}px`;
  el.style.height = `${cssHeight}px`;
  Object.defineProperty(el, 'offsetWidth', { value: cssWidth });
  Object.defineProperty(el, 'offsetHeight', { value: cssHeight + border });
  Object.defineProperty(el, 'clientTop', { value: border });
  const top = -border * zoom;
  const height = (cssHeight + border) * zoom;
  el.getBoundingClientRect = () => ({ x: 0, y: top, left: 0, top, right: cssWidth * zoom, bottom: top + height, width: cssWidth * zoom, height, toJSON: () => ({}) });
  document.body.appendChild(el);
  return el;
}

/** Where Floating UI thinks a pop-up placed `y` CSS px down its portal box is on the screen (its overflow checks use this). */
async function screenY(el: HTMLElement, y: number): Promise<number> {
  const r = await platform.convertOffsetParentRelativeRectToViewportRelativeRect({ rect: { x: 0, y, width: 10, height: 10 }, offsetParent: el, strategy: 'absolute' });
  return r.y;
}

/** The portal-box rule in theme.css: its declarations, or null. */
function portalRule(): Record<string, string> | null {
  const m = CSS.match(/body > \[data-portal-node='true'\] \{([^}]*)\}/);
  if (!m) return null;
  return Object.fromEntries(m[1].split(';').map((d) => d.split(':').map((x) => x.trim())).filter((d) => d[0]).map(([k, v]) => [k, v]));
}

describe('Fluent pop-ups under the page zoom', () => {
  it('a 0 px tall portal box reads as no zoom up and down (why pop-ups landed too low)', async () => {
    const s = await platform.getScale(box(2286, 0, 1.2));
    expect(s.x).toBeCloseTo(1.2, 5);
    expect(s.y).toBe(1);
  });

  it('a top border pulled up off the page reads the zoom but puts the overflow checks off by border x (zoom - 1)', async () => {
    for (const zoom of [1.2, 1.5, 2]) {
      const el = box(2286, 0, zoom, 100);
      expect((await platform.getScale(el)).y).toBeCloseTo(zoom, 5);
      // A pop-up 500 CSS px down is drawn at 500 x zoom, but Floating UI's overflow checks see it 100 x (zoom - 1) higher:
      // once that passes the button's height, its hide check calls the button hidden and the tooltip never shows.
      expect(await screenY(el, 500)).toBeCloseTo(500 * zoom - 100 * (zoom - 1), 5);
    }
  });

  it('theme.css gives the portal box a plain height, no border or margin, and no clicks of its own', async () => {
    const rule = portalRule();
    expect(rule, 'the portal-box rule in theme.css').not.toBeNull();
    expect(Object.keys(rule!).filter((k) => /^(border|margin|padding)/.test(k)), 'nothing that moves its inside or gives it a clientTop').toEqual([]);
    const h = Number(/^(\d+)px$/.exec(rule!.height ?? '')?.[1]);
    expect(h).toBeGreaterThanOrEqual(50); // tall enough that rounding to device pixels can't skew the zoom read
    expect(rule!['pointer-events']).toBe('none');
    // Fluent copies the provider's theme classes (its background colour included) onto every portal box; with a height,
    // an opaque box is a solid band over the top bar, so the rule must make it transparent.
    expect(rule!.background ?? rule!['background-color'], 'the portal box is made transparent').toBe('transparent');
    expect(CSS).toMatch(/body > \[data-portal-node='true'\] > \* \{ pointer-events: auto; \}/); // the pop-ups in it take clicks
    for (const zoom of [1, 1.12, 1.2, 1.5, 2]) {
      const el = box(2286, h, zoom);
      const s = await platform.getScale(el);
      expect(s.x).toBeCloseTo(zoom, 5);
      expect(s.y).toBeCloseTo(zoom, 5);
      expect(el.clientTop).toBe(0);
      expect(await screenY(el, 500)).toBeCloseTo(500 * zoom, 5); // the overflow checks see it where it is drawn
    }
  });

  it('tooltips never take a click or a tap, and that rule comes after (and outranks) the one giving pop-ups clicks back', () => {
    const tip = CSS.indexOf("body > [data-portal-node='true'] .fui-Tooltip__content");
    expect(tip).toBeGreaterThan(CSS.indexOf("body > [data-portal-node='true'] > * { pointer-events: auto; }"));
    expect(CSS.slice(tip)).toMatch(/^[^{]*\.fui-Tooltip__content[^{]*\{ pointer-events: none; \}/);
  });
});
