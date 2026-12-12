import { tokens } from '@fluentui/react-components';

/**
 * Colors for the Control tab. Everything that touches text or a background is a Fluent theme token, so light and
 * dark both stay readable: a colored header is the palette's Background2 (a tint in light, a shade in dark) with its
 * Foreground2 text, softened toward the card background with color-mix. palette.test.ts checks every pair used here
 * against both CodeWorks themes for a contrast of at least 4.5:1.
 */

export type Hue =
  | 'blue' | 'royalBlue' | 'cornflower' | 'navy' | 'teal' | 'lightTeal' | 'seafoam' | 'green' | 'forest'
  | 'marigold' | 'pumpkin' | 'darkOrange' | 'red' | 'cranberry' | 'berry' | 'magenta' | 'grape' | 'purple' | 'lavender' | 'steel';

/** Share of the hue in a soft (card header / tile) background; the rest is the card background. */
export const SOFT = 45;

/** Theme keys behind a hue (exported for the contrast test). */
export function hueKeys(h: Hue) {
  const n = `colorPalette${h[0].toUpperCase()}${h.slice(1)}`;
  return { bg: `${n}Background2`, fg: `${n}Foreground2`, accent: `${n}BorderActive` };
}

/** CSS values for a hue: `bg`/`fg` for strong bands, `soft` + `fg` for headers and tiles, `accent` for stripes and dots. */
export function hue(h: Hue): { bg: string; fg: string; accent: string; soft: string } {
  const k = hueKeys(h);
  const t = tokens as unknown as Record<string, string>;
  return { bg: t[k.bg], fg: t[k.fg], accent: t[k.accent], soft: `color-mix(in srgb, ${t[k.bg]} ${SOFT}%, ${tokens.colorNeutralBackground1})` };
}

/** Text colors used on plain card / code backgrounds (syntax, log levels, diff lines). */
export const TEXT = {
  key: tokens.colorBrandForeground1,
  string: tokens.colorPaletteGreenForeground1,
  number: tokens.colorPaletteDarkOrangeForeground1,
  bool: tokens.colorPaletteBerryForeground1,
  muted: tokens.colorNeutralForeground3,
  error: tokens.colorPaletteRedForeground1,
  warn: tokens.colorPaletteMarigoldForeground2,
  ok: tokens.colorPaletteGreenForeground1,
};

/** Status dots (never the only cue: a word always sits next to them). */
export const DOT = {
  ok: tokens.colorPaletteGreenBorderActive,
  bad: tokens.colorPaletteRedBorderActive,
  busy: tokens.colorPaletteDarkOrangeBorderActive,
  off: tokens.colorNeutralForeground3,
};

/* ---------- contrast math (used by the test; small enough to keep beside the palette) ---------- */

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Not a hex color: ${hex}`);
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** CSS color-mix(in srgb, a pct%, b). */
export function mixHex(a: string, b: string, pct: number): string {
  const p = pct / 100;
  const A = hexToRgb(a), B = hexToRgb(b);
  return toHex(A.map((v, i) => v * p + B[i] * (1 - p)));
}
