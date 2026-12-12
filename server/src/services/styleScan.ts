import fs from 'node:fs';
import path from 'node:path';
import { gitStr } from './gitops.js';
import { readRegularFile } from './boardWatcher.js';
import { COLOR_KEYS, DEFAULT_GUIDE, RADIUS_KEYS, SIZE_KEYS, cleanFont, normHex, validateGuide, type Palette, type StyleGuide } from '../lib/styleGuide.js';

/**
 * Style guide: Scan suggests a starting guide from what a project's styles already use; Check lists
 * the places that use colours, fonts, sizes, spacing or corners that aren't in the guide.
 */

const UI_EXT = /\.(css|scss|less|html?|php|tsx|jsx|vue|svelte)$/i;
const SKIP_DIR = /(^|\/)(node_modules|vendor|dist|build|\.git|\.codeworks|\.claude|coverage|test-results|playwright-report|\.next|\.nuxt|\.svelte-kit|\.cache|\.venv|__pycache__)(\/|$)/;
const MAX_FILES = 3000;
/** Folder entries the walk (no git) looks at before it gives up. */
const MAX_WALK = 200_000;
const MAX_BYTES = 512 * 1024;
/** All files together: Scan and Check stop reading past this (and Check says its list is cut short). */
const MAX_TOTAL = 64 * 1024 * 1024;

/**
 * The project's UI source files: git's list when it is a repository (ignored files skipped), else a bounded walk.
 * The walk never follows links; git lists a linked file as a link, and reading skips anything that isn't a plain file.
 */
