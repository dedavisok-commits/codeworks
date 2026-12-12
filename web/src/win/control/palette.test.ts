import { describe, it, expect } from 'vitest';
import type { Theme } from '@fluentui/react-components';
import { lightTheme, darkTheme } from '../theme';
import { SOFT, contrast, hexToRgb, hueKeys, luminance, mixHex, type Hue } from './palette';

const HUES: Hue[] = [
  'blue', 'royalBlue', 'cornflower', 'navy', 'teal', 'lightTeal', 'seafoam', 'green', 'forest',
  'marigold', 'pumpkin', 'darkOrange', 'red', 'cranberry', 'berry', 'magenta', 'grape', 'purple', 'lavender', 'steel',
];
const THEMES: Array<[string, Theme]> = [['light', lightTheme], ['dark', darkTheme]];
const val = (t: Theme, k: string) => (t as unknown as Record<string, string>)[k];
const AA = 4.5;

describe('contrast math', () => {
  it('matches the WCAG reference values', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    expect(contrast('#767676', '#ffffff')).toBeGreaterThan(4.5); // the classic AA grey
    expect(luminance('#fff')).toBeCloseTo(1, 5);
    expect(hexToRgb('#0f6cbd')).toEqual([15, 108, 189]);
    expect(mixHex('#000000', '#ffffff', 50)).toBe('#808080');
    expect(mixHex('#102030', '#ffffff', 100)).toBe('#102030');
  });
});

describe('Control tab colors are readable in both themes (>= 4.5:1)', () => {
  for (const [name, t] of THEMES) {
    it(`${name}: colored headers and tiles (hue text on hue background, strong and softened)`, () => {
      const card = val(t, 'colorNeutralBackground1');
      for (const h of HUES) {
        const k = hueKeys(h);
        const bg = val(t, k.bg), fg = val(t, k.fg);
        expect(bg, `${h} ${k.bg}`).toMatch(/^#/);
        expect(fg, `${h} ${k.fg}`).toMatch(/^#/);
        expect(val(t, k.accent), `${h} ${k.accent}`).toMatch(/^#/);
        // Every mix between the strong band and the card background, including the one the page uses.
        for (const p of [100, 75, SOFT, 25, 0]) {
          const mixed = mixHex(bg, card, p);
          expect(contrast(fg, mixed), `${name} ${h} text on ${p}% ${k.bg}`).toBeGreaterThanOrEqual(AA);
        }
      }
    });

    it(`${name}: syntax, log and diff text on cards and code blocks`, () => {
      const texts = ['colorBrandForeground1', 'colorPaletteGreenForeground1', 'colorPaletteDarkOrangeForeground1', 'colorPaletteBerryForeground1',
        'colorPaletteRedForeground1', 'colorPaletteMarigoldForeground2', 'colorNeutralForeground1', 'colorNeutralForeground2', 'colorNeutralForeground3'];
      for (const bgKey of ['colorNeutralBackground1', 'colorNeutralBackground2', 'colorNeutralBackground3']) {
        for (const fgKey of texts) expect(contrast(val(t, fgKey), val(t, bgKey)), `${name} ${fgKey} on ${bgKey}`).toBeGreaterThanOrEqual(AA);
      }
      // Diff lines: tinted line backgrounds with their own foreground.
      expect(contrast(val(t, 'colorPaletteGreenForeground1'), val(t, 'colorPaletteGreenBackground1'))).toBeGreaterThanOrEqual(AA);
      expect(contrast(val(t, 'colorPaletteRedForeground1'), val(t, 'colorPaletteRedBackground1'))).toBeGreaterThanOrEqual(AA);
      // Search highlight.
      expect(contrast(val(t, 'colorNeutralForeground1'), val(t, 'colorPaletteYellowBackground2'))).toBeGreaterThanOrEqual(AA);
      // Danger button: white on the red background.
      expect(contrast(val(t, 'colorNeutralForegroundOnBrand'), val(t, 'colorPaletteRedBackground3'))).toBeGreaterThanOrEqual(AA);
    });
  }
});
