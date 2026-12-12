import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Text size zooms the whole page (Shell.tsx useWinChrome sets the zoom and --cw-scale), and Chromium grows a length in
// vw/vh with that zoom: a 96vw x 92vh box is 115% x 110% of the window at 120%. The Mark up editor's Save button sat
// off-screen that way. So every vw/vh
// length in the app undoes the zoom, as calc(92vw / var(--cw-scale, 1)) (or autoScale() on the sign-in pages, which set
// the zoom themselves). Real Chromium checks of the Mark up editors: e2e/fit/markup-fit.spec.ts.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNIT = /(?<![\w])\d*\.?\d+[dsl]?v(?:w|h|min|max)\b/;
/** A length that undoes the zoom: "<n>vw / var(--cw-scale…" or "<n>vw / ${autoScale()}" (the sign-in pages). */
const UNDONE = /\d*\.?\d+[dsl]?v(?:w|h|min|max)\s*\/\s*(?:var\(--cw-scale|\$\{autoScale\(\)\})/g;
/** Lines that may keep a bare unit, with why. */
const ALLOWED: Array<{ file: string; has: string; why: string }> = [
  { file: 'win/win.css', has: 'env(titlebar-area-x', why: "the installed app's title-bar padding, worked out against the window controls' own env() sizes" },
  { file: 'theme/theme.css', has: '.modal {', why: '1.x base style; win.css caps body.win .modal by the zoomed height' },
  { file: 'shell/MobileShell.tsx', has: "height: '100dvh'", why: 'the phone layout sets no page zoom' },
];

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(tsx?|css)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}
/** The code without its comments (a comment may say "92vh"), line numbers kept. */
function code(text: string): string[] {
  return text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).split('\n').map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1'));
}

describe('lengths in vw/vh under the text-size zoom', () => {
  it('every one undoes the page zoom, so a box never grows past the window', () => {
    const bad: string[] = [];
    for (const f of files(SRC)) {
      const rel = path.relative(SRC, f).split(path.sep).join('/');
      code(fs.readFileSync(f, 'utf8')).forEach((line, i) => {
        if (!UNIT.test(line.replace(UNDONE, ''))) return;
        if (ALLOWED.some((a) => a.file === rel && line.includes(a.has))) return;
        bad.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
    // Inside BoardEditor's board-unzoom (zoom 1/z) there is no page zoom left to undo: a length there needs its own entry above.
    expect(bad, 'use calc(<n>vw / var(--cw-scale, 1)) (and dvh for heights)').toEqual([]);
  });
  it('the allowed lines are still there (an entry for code that went is taken out)', () => {
    for (const a of ALLOWED) expect(fs.readFileSync(path.join(SRC, a.file), 'utf8').includes(a.has), `${a.file}: ${a.why}`).toBe(true);
  });
});