export async function uiFiles(dir: string, ext: RegExp = UI_EXT): Promise<string[]> {
  let rel: string[] = [];
  try { rel = (await gitStr(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(Boolean); }
  catch { /* not a repository (or git refused it): walk instead */ }
  const keep = (f: string) => ext.test(f) && !SKIP_DIR.test(f) && !/\.min\.|\.bundle\.|-bundle\./.test(f);
  if (!rel.length) {
    // Only UI files count towards the cap (folders full of images must not use it up); every entry counts towards the walk's own bound.
    let seen = 0;
    const walk = (d: string, depth: number) => {
      if (depth > 8 || rel.length >= MAX_FILES || seen > MAX_WALK) return;
      let ents: fs.Dirent[];
      try { ents = fs.readdirSync(path.join(dir, d), { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (rel.length >= MAX_FILES || ++seen > MAX_WALK) return;
        const p = d ? `${d}/${e.name}` : e.name;
        if (e.isDirectory() && !SKIP_DIR.test(p)) walk(p, depth + 1);
        else if (e.isFile() && keep(p)) rel.push(p);
      }
    };
    walk('', 0);
  }
  return rel.filter(keep).slice(0, MAX_FILES);
}

/** Each readable UI file's lines (plain files up to 512 KB, never through a link), pausing now and then so the server keeps answering. */
export async function eachFile(dir: string, files: string[], fn: (rel: string, lines: string[]) => void): Promise<{ read: number; capped: boolean }> {
  let read = 0, total = 0, capped = false;
  for (const [i, f] of files.entries()) {
    if (i % 100 === 99) await new Promise((r) => setImmediate(r));
    const buf = readRegularFile(path.join(dir, f), MAX_BYTES);
    if (!buf) continue;
    if ((total += buf.length) > MAX_TOTAL) { capped = true; break; }
    read++;
    fn(f, buf.toString('utf8').split(/\r?\n/));
  }
  return { read, capped };
}

/* ---------------- colour maths (opaque #rrggbb only) ---------------- */

export function rgb(hex: string): [number, number, number] { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
const toHex = (r: number, g: number, b: number) => '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
function hsl(hex: string): { h: number; s: number; l: number } {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  return { h: (h + 360) % 360, s, l };
}
export const distance = (a: string, b: string) => { const [x, y] = [rgb(a), rgb(b)]; return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
const mix = (a: string, b: string, t: number) => { const [x, y] = [rgb(a), rgb(b)]; return toHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t); };

/**
 * Colours written in a line: #rgb, #rgba, #rrggbb, #rrggbbaa, rgb()/rgba() with commas or spaces, numbers or
 * percentages (alpha ignored). Not: hex inside a longer word (#add-button, page#abc, &#123), an id selector
 * (#fab {, #fab .icon {, #feed > li, #add, #bad {), an in-page link (href="#add"), an SVG reference (url(#fade)),
 * a selector given to a DOM query (querySelector('#bad')) or a number in text (Order #1234, // fixes #123).
 * Looks at most LOOK characters either side of a match, so a very long line can't make it slow.
 */
const LOOK = 256;
/** Words that come before a colour in a CSS value (units and border/shadow keywords), so "1px #000" stays a colour. */
const CSS_WORD = /^(?:px|em|rem|vh|vw|vmin|vmax|ch|ex|pt|pc|cm|mm|in|deg|turn|solid|dashed|dotted|double|groove|ridge|inset|outset|none|hidden|to|at|and)$/i;
export function colorsIn(line: string): Array<{ raw: string; hex: string }> {
  const out: Array<{ raw: string; hex: string }> = [];
  for (const m of line.matchAll(/#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![\w-])/gi)) {
    const i = m.index ?? 0;
    if (i > 0 && /[\w&/]/.test(line[i - 1])) continue;
    const before = line.slice(Math.max(0, i - LOOK), i), after = line.slice(i + m[0].length, i + m[0].length + LOOK);
    if (/\b(?:href|to|src|action)\s*=\s*["'{]?$/i.test(before)) continue; // a link to #add, not a colour
    if (/url\(\s*["']?$/i.test(before) || /(?:querySelector(?:All)?|closest|matches|\$)\(\s*["'`]$/.test(before)) continue;
    if (/^(\s*\{|[.:[])/.test(after)) continue;
    // Not after a "prop:" or "attr=" in this part of the line: a selector (more selector and then "{" follows) or a number in text.
    const seg = before.slice(Math.max(before.lastIndexOf(';'), before.lastIndexOf('{'), before.lastIndexOf('}'), before.lastIndexOf('>')) + 1);
    // Inside "fn(" (a mixin or function call) it is an argument, never a selector. A digits-only "#1234" after a word is
    // an issue or order number ("Order #1234", "fixes #123"), unless that word is a CSS unit or keyword ("1px #000").
    const inCall = (seg.match(/\(/g)?.length ?? 0) > (seg.match(/\)/g)?.length ?? 0);
    const word = /(?:^|[\s(,])([a-z]{2,})\s+$/i.exec(seg)?.[1];
    const textNumber = /^#\d+$/.test(m[0]) && !!word && !CSS_WORD.test(word);
    if (!/[:=]/.test(seg) && ((!inCall && /^\s*(?:[>+~]|[,.#\w[*][^;{}]*\{)/.test(after)) || textNumber)) continue;
    const d = m[0].slice(1);
    const h = normHex('#' + (d.length === 8 ? d.slice(0, 6) : d.length === 4 ? d.slice(0, 3) : d));
    if (h) out.push({ raw: m[0], hex: h });
  }
  for (const m of line.matchAll(/\brgba?\(([^()]*)\)/gi)) {
    const parts = m[1].trim().split(/\s*[,/]\s*|\s+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) continue;
    const ch = parts.slice(0, 3).map((p) => { const n = /^(\d+(?:\.\d+)?|\.\d+)(%?)$/.exec(p); return n ? (n[2] ? (+n[1] * 255) / 100 : +n[1]) : null; });
    if (ch.every((v) => v !== null)) out.push({ raw: m[0], hex: toHex(ch[0]!, ch[1]!, ch[2]!) });
  }
  return out;
}

const px = (v: string): number | null => { const m = /^(-?\d*\.?\d+)(px|rem|em)$/.exec(v.trim()); return m ? Math.round(+m[1] * (m[2] === 'px' ? 1 : 16) * 10) / 10 : null; };
const firstFamily = (stack: string) => stack.split(',')[0].trim().replace(/^["']|["']$/g, '');
const GENERIC = /^(inherit|initial|unset|revert|sans-serif|serif|monospace|system-ui|ui-sans-serif|ui-serif|ui-monospace|ui-rounded|cursive|fantasy|emoji|math|-apple-system|BlinkMacSystemFont)$/i;
/** A font-family value: quoted or plain names separated by commas (stops at var(), a template tag or a closing quote). */
const FAMILY = String.raw`(?:"[\w .-]*"|'[\w .-]*'|[\w-]+(?: +[\w-]+)*)`;
const STACK = String.raw`${FAMILY}(?:\s*,\s*${FAMILY})*`;
const FONT_RE = new RegExp(String.raw`font-family\s*:\s*(${STACK})(?![\w(-])`, 'i');
/** A JS style object's fontFamily: 'Comic Sans MS' / "'Inter', serif" (a quoted string holding a stack; a variable is not a font). */
const FONT_JS_RE = /fontFamily\s*:\s*(["'`])(.*?)\1/;
const STACK_RE = new RegExp(String.raw`^\s*${STACK}\s*$`);
const fontStack = (line: string): string | null => {
  const m = FONT_RE.exec(line);
  if (m) return m[1].trim();
  const j = FONT_JS_RE.exec(line);
  return j && STACK_RE.test(j[2]) ? j[2].trim() : null;
};
/* CSS (font-size: 13px) and JS style objects (fontSize: '13px'); a unitless JS number (fontSize: 13) is not read. */
const SIZE_RE = /font-?size\s*:\s*["'`]?([\d.]+(?:px|rem|em))/gi;
const RADIUS_RE = /border-?radius\s*:\s*["'`]?([\d.]+(?:px|rem|em))/gi;
/** padding / padding-left / paddingLeft / scrollMarginTop / row-gap / rowGap ...; the value stops at a quote or a comma (JS objects). */
const SPACE_RE = /(?:[Pp]adding|[Mm]argin|[Gg]ap)(?:-[\w-]+|[A-Z]\w*)?\s*:\s*["'`]?([^;}"'`,\n]+)/g;
const spaceTokens = (v: string) => v.split(/\s+/).map((t) => t.replace(/!important$/i, '')).filter(Boolean);

/* ---------------- scan ---------------- */

export interface ScanResult { suggestion: StyleGuide; files: number; colors: number; notes: string[] }

export async function scanProject(dir: string): Promise<ScanResult> {
  const files = await uiFiles(dir);
  const role = { bg: new Map<string, number>(), text: new Map<string, number>(), border: new Map<string, number>(), any: new Map<string, number>() };
  const fonts = new Map<string, number>(), sizes = new Map<number, number>(), radii = new Map<number, number>(), spaces = new Map<number, number>();
  const bump = <K,>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);
  const { read } = await eachFile(dir, files, (_f, lines) => {
    for (const line of lines) {
      if (line.length > 2000) continue; // a minified line (as Check)
      // The role comes from the declaration a colour is in (a one-line rule can hold several).
      for (const decl of line.split(/[;{}]/)) {
        const cs = colorsIn(decl);
        if (!cs.length) continue;
        const r = /background/i.test(decl) ? role.bg : /border|outline/i.test(decl) ? role.border : /(^|[\s"'])color\s*:/i.test(decl) ? role.text : null;
        for (const c of cs) { bump(role.any, c.hex); if (r) bump(r, c.hex); }
      }
      const ff = fontStack(line);
      if (ff && cleanFont(ff) && !GENERIC.test(firstFamily(ff))) bump(fonts, cleanFont(ff)!);
      for (const m of line.matchAll(SIZE_RE)) { const v = px(m[1]); if (v && v >= 8 && v <= 96) bump(sizes, v); }
      for (const m of line.matchAll(RADIUS_RE)) { const v = px(m[1]); if (v !== null && v <= 999) bump(radii, v); }
      for (const m of line.matchAll(SPACE_RE)) for (const tok of spaceTokens(m[1])) { const v = px(tok); if (v && v > 0 && v <= 128) bump(spaces, v); }
    }
  });
  const top = <K,>(m: Map<K, number>, ok: (k: K) => boolean = () => true) => [...m.entries()].filter(([k]) => ok(k)).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const g = structuredClone(DEFAULT_GUIDE);
  const L = (h: string) => luminance(h), S = (h: string) => hsl(h).s, H = (h: string) => hsl(h).h;
  const light: Palette = { ...g.colors.light };
  light.bg = top(role.bg, (h) => L(h) > 0.85)[0] ?? light.bg;
  light.surface = top(role.bg, (h) => L(h) > 0.75 && h !== light.bg)[0] ?? (light.bg === DEFAULT_GUIDE.colors.light.bg ? light.surface : mix(light.bg, '#64748b', 0.05));
  light.text = top(role.text, (h) => L(h) < 0.2)[0] ?? top(role.any, (h) => L(h) < 0.1)[0] ?? light.text;
  light.muted = top(role.text, (h) => L(h) >= 0.08 && L(h) < 0.45 && S(h) < 0.3 && h !== light.text)[0] ?? light.muted;
  light.border = top(role.border, (h) => L(h) > 0.45 && S(h) < 0.35)[0] ?? light.border;
  const sat = (lo: number, hi: number) => (h: string) => S(h) > 0.35 && L(h) > 0.03 && L(h) < 0.6 && (lo < hi ? H(h) >= lo && H(h) < hi : H(h) >= lo || H(h) < hi);
  light.danger = top(role.any, sat(340, 15))[0] ?? light.danger;
  light.warning = top(role.any, sat(25, 60))[0] ?? light.warning;
  light.success = top(role.any, sat(80, 170))[0] ?? light.success;
  light.primary = top(role.any, (h) => sat(170, 330)(h))[0] ?? light.primary;
  light.info = top(role.any, (h) => sat(180, 220)(h) && h !== light.primary)[0] ?? light.info;
  light.primaryText = contrast('#ffffff', light.primary) >= contrast('#0f172a', light.primary) ? '#ffffff' : '#0f172a';
  g.colors.light = light;
  // Dark: the default dark palette with this project's accent colours lifted so they read on a dark background.
  const dark = { ...g.colors.dark };
  for (const k of ['primary', 'success', 'warning', 'danger', 'info'] as const) if (light[k] !== DEFAULT_GUIDE.colors.light[k]) dark[k] = mix(light[k], '#ffffff', 0.35);
  dark.primaryText = contrast('#ffffff', dark.primary) >= contrast('#0f172a', dark.primary) ? '#ffffff' : '#0f172a';
  g.colors.dark = dark;
  const fontList = top(fonts);
  const mono = fontList.find((f) => /mono|consolas|courier|menlo/i.test(f));
  const body = fontList.find((f) => f !== mono);
  if (body) { g.fonts.body = body; g.fonts.heading = body; }
  if (mono) g.fonts.mono = mono;
  const sz = top(sizes);
  const base = sz.find((v) => v >= 13 && v <= 18);
  if (base) {
    const smaller = sz.filter((v) => v < base).slice(0, 2).sort((a, b) => a - b);
    const bigger = sz.filter((v) => v > base).slice(0, 3).sort((a, b) => a - b);
    const s = [smaller[0] ?? base - 4, smaller[1] ?? smaller[0] ?? base - 2, base, bigger[0] ?? base + 2, bigger[1] ?? Math.round(base * 1.5), bigger[2] ?? base * 2];
    if (s[0] >= s[1]) s[0] = s[1] - 2;
    for (let i = 3; i < s.length; i++) if (s[i] <= s[i - 1]) s[i] = s[i - 1] + (i === 3 ? 2 : 4); // smallest to largest, as validateGuide wants
    SIZE_KEYS.forEach((k, i) => { g.sizes[k] = s[i]; });
  }
  const rad = top(radii, (v) => v > 0 && v < 100).slice(0, 3).sort((a, b) => a - b);
  if (rad.length) { const md = rad[1] ?? rad[0] * 2; g.radius = { sm: rad[0], md, lg: rad[2] ?? md * 1.5, pill: 999 }; } // lg never below md
  const sp = top(spaces).slice(0, 8).sort((a, b) => a - b);
  if (sp.length >= 3) g.spacing = sp;
  for (const k of SIZE_KEYS) g.sizes[k] = Math.max(8, Math.min(96, g.sizes[k]));
  for (const k of RADIUS_KEYS) g.radius[k] = Math.round(g.radius[k] * 10) / 10;
  const notes: string[] = [];
  if (['js', 'ts', 'cjs', 'mjs'].some((x) => fs.existsSync(path.join(dir, `tailwind.config.${x}`)))) notes.push('This project uses Tailwind: colours written as classes (bg-blue-500) are not seen by Scan or Check.');
  if (!read) notes.push('No style files found, so this is the default guide.');
  // Every value above is bounded, but the suggestion goes straight into the editor and Save: never hand back one Save refuses.
  const ok = validateGuide(g);
  if ('error' in ok) notes.push(`Scan could not make a usable guide (${ok.error}), so this is the default guide.`);
  return { suggestion: 'guide' in ok ? ok.guide : structuredClone(DEFAULT_GUIDE), files: read, colors: role.any.size, notes };
}

/* ---------------- check ---------------- */

export interface Finding { file: string; line: number; kind: 'color' | 'font' | 'size' | 'radius' | 'spacing'; value: string; suggest?: string; text: string }

/** Places in the project's UI files that use values the guide doesn't have. Lines with "style-guide-ignore" are skipped. */
export async function checkProject(dir: string, g: StyleGuide, max = 500): Promise<{ findings: Finding[]; files: number; counts: Record<string, number>; truncated: boolean }> {
  const palette = [...new Set(COLOR_KEYS.flatMap((k) => [g.colors.light[k], g.colors.dark[k]]))];
  const families = new Set([g.fonts.body, g.fonts.heading, g.fonts.mono].flatMap((s) => s.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '').toLowerCase())));
  const sizes = SIZE_KEYS.map((k) => g.sizes[k]);
  const radii = RADIUS_KEYS.map((k) => g.radius[k]);
  const near = (v: number, list: number[]) => list.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
  const findings: Finding[] = [];
  const counts: Record<string, number> = { color: 0, font: 0, size: 0, radius: 0, spacing: 0 };
  const files = await uiFiles(dir);
  let truncated = false;
  const add = (f: Finding) => { counts[f.kind]++; if (findings.length < max) findings.push(f); else truncated = true; };
  const { read, capped } = await eachFile(dir, files, (f, lines) => {
    lines.forEach((line, i) => {
      if (line.includes('style-guide-ignore') || line.length > 2000) return; // marked, or a minified line
      const at = { file: f, line: i + 1, text: line.trim().slice(0, 200) };
      for (const c of colorsIn(line)) {
        const best = palette.reduce((a, b) => (distance(b, c.hex) < distance(a, c.hex) ? b : a));
        if (distance(best, c.hex) > 10) add({ ...at, kind: 'color', value: c.raw, suggest: best });
      }
      const ff = fontStack(line);
      if (ff) { const fam = firstFamily(ff); if (!GENERIC.test(fam) && !families.has(fam.toLowerCase())) add({ ...at, kind: 'font', value: fam, suggest: firstFamily(g.fonts.body) }); }
      for (const m of line.matchAll(SIZE_RE)) { const v = px(m[1]); if (v && !sizes.some((s) => Math.abs(s - v) <= 0.5)) add({ ...at, kind: 'size', value: m[1], suggest: `${near(v, sizes)}px` }); }
      for (const m of line.matchAll(RADIUS_RE)) { const v = px(m[1]); if (v && !radii.some((r) => Math.abs(r - v) <= 0.5)) add({ ...at, kind: 'radius', value: m[1], suggest: `${near(v, radii)}px` }); }
      for (const m of line.matchAll(SPACE_RE)) {
        // A negative margin is checked by its size (-13px: not a step; -12px: fine); 1-2px hairlines pass.
        for (const tok of spaceTokens(m[1])) {
          const v = px(tok);
          if (v === null) continue;
          const a = Math.abs(v);
          if (a > 2 && !g.spacing.some((s) => Math.abs(s - a) <= 0.5)) add({ ...at, kind: 'spacing', value: tok, suggest: `${v < 0 ? '-' : ''}${near(a, g.spacing)}px` });
        }
      }
    });
  });
  return { findings, files: read, counts, truncated: truncated || capped };
}
