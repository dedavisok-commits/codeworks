import { test, expect, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { newPage, resetLayout, startSession, endSession, openWorksheet, addWindow, sizeFloat, region, clearRegions, marked, TEST_PROJECT, RUN } from './marks-kit-b';

// Marked-up pictures of the Style guide window for its Help walkthrough (web/src/help/topics/style.md). Against the live service, in a haiku session
// of its own in the test project, on the test project's own guide: the three files Save writes and the one CSS file the
// Scan and Check read are put back as they were afterwards. Nothing here needs Claude. Every picture is a crop of the
// Style guide window or of the Conversation window's message box; each badge is the number of the walkthrough step it shows.
const NAME = `style marks ${RUN}`;
const FILES = ['docs/style-guide.json', 'docs/STYLE.md', '.claude/rules/style-guide.md'];
const CSS = 'aa-style-marks.css'; // sorts before the project's other files, so its findings come first in Check results
const DIRS = ['docs', '.claude', '.claude/rules'];
const abs = (rel: string) => path.join(TEST_PROJECT, rel);
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';
const before = { files: new Map<string, Buffer | null>(), dirs: new Map<string, boolean>() };

test.beforeAll(() => {
  for (const rel of [...FILES, CSS]) {
    let buf: Buffer | null = null;
    try { if (fs.lstatSync(abs(rel)).isFile()) buf = fs.readFileSync(abs(rel)); } catch { /* not there */ }
    before.files.set(rel, buf);
  }
  for (const d of DIRS) before.dirs.set(d, fs.existsSync(abs(d)));
});

test.afterAll(async ({ browser }) => {
  for (const [rel, buf] of before.files) { if (buf) fs.writeFileSync(abs(rel), buf); else fs.rmSync(abs(rel), { force: true }); }
  for (const d of [...DIRS].reverse()) {
    if (before.dirs.get(d)) continue;
    try { if (fs.readdirSync(abs(d)).length === 0) fs.rmdirSync(abs(d)); } catch { /* gone or not empty */ }
  }
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  tmux = (await startSession(page, NAME)).tmux;
  await page.context().close();
});

test('the Style guide pictures', async ({ browser }) => {
  // A project without a saved guide: the test project's own files are put back after the run (afterAll).
  for (const rel of FILES) fs.rmSync(abs(rel), { force: true });
  const page: Page = await newPage(browser);
  const conv = await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Style guide', 'style');
  await sizeFloat(page, frame, 1300, 1000, { left: 1300, top: 60 });
  const win = page.getByTestId('style-guide');
  await expect(win).toBeVisible();
  const status = win.getByTestId('style-status');
  await expect(status).not.toHaveText('Loading…', { timeout: 15_000 });
  const section = (name: string): Locator => win.locator(`section[aria-label="${name}"]`);
  const hex = (mode: 'light' | 'dark', key: string) => win.getByTestId(`style-hex-${mode}-${key}`);
  const sample = win.getByTestId('style-sample');
  const toolbar = win.getByTestId('style-scan').locator('xpath=..');
  /** A picture of one part of the window: the marks, and a margin of the window around `base`. */
  const part = async (name: string, base: Locator, marks: Parameters<typeof marked>[3], grow = 14, also: Locator[] = []) => {
    await base.scrollIntoViewIfNeeded();
    // The base grown by `grow`, but never past the window's own edges (no page behind it in the picture).
    const f = (await frame.boundingBox())!; const b = (await base.boundingBox())!;
    const x0 = Math.max(f.x + 2, b.x - grow), y0 = Math.max(f.y + 2, b.y - grow);
    const x1 = Math.min(f.x + f.width - 2, b.x + b.width + grow), y1 = Math.min(f.y + f.height - 2, b.y + b.height + grow);
    const r = await region(page, frame, 0, { x: x0 - f.x, y: y0 - f.y, w: x1 - x0, h: y1 - y0 });
    try { await marked(page, r, name, marks, [base, ...also], 4, 0); } finally { await clearRegions(page); }
  };

  // Walkthrough 1: no saved guide, the default values; Scan; the status.
  await expect(status).toHaveText('Not saved yet'); // no guide saved: the default values, before anything is pressed
  await page.mouse.move(2400, 1300);
  await page.waitForTimeout(500);
  await part('v2-style-step-start.png', toolbar, [
    { target: win.getByTestId('style-scan'), n: 1, shape: 'box', at: 'bottom-left' },
    { target: status, n: 1, shape: 'box', at: 'bottom-right' },
  ], 40);

  // Walkthrough 2: the colours, Light and Dark, a swatch and its hex code.
  const colours = section('Colours');
  await part('v2-style-step-colours.png', colours, [
    { target: win.getByTestId('style-mode-light'), n: 2, label: 'Light / Dark', shape: 'box', at: 'top-left' },
    { target: hex('light', 'primary'), n: 2, shape: 'box', at: 'top-right' },
    { target: hex('light', 'primary').locator('xpath=preceding::input[@type="color"][1]'), n: 2, shape: 'box', at: 'top-left' },
  ], 30);
  // A pale yellow behind white button text: the sample shows it and a badge fails AA.
  await hex('light', 'primary').fill('#fde047');
  const badge = win.getByTestId('style-contrast-primaryText-primary');
  await expect(badge).toHaveText(/:1 fail$/);
  const fails = win.locator('[data-testid^="style-contrast-"]').filter({ hasText: /fail$/ });
  const nFails = await fails.count();

  // Walkthrough 3: the contrast badges and the sample page.
  await expect(sample).toBeVisible();
  await win.getByText(/^Contrast \(/).first().scrollIntoViewIfNeeded();
  await page.mouse.move(2400, 1300);
  const fb = (await frame.boundingBox())!;
  const right = await region(page, frame, 0, { x: fb.width * 0.44, y: 84, w: fb.width * 0.56, h: 640 });
  await marked(page, right, 'v2-style-step-sample.png', [
    ...Array.from({ length: nFails }, (_, i) => ({ target: fails.nth(i), n: 3, shape: 'box' as const, at: 'top-right' as const })),
    { target: sample, n: 3, label: 'the sample page, made from your values', shape: 'box', at: 'bottom-left', inside: true },
  ], [right], 4, 0);
  await clearRegions(page);
  await hex('light', 'primary').fill('#2563eb');

  // Walkthrough 4 and 5: fonts, text sizes, line height, spacing, corners.
  await part('v2-style-step-fonts.png', section('Fonts'), [
    { target: section('Fonts'), n: 4, label: 'Body, Headings, Code', shape: 'box', at: 'top-right', inside: true },
  ]);
  const sizes = section('Text sizes');
  await part('v2-style-step-sizes.png', sizes, [
    { target: sizes, n: 5, label: 'Text sizes, Line height', shape: 'box', at: 'top-right', inside: true },
  ]);
  const radius = section('Corner radius');
  await part('v2-style-step-radius.png', radius, [
    { target: radius, n: 5, label: 'Corner radius', shape: 'box', at: 'top-right', inside: true },
  ]);

  // Walkthrough 6: Save.
  await hex('light', 'primary').fill('#1d4ed8');
  await win.getByTestId('style-save').click();
  await expect(status).toHaveText('Saved', { timeout: 10_000 });
  await expect(win.getByTestId('style-message')).toContainText('Saved.');
  await part('v2-style-step-save.png', toolbar, [
    { target: win.getByTestId('style-save'), n: 6, label: 'Save (Ctrl+S)', shape: 'box', at: 'bottom-left' },
    { target: status, n: 6, shape: 'box', at: 'bottom-left' },
    { target: win.getByTestId('style-message'), n: 6, label: 'where it went', shape: 'box', at: 'bottom-right' },
  ], 60);

  await sizeFloat(page, frame, 1300, 660, { left: 1300, top: 60 }); // shorter for the rest: the results are what matter
  // Walkthrough 1: Scan fills the form from the project's own files and says so.
  const rules = Array.from({ length: 12 }, (_, i) => `.marks-${RUN}-${i} { background: #fdfdfd; color: #1c1c1c; }`);
  fs.writeFileSync(abs(CSS), [`.marks-${RUN}-oops { color: #ff00ff; }`, ...rules, ''].join('\n'));
  await win.getByTestId('style-scan').click();
  const note = win.getByTestId('style-scan-note');
  await expect(note).toContainText(/Suggested from \d+ files? in the project: review and press Save/, { timeout: 20_000 });
  await part('v2-style-step-scan.png', toolbar, [
    { target: win.getByTestId('style-scan'), n: 1, shape: 'box', at: 'bottom-left' },
    { target: note, n: 1, label: 'what it found: review, then Save', shape: 'box', at: 'bottom-right' },
  ], 60);

  // Walkthrough 6 again: the scanned guide is saved first (Check compares the project with the saved guide).
  await win.getByTestId('style-save').click();
  await expect(status).toHaveText('Saved', { timeout: 10_000 });
  await expect(win.getByTestId('style-message')).toContainText('Saved.');

  // Someone then used a colour the saved guide doesn't have.
  fs.appendFileSync(abs(CSS), `.marks-${RUN}-late { color: #00ff99; }\n`);

  // Walkthrough 7: Check, and its results.
  await win.getByTestId('style-check').click();
  const findings = win.getByTestId('style-findings');
  await expect(findings).toBeVisible({ timeout: 30_000 });
  await expect(findings.getByTestId('style-finding').filter({ hasText: '#00ff99' })).toHaveCount(1);
  await win.getByTestId('style-tab-check').scrollIntoViewIfNeeded();
  const oops = findings.getByTestId('style-finding').filter({ hasText: '#00ff99' });
  await oops.scrollIntoViewIfNeeded();
  await page.mouse.move(2400, 1300);
  await marked(page, frame, 'v2-style-step-check.png', [
    { target: win.getByTestId('style-check'), n: 7, shape: 'box', at: 'top-left' },
    { target: win.getByTestId('style-tab-check'), n: 7, label: 'Check results', shape: 'box', at: 'top-right' },
    { target: oops, n: 7, shape: 'box', at: 'bottom-right', inside: true },
    { target: win.getByTestId('style-send'), n: 8, shape: 'box', at: 'top-right' },
  ], [frame], 4);

  // Walkthrough 8: Send to Claude puts the list in the message box, unsent.
  await win.getByTestId('style-send').click();
  const box = conv.locator('textarea');
  await expect(box).toHaveValue(/CodeWorks' style check found \d+ place/);
  await marked(page, conv, 'v2-style-step-send.png', [
    { target: box, n: 8, label: 'the list, not sent: Send when you are ready', shape: 'box', at: 'top-right', inside: true },
    { target: conv.getByRole('button', { name: 'Send', exact: true }), n: 8, shape: 'box', at: 'top-left' },
  ], [box], 4);
  await box.fill('');

  // The bar for a clash: someone saved the guide on disk while the form had other changes.
  const jsonFile = abs(FILES[0]);
  const disk = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  disk.colors.light.primary = '#0e7490';
  fs.writeFileSync(jsonFile, JSON.stringify(disk, null, 2) + '\n');
  await hex('light', 'danger').fill('#9f1239');
  await win.getByTestId('style-save').click();
  const conflict = win.getByTestId('style-conflict');
  await expect(conflict).toBeVisible({ timeout: 10_000 });
  await part('v2-style-step-conflict.png', toolbar, [
    { target: conflict.getByRole('button', { name: 'Keep mine' }), shape: 'box', at: 'bottom-left', label: 'Keep mine' },
    { target: conflict.getByRole('button', { name: 'Load theirs' }), shape: 'box', at: 'bottom-right', label: 'Load theirs' },
  ], 150);
  await conflict.getByRole('button', { name: 'Load theirs' }).click();
  await page.context().close();
});
