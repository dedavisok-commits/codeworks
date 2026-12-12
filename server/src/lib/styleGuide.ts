/**
 * Style guide: one project's look, as data. Saved as docs/style-guide.json; docs/STYLE.md and
 * .claude/rules/style-guide.md are generated from it for Claude. Pure; mirrored in web/src/win/parts/styleGuide.ts.
 */

export const COLOR_KEYS = ['bg', 'surface', 'text', 'muted', 'border', 'primary', 'primaryText', 'success', 'warning', 'danger', 'info'] as const;
export type ColorKey = typeof COLOR_KEYS[number];
export type Palette = Record<ColorKey, string>;
export const SIZE_KEYS = ['xs', 'sm', 'base', 'lg', 'xl', 'xxl'] as const;
export type SizeKey = typeof SIZE_KEYS[number];
export const RADIUS_KEYS = ['sm', 'md', 'lg', 'pill'] as const;
export type RadiusKey = typeof RADIUS_KEYS[number];

export interface StyleGuide {
  version: 1;
  colors: { light: Palette; dark: Palette };
  fonts: { body: string; heading: string; mono: string };
  /** Text sizes in px. */
  sizes: Record<SizeKey, number>;
  /** Line height for body text (unitless). */
  lineHeight: number;
  /** The spacing steps in px, smallest first. */
  spacing: number[];
  radius: Record<RadiusKey, number>;
}

export const COLOR_LABELS: Record<ColorKey, string> = {
  bg: 'Page background', surface: 'Cards and panels', text: 'Text', muted: 'Secondary text', border: 'Borders and lines',
  primary: 'Main buttons and links', primaryText: 'Text on main buttons', success: 'Success', warning: 'Warning', danger: 'Danger / errors', info: 'Information',
};
export const SIZE_LABELS: Record<SizeKey, string> = { xs: 'Fine print', sm: 'Small', base: 'Body text', lg: 'Large', xl: 'Heading', xxl: 'Page title' };

export const DEFAULT_GUIDE: StyleGuide = {
  version: 1,
  colors: {
    light: { bg: '#ffffff', surface: '#f8fafc', text: '#0f172a', muted: '#475569', border: '#cbd5e1', primary: '#2563eb', primaryText: '#ffffff', success: '#15803d', warning: '#b45309', danger: '#b91c1c', info: '#0369a1' },
    dark: { bg: '#0f172a', surface: '#1e293b', text: '#f1f5f9', muted: '#94a3b8', border: '#334155', primary: '#60a5fa', primaryText: '#0f172a', success: '#4ade80', warning: '#fbbf24', danger: '#f87171', info: '#38bdf8' },
  },
  fonts: { body: 'system-ui, "Segoe UI", Roboto, sans-serif', heading: 'system-ui, "Segoe UI", Roboto, sans-serif', mono: 'ui-monospace, Consolas, monospace' },
  sizes: { xs: 12, sm: 14, base: 16, lg: 18, xl: 24, xxl: 32 },
  lineHeight: 1.5,
  spacing: [4, 8, 12, 16, 24, 32, 48],
  radius: { sm: 4, md: 8, lg: 12, pill: 999 },
};

const HEX = /^#[0-9a-f]{6}$/;
/** #abc / #AABBCC → #aabbcc, or null. */
export function normHex(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + [...s.slice(1)].map((c) => c + c).join('');
  return HEX.test(s) ? s : null;
}
/**
 * A font stack: names, quotes, commas, spaces, dots, hyphens only (it ends up in Claude's context and in CSS).
 * Runs of whitespace (newlines too) become one space. Read left to right, every quote must be closed by the same
 * kind ("Mom's Font" is fine, "'"' is not) so the CSS can't run on. Each family must look like a font name
 * (up to 5 words, 48 characters), not a sentence.
 */
