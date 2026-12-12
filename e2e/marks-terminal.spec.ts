import { test, expect, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { RUN, ghost, ghostOver, newPage, startSession, endSession, openWorksheet, win, head, marked, type TestSession } from './marks-kit';
import { TMUX_SOCKET } from './helpers';

// Marked-up pictures of the Terminal window for its Help walkthrough (web/src/help/topics/terminal.md), the owner
// Against the live service, in a
// haiku session of its own in the test project. The picture of the typing, copy, menu, search, header and link steps are
// taken at 2300 x 1300, where the page zoom is 1.0 (it is 1.0 below 2400 px) and the mouse lands on the terminal's cells where they are drawn (at
// 5120 px the shell zooms the page to 1.2: see v2-terminal-features.spec.ts). The "Sized for another screen" picture uses
// two browser windows, as v2-terminal-two-viewers.spec.ts does. Shell output comes from Claude Code's "!" mode (one short
// haiku turn). Every picture is a crop of one Terminal window of the test project; each badge is the number of the
// walkthrough step it shows.
const SMALL = { width: 2300, height: 1300 };
const PC = { width: 5120, height: 1440 };
const TABLET = { width: 1480, height: 900 };
const NAME = `marks terminal ${RUN}`;
const ECHO = `printf 'Dev server: http://localhost:5173/\\nedited web/src/App.tsx:42\\n'`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;
const tmuxOut = (...a: string[]) => execFileSync('tmux', ['-L', TMUX_SOCKET, ...a], { encoding: 'utf8' });
const screen = () => tmuxOut('capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`);

test.afterAll(async ({ browser }) => { await endSession(browser, s); });

type Term = { cols: number; rows: number; buffer: { active: { viewportY: number; getLine(i: number): { translateToString(trim?: boolean): string } | undefined } } };
/** The screen box of the newest on-screen line holding `needle` (its cells, where they are drawn), or of just the needle's text. */
async function lineBox(page: Page, term: Locator, needle: string, only = false, lineHas = '') {
  const box = (await term.locator('.xterm-screen').boundingBox())!;
  const hit = await page.evaluate(({ needle, lineHas }) => {
    const t = (window as unknown as { __cwTerm: Term }).__cwTerm;
    const b = t.buffer.active;
    for (let y = t.rows - 1; y >= 0; y--) {
      const line = b.getLine(b.viewportY + y)?.translateToString(true) ?? '';
      const x = line.indexOf(needle);
      if (x >= 0 && new RegExp(lineHas).test(line)) return { x, y, cols: t.cols, rows: t.rows, len: line.length };
    }
    return null;
  }, { needle, lineHas });
  if (!hit) throw new Error(`"${needle}" is not on the terminal's screen`);
  const w = box.width / hit.cols, h = box.height / hit.rows;
  return only
    ? { x: box.x + hit.x * w, y: box.y + hit.y * h, width: needle.length * w, height: h, mid: { x: box.x + (hit.x + Math.min(3, needle.length / 2) + 0.5) * w, y: box.y + (hit.y + 0.5) * h } }
    : { x: box.x, y: box.y + hit.y * h, width: box.width, height: h, mid: { x: box.x + (hit.x + 3.5) * w, y: box.y + (hit.y + 0.5) * h } };
}

test('setup: a haiku session in the test project', async ({ browser }) => {
  s = await startSession(browser, NAME);
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
});

test('the window: typing, copying, the right-click menu, search, the text size, a link', async ({ browser }) => {
  const page = await newPage(browser, SMALL);
  await openWorksheet(page, NAME);
  const term = win(page, 'terminal');
  await term.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1000);
  // Some output to work with: a shell line through Claude Code's "!" mode (Claude answers each with a short turn).
  await term.locator('.xterm').click();
  await page.keyboard.type('!');
  await page.waitForTimeout(300);
  await page.keyboard.type(` ${ECHO}`);
  await page.keyboard.press('Enter');
  await expect.poll(screen, { timeout: 30_000 }).toContain('localhost:5173');
  await expect.poll(() => /esc to interrupt|Crunching|thinking/.test(screen()), { timeout: 90_000, intervals: [1000] }).toBe(false);
  // Claude's short answer to the "!" line comes next: wait until the screen has stopped changing.
  await expect.poll(async () => { const a = screen(); await page.waitForTimeout(3500); return a === screen() && !/esc to interrupt|thinking/.test(a); }, { timeout: 90_000, intervals: [500] }).toBe(true);

  // Walkthrough 1: type to Claude: the words in Claude Code's input line (the one starting with ❯), the blue frame of the window typed in.
  await term.locator('.xterm').click();
  await page.keyboard.type('Add a login page');
  await expect.poll(screen).toContain('Add a login page');
  await expect.poll(() => lineBox(page, term, 'Add a login page').then(() => true, () => false), { timeout: 15_000 }).toBe(true);
  const input = await ghost(page, await lineBox(page, term, 'Add a login page'), 'g-input');
  await marked(page, term, 'v2-terminal-step-type.png', [
    { target: input, n: 1, label: 'Claude Code\'s input line: type here, Enter sends', shape: 'box', at: 'bottom-right' },
  ], [head(term)], 20, 3);
  tmuxOut('send-keys', '-t', `=${s!.tmux}:`, 'C-u', 'BSpace', 'C-u');

  // Walkthrough 4 and the menu: a line selected by dragging, then the right-click menu over it.
  // (Claude Code switches mouse reporting on, so a plain drag is not a selection here: the text is selected the way a
  // finished drag would leave it, through xterm.)
  const echoed = await lineBox(page, term, 'Dev server: http://localhost:5173/', true);
  // The window in use has the focus (xterm paints a selection in its own colour only then); preventScroll keeps the line where it is.
  await term.locator('.xterm textarea').evaluate((el) => (el as HTMLTextAreaElement).focus({ preventScroll: true }));
  await page.evaluate(() => {
    const t = (window as unknown as { __cwTerm: Term & { select(c: number, r: number, n: number): void } }).__cwTerm;
    const b = t.buffer.active;
    for (let y = t.rows - 1; y >= 0; y--) {
      const line = b.getLine(b.viewportY + y)?.translateToString(true) ?? '';
      const x = line.indexOf('Dev server: http://localhost:5173/');
      if (x >= 0) { t.select(x, b.viewportY + y, 'Dev server: http://localhost:5173/'.length); return; }
    }
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __cwTerm: { getSelection(): string } }).__cwTerm.getSelection())).toContain('Dev server');
  const sel = await ghost(page, echoed, 'g-sel');
  await marked(page, term, 'v2-terminal-step-copy.png', [
    { target: sel, n: 4, shape: 'box', at: 'bottom-right' },
  ], [head(term), sel], 20, 10); // a wide gap between the box and the line, so the box's glow does not tint the selection's colour
  await page.mouse.click(echoed.x + echoed.width * 0.4, echoed.y + echoed.height / 2, { button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const item = (name: RegExp) => menu.getByRole('menuitem', { name });
  await marked(page, term, 'v2-terminal-step-menu.png', [
    { target: item(/^Copy/), n: 4, shape: 'box', at: 'top-right' },
    { target: item(/^Paste\s*Ctrl/), n: 5, shape: 'box', at: 'top-right' },
    { target: item(/Clipboard history/), n: 5, shape: 'box', at: 'top-right' },
    { target: item(/^Search/), n: 8, shape: 'box', at: 'top-right' },
  ], [head(term), menu], 20, 3);
  await head(term).click({ position: { x: 330, y: 12 } }); // a click outside closes the menu
  await expect(menu).toHaveCount(0);

  // Walkthrough 8: Ctrl+Shift+F, "Find in scrollback", a match selected as you type.
  await term.locator('.xterm textarea').focus();
  await page.keyboard.press('Control+Shift+F');
  const bar = term.locator('.term-search');
  await expect(bar).toBeVisible();
  await bar.getByPlaceholder('Find in scrollback').fill('localhost');
  await page.waitForTimeout(500);
  await marked(page, term, 'v2-terminal-step-search.png', [
    { target: bar.getByPlaceholder('Find in scrollback'), n: 8, shape: 'box', at: 'top-right' },
    { target: bar.getByRole('button', { name: '↑' }), n: 8, shape: 'box', at: 'bottom-left' },
    { target: bar.getByRole('button', { name: '↓' }), n: 8, shape: 'box', at: 'bottom-right' },
    { target: bar.getByRole('button', { name: '✕' }), n: 8, shape: 'box', at: 'top-right' },
  ], [head(term), bar], 20, 3);
  await bar.getByRole('button', { name: '✕' }).click();

  // Walkthrough 9: the text size buttons in the window's header.
  const bigger = head(term).locator('button', { hasText: '+' });
  const smaller = head(term).locator('button', { hasText: '−' });
  await marked(page, term, 'v2-terminal-step-header.png', [
    { target: smaller, n: 9, shape: 'box', at: 'bottom-left' },
    { target: bigger, n: 9, shape: 'box', at: 'bottom-right' },
    { target: head(term).getByRole('button', { name: 'Choose what this window shows' }), label: 'the window\'s menu', shape: 'box', at: 'bottom-left' },
  ], [head(term)], 40, 3);

  // Walkthrough 7: a web address and a file path in the output are links: underlined under the pointer.
  const url = await lineBox(page, term, 'http://localhost:5173/', true, '^\\s*[└⎿]\\s+Dev server:');
  const pathText = await lineBox(page, term, 'web/src/App.tsx:42', true, '^\\s+edited ');
  // The pointer, drawn where the mouse is (the screenshot has no mouse pointer): its tip on the address.
  await page.mouse.move(url.x + url.width - 14, url.mid.y);
  await page.mouse.move(url.x + url.width - 12, url.mid.y);
  await page.waitForTimeout(500);
  const pointer = await ghost(page, { x: url.x + url.width - 12, y: url.mid.y, width: 20, height: 28 }, 'g-pointer');
  await pointer.evaluate((el) => {
    el.innerHTML = '<svg width="20" height="28" viewBox="0 0 20 28" style="display:block"><path d="M1 1 L1 21 L6 16.5 L9.5 25 L13 23.5 L9.5 15.5 L16 15.5 Z" fill="#111" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
  });
  await marked(page, term, 'v2-terminal-step-links.png', [
    { target: await ghost(page, url, 'g-url'), n: 7, shape: 'box', at: 'top-right' },
    { target: await ghost(page, pathText, 'g-path'), n: 7, shape: 'box', at: 'bottom-right' },
  ], [head(term)], 20, 3);
  await page.context().close();
});

test('two screens: Sized for another screen and Fit here', async ({ browser }) => {
  const pc = await newPage(browser, PC);
  await openWorksheet(pc, NAME);
  const pcTerm = win(pc, 'terminal');
  await pcTerm.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  await pc.waitForTimeout(1500);
  const tablet = await newPage(browser, TABLET);
  await openWorksheet(tablet, NAME);
  const tabTerm = win(tablet, 'terminal');
  const fit = tabTerm.getByRole('button', { name: 'Fit here' });
  await expect(fit).toBeVisible({ timeout: 20_000 });
  await tablet.waitForTimeout(1000);
  await marked(tablet, tabTerm, 'v2-terminal-step-fit.png', [
    { target: await ghostOver(tablet, [tabTerm.getByText('Sized for another screen'), fit], 'g-fit'), n: 10, shape: 'box', at: 'bottom-right' },
  ], [head(tabTerm), tabTerm.locator('.xterm-screen')], 20, 3);
  await tablet.context().close();
  await pc.context().close();
});