export function cleanFont(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  if (!s || s.length > 160 || !/^[\w\s"',.-]+$/.test(s)) return null;
  const fams: string[] = [];
  let open = '', cur = '';
  for (const ch of s) {
    if (open) { if (ch === open) open = ''; else cur += ch; }
    else if (ch === '"' || ch === "'") open = ch;
    else if (ch === ',') { fams.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  fams.push(cur.trim());
  if (open) return null;
  return fams.some((f) => !f || f.length > 48 || f.split(' ').length > 5) ? null : s;
}
const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v * 100) / 100 : null);

/** Check a guide sent by the browser; returns the clean guide or the first problem in the owner's words. */
export function validateGuide(g: unknown): { guide: StyleGuide } | { error: string } {
  if (!g || typeof g !== 'object') return { error: 'No style guide' };
  const x = g as Record<string, unknown>;
  const out = structuredClone(DEFAULT_GUIDE);
  const colors = x.colors as Record<string, Record<string, unknown>> | undefined;
  for (const mode of ['light', 'dark'] as const) {
    for (const k of COLOR_KEYS) {
      const c = normHex(colors?.[mode]?.[k]);
      if (!c) return { error: `${COLOR_LABELS[k]} (${mode}) must be a colour like #1a2b3c` };
      out.colors[mode][k] = c;
    }
  }
  const fonts = x.fonts as Record<string, unknown> | undefined;
  for (const k of ['body', 'heading', 'mono'] as const) {
    const f = cleanFont(fonts?.[k]);
    if (!f) return { error: `The ${k} font must be a list of font names (letters, quotes, commas)` };
    out.fonts[k] = f;
  }
  const sizes = x.sizes as Record<string, unknown> | undefined;
  for (const k of SIZE_KEYS) {
    const n = num(sizes?.[k], 8, 96);
    if (n === null) return { error: `${SIZE_LABELS[k]} size must be between 8 and 96 px` };
    out.sizes[k] = n;
  }
  if (SIZE_KEYS.some((k, i) => i > 0 && out.sizes[k] < out.sizes[SIZE_KEYS[i - 1]])) return { error: 'Text sizes must go from fine print (smallest) up to page title (largest)' };
  const lh = num(x.lineHeight, 1, 2.5);
  if (lh === null) return { error: 'Line height must be between 1 and 2.5' };
  out.lineHeight = lh;
  if (!Array.isArray(x.spacing) || x.spacing.length < 2 || x.spacing.length > 12) return { error: 'Spacing needs 2 to 12 steps' };
  const sp = x.spacing.map((v) => num(v, 0, 256));
  if (sp.some((v) => v === null)) return { error: 'Spacing steps must be between 0 and 256 px' };
  out.spacing = [...new Set(sp as number[])].sort((a, b) => a - b);
  if (out.spacing.length < 2) return { error: 'Spacing needs 2 to 12 different steps' };
  const radius = x.radius as Record<string, unknown> | undefined;
  for (const k of RADIUS_KEYS) {
    const n = num(radius?.[k], 0, 999);
    if (n === null) return { error: `Corner radius ${k} must be between 0 and 999 px` };
    out.radius[k] = n;
  }
  return { guide: out };
}

/** docs/STYLE.md: what Claude reads (short: it is added to every CodeWorks session in the project). */
export function renderMarkdown(g: StyleGuide): string {
  const row = (k: ColorKey) => `| ${COLOR_LABELS[k]} | \`--color-${k}\` | ${g.colors.light[k]} | ${g.colors.dark[k]} |`;
  return [
    '# Style guide',
    '',
    'Made in CodeWorks (Style guide window); the values live in docs/style-guide.json and this file is regenerated from it.',
    'When building or changing any screen in this project, use only these colours, fonts, sizes, spacing steps and',
    'corner radii. If something you need is not here, ask instead of inventing a new value. Prefer the CSS variables.',
    '',
    '## Colours',
    '',
    '| Use | CSS variable | Light | Dark |',
    '|---|---|---|---|',
    ...COLOR_KEYS.map(row),
    '',
    '## Type',
    '',
    `- Body font: ${g.fonts.body}`,
    `- Heading font: ${g.fonts.heading}`,
    `- Code font: ${g.fonts.mono}`,
    `- Sizes (px): ${SIZE_KEYS.map((k) => `${SIZE_LABELS[k].toLowerCase()} ${g.sizes[k]} (\`--text-${k}\`)`).join(', ')}`,
    `- Body line height: ${g.lineHeight}`,
    '',
    '## Spacing and corners',
    '',
    `- Spacing steps (px): ${g.spacing.join(', ')} (\`--space-1\` … \`--space-${g.spacing.length}\`); margins, padding and gaps use only these`,
    `- Corner radius (px): ${RADIUS_KEYS.map((k) => `${k} ${g.radius[k]} (\`--radius-${k}\`)`).join(', ')}`,
    '',
    '## CSS variables',
    '',
    '```css',
    renderCss(g),
    '```',
    '',
  ].join('\n');
}

/** The guide as CSS custom properties (light on :root, dark under prefers-color-scheme). */
export function renderCss(g: StyleGuide): string {
  const vars = (p: Palette) => COLOR_KEYS.map((k) => `  --color-${k}: ${p[k]};`).join('\n');
  return [
    ':root {',
    vars(g.colors.light),
    `  --font-body: ${g.fonts.body};`, `  --font-heading: ${g.fonts.heading};`, `  --font-mono: ${g.fonts.mono};`,
    ...SIZE_KEYS.map((k) => `  --text-${k}: ${g.sizes[k]}px;`),
    `  --line-height: ${g.lineHeight};`,
    ...g.spacing.map((v, i) => `  --space-${i + 1}: ${v}px;`),
    ...RADIUS_KEYS.map((k) => `  --radius-${k}: ${g.radius[k]}px;`),
    '}',
    '@media (prefers-color-scheme: dark) {',
    '  :root {',
    vars(g.colors.dark).replace(/^ {2}/gm, '    '),
    '  }',
    '}',
  ].join('\n');
}

/** .claude/rules/style-guide.md: loaded by any Claude Code session (not only CodeWorks') when it works on UI files. */
export function renderRules(): string {
  return [
    '---',
    'paths:',
    ...['**/*.css', '**/*.scss', '**/*.less', '**/*.html', '**/*.php', '**/*.tsx', '**/*.jsx', '**/*.vue', '**/*.svelte'].map((p) => `  - "${p}"`),
    '---',
    '',
    'This project has a style guide: docs/STYLE.md (values in docs/style-guide.json, made in CodeWorks).',
    'Read it before building or changing any screen, and use only its colours, fonts, sizes, spacing and corner radii.',
    'If something you need is not in it, ask instead of inventing a value.',
    '',
  ].join('\n');
}
