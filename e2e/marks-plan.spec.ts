import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { newPage, resetLayout, endSession, openWorksheet, addWindow, sizeFloat, region, regionOf, clearRegions, marked, markedClip, apiPost, TEST_PROJECT, RUN } from './marks-kit-b';
import { shot, CLEAN_COPY } from './helpers';

// Marked-up pictures of the Plan window for its Help walkthrough (web/src/help/topics/plan.md), and a second test that
// exercises the running window for real (drag, a file edited on disk, ideas moved to Planned and back, the one-time backup,
// a form kept over a reload, a server restart). The pictures are single-window crops (the Plan window, one dialog, the
// Conversation window's message box) of the made-up class to-do list project; each badge is the number of the walkthrough step.
//
// NEVER against the live CodeWorks: only against a TEST COPY (own data folder, port and tmux socket), named to this spec with
// CW_COPY=plan and run with CW_URL=http://localhost:<the copy's port>. The copy's session is a stand-in (its `claude` on PATH is
// a script that never starts Claude), so nothing reports to the live CodeWorks. The test project is a scratch folder of its own
// (CW_TEST_PROJECT, one folder inside a made-up project root that the spec adds to the copy's settings); the spec refuses any
// project outside ~/cw-plan-copy/, and writes ideas.md, board.md and requirements.md into it as a session would.
// The second test restarts the copy's server: it needs RESTART_CMD (a script that starts the server in the background, with
// the same environment) and RESTART_PORT; without them it skips that step only.
//
//   cd <the checkout>/server && CODEWORKS_DATA_DIR=/srv/cw-plan-copy/data CODEWORKS_PORT=7840 \
//     CODEWORKS_PREVIEW_PORT=7841 CODEWORKS_TMUX_SOCKET=cwplancopy PATH=~/cw-plan-copy/bin:$PATH npx tsx src/index.ts &
//   cd <the checkout> && CW_COPY=plan CW_URL=http://localhost:7840 CODEWORKS_DATA_DIR=/srv/cw-plan-copy/data \
//     CW_TEST_PROJECT=~/cw-plan-copy/projects/class-todo RESTART_CMD=~/cw-plan-copy/run.sh RESTART_PORT=7840 \
//     npx playwright test -c e2e/playwright.config.ts marks-plan
test.skip(process.env.CW_COPY !== 'plan' || !/^http:\/\/localhost:\d+/.test(process.env.CW_URL ?? ''),
  'Plan pictures are taken only against a test copy (CW_COPY=plan, CW_URL=http://localhost:<port>).');
// A scratch project: inside the test copy's cw-plan-copy folder, or, on a sealed copy of the clean package (CLEAN_COPY, a
// made-up home of its own), under /home/sam/projects/.
const SCRATCH = TEST_PROJECT.includes('/cw-plan-copy/') || (CLEAN_COPY && TEST_PROJECT.startsWith('/home/sam/projects/'));
test.skip(!SCRATCH, 'CW_TEST_PROJECT must be a scratch folder: inside the test copy\'s cw-plan-copy folder (or, on a sealed clean copy, under /home/sam/projects/).');
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

const NAME = `plan marks ${RUN}`;
const CW = path.join(TEST_PROJECT, '.codeworks');
const IDEAS = path.join(CW, 'ideas.md');
const BOARD = path.join(CW, 'plan', 'board.md');
const REQS = path.join(CW, 'plan', 'requirements.md');
const BACKUPS = path.join(CW, 'plan', 'backups');
const SAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'samples', 'plan');
const SIZE = { w: 1100, h: 780 };

let tmux = '';

/** The owner's name on the made-up ideas and cards, read from the running CodeWorks in the first test. */
let AUTHOR = 'Sam';
/** The made-up ideas list, its ideas added by this copy's owner (read from the running CodeWorks: /api/edition). */
const ideasMd = (): string => `# Future ideas

## Dark mode
_Added 2026-10-29 by ${AUTHOR} · about 3 hours_

A switch in the corner that turns the page dark and remembers the choice.

## Share a list with a link
_Added 2026-10-29 by ${AUTHOR} · a day_

Anyone with the link can see the list, but only the owner can change it.

## Drag tasks to reorder
_Added 2026-10-30 by ${AUTHOR} · about 2 hours_

Pick a task up and drop it higher or lower in the list.

# Claude's suggestions

## Undo a deleted task
_Suggested 2026-10-30 by Claude · about 1 hour_

Show an Undo bar for a few seconds after a task is deleted.
`;

/** The sample board with this server's owner as the author, and the Sign in card's session link pointing at the real session. */
const boardMd = (): string => {
  const t = fs.readFileSync(path.join(SAMPLE, 'board.md'), 'utf8').replace(/by Sam/g, `by ${AUTHOR}`).replace('cw-todo-1', tmux || 'cw-todo-1');
  return moveOnDisk(t, 'Keep tasks after a reload', 'Building');
};
/** The sample requirements; `checked: false` leaves Claude's status lines out, as a professor's file has them. */
const reqsMd = (checked = true): string => {
  const t = fs.readFileSync(path.join(SAMPLE, 'requirements.md'), 'utf8');
  return checked ? t : t.replace(/^_Status:.*\n/gm, '');
};
const put = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const clean = () => { fs.rmSync(CW, { recursive: true, force: true }); };

/** The "## " titles under a "# Column" heading of the board file. */
function titlesIn(text: string, column: string): string[] {
  const lines = text.split('\n');
  const from = lines.findIndex((l) => l.trim() === `# ${column}`);
  if (from < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(from + 1)) {
    if (/^# /.test(l)) break;
    const m = /^## (.+)$/.exec(l);
    if (m) out.push(m[1].trim());
  }
  return out;
}
/** Move a card's whole section under another "# Column" heading, as Claude is told to. */
function moveOnDisk(text: string, title: string, to: string): string {
  const lines = text.split('\n');
  const a = lines.findIndex((l) => l.trim() === `## ${title}`);
  if (a < 0) throw new Error(`no card ${title}`);
  let b = a + 1;
  while (b < lines.length && !/^#{1,2} /.test(lines[b])) b++;
  const block = lines.splice(a, b - a);
  const at = lines.findIndex((l) => l.trim() === `# ${to}`);
  if (at < 0) throw new Error(`no column ${to}`);
  let end = at + 1;
  while (end < lines.length && !/^# /.test(lines[end])) end++;
  const tail = lines.splice(end);
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return [...lines, '', ...block, ...tail].join('\n');
}

/** A session in the test project whose `claude` is the stand-in: it never sends a session_start, so none is waited for. */
async function startStandIn(page: Page): Promise<string> {
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return String((r.json as { tmux: string }).tmux);
}
async function setUp(page: Page) {
  AUTHOR = await page.evaluate(async () => ((await (await fetch('/api/edition')).json()) as { owner: string }).owner);
  const r = await apiPost(page, '/api/settings', { projectRoots: [path.dirname(TEST_PROJECT)] }, 'PUT');
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}
const planWindow = (page: Page) => page.getByTestId('plan-window');
const card = (win: Locator, title: string) => win.locator(`[data-testid="plan-card"][data-title="${title}"]`);
const column = (win: Locator, c: string) => win.locator(`[data-testid="plan-column"][data-column="${c}"]`);

/** Take the window's note bars away (the "plan changed on disk" note the spec's own file writes cause), so a picture shows the plan. */
async function calm(win: Locator) {
  for (const id of ['plan-message', 'plan-undo']) {
    const bar = win.getByTestId(id);
    if (await bar.count()) await bar.getByRole('button', { name: 'Dismiss' }).first().click();
  }
}

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
  clean();
  for (const n of ['v2-plan-step-check-a.png', 'v2-plan-step-check-b.png']) fs.rmSync(shot(n), { force: true });
});

test('the Plan pictures', async ({ browser }) => {
  clean();
  const page = await newPage(browser);
  await setUp(page);
  await resetLayout(page);
  tmux = await startStandIn(page);
  const conv = await openWorksheet(page, NAME);
  const inner = await addWindow(page, 'Plan', 'plan');
  // Right of the Conversation window, so its message box stays in view; the picture crops are of the whole floating window (its header too).
  await sizeFloat(page, inner, SIZE.w, SIZE.h, { left: 1600, top: 60 });
  const frame = inner.locator('xpath=ancestor::*[@data-testid="float-window"]');
  const win = planWindow(page);
  await page.mouse.move(4900, 1300);

  // Walkthrough 1: first open, nothing yet.
  await expect(win.getByTestId('plan-about')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(500);
  const three = await regionOf(page, [win.getByRole('button', { name: 'Add a feature' }), win.getByRole('button', { name: 'Add a requirement' }), win.getByRole('button', { name: 'Load a plan file you were given' })], 4);
  const topPart = await region(page, frame, 0, { x: 0, y: 0, w: SIZE.w, h: 420 });
  await marked(page, frame, 'v2-plan-step-empty.png', [
    { target: win.getByTestId('plan-about'), n: 1, shape: 'box', at: 'top-right', inside: true },
    { target: three, n: 2, shape: 'box', at: 'bottom-right', dx: 6, dy: 6 },
  ], [topPart], 0, 8);
  await clearRegions(page);

  // The project gets its plan as a session would write it: the Future ideas list, then the board and the requirements (not yet checked).
  put(IDEAS, ideasMd());
  put(BOARD, boardMd());
  put(REQS, reqsMd(false));
  await expect(card(win, 'Sign in')).toBeVisible({ timeout: 20_000 });
  await expect(card(win, 'Undo a deleted task')).toBeVisible();
  await page.waitForTimeout(500);
  await page.mouse.move(4900, 1300);

  // Walkthrough 2: the four columns and the top bar.
  await calm(win);
  await page.waitForTimeout(300);
  const cols = await regionOf(page, [column(win, 'idea'), column(win, 'planned'), column(win, 'building'), column(win, 'done')], 2);
  const bar = await regionOf(page, [win.getByTestId('plan-tab-board'), win.getByTestId('plan-more')], 4);
  await marked(page, frame, 'v2-plan-step-board.png', [
    { target: cols, n: 2, shape: 'box', at: 'bottom-right', inside: true, dx: -8, dy: -8 },
    { target: bar, n: 2, shape: 'box', at: 'bottom-right', dy: 4 },
    { target: card(win, 'Undo a deleted task'), label: 'suggested by Claude', shape: 'box', at: 'bottom-right', dx: 40, dy: -6 },
  ], [frame], 4, 8);
  await clearRegions(page);

  // Walkthrough 4: a card is dragged to Building and the line shows where it will land.
  const mover = card(win, 'Due dates and reminders');
  const target = card(win, 'Sign in');
  const mb = (await mover.boundingBox())!;
  const tb = (await target.boundingBox())!;
  await page.mouse.move(mb.x + mb.width / 2, mb.y + 14);
  await page.mouse.down();
  await page.mouse.move(mb.x + mb.width / 2 + 12, mb.y + 24, { steps: 4 });
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height - 6, { steps: 12 });
  await expect(win.getByTestId('plan-drop-line')).toBeVisible();
  await marked(page, frame, 'v2-plan-step-drag.png', [
    { target: win.getByTestId('plan-drop-line'), n: 4, label: 'it will land here', shape: 'box', at: 'bottom-right', dx: 2, dy: 2 },
    { target: column(win, 'building'), n: 4, shape: 'box', at: 'top-right', inside: true },
  ], [frame], 4, 8);
  await page.mouse.up();
  // (Whether this drag went through is test 2's job.) Let its write land, so it can't land after the next line: put it back where it was, on disk, as it started (the window follows within 5 s).
  await page.waitForTimeout(2500);
  put(BOARD, boardMd());
  await expect(column(win, 'planned').locator('[data-testid="plan-card"][data-title="Due dates and reminders"]')).toBeVisible({ timeout: 15_000 });
  await expect(column(win, 'building').locator('[data-testid="plan-card"][data-title="Due dates and reminders"]')).toHaveCount(0);
  await page.mouse.move(4900, 1300);

  // Claude has checked the work by now, so the opened card shows how its requirements stand.
  put(REQS, reqsMd(true));
  await expect(card(win, 'Sign in').locator('[data-testid="plan-req-chip"][data-status="not met"]')).toBeVisible({ timeout: 15_000 });
  await page.mouse.move(4900, 1300);

  // Walkthrough 6: a card opened.
  await card(win, 'Sign in').locator('[data-main]').click();
  const dlg = page.getByRole('dialog', { name: 'Card: Sign in' });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByTestId('plan-link')).toHaveCount(3);
  await page.mouse.move(4900, 1300);
  await page.waitForTimeout(500);
  const links = await regionOf(page, [dlg.getByTestId('plan-link').first(), dlg.getByTestId('plan-link').last()], 4);
  const acts = await regionOf(page, [dlg.getByRole('button', { name: 'Edit' }), dlg.getByRole('button', { name: 'Hand to Claude' }), dlg.getByRole('button', { name: 'Remove' })], 4);
  await marked(page, dlg, 'v2-plan-step-card.png', [
    { target: links, n: 6, shape: 'box', at: 'top-right', inside: true },
    { target: acts, n: 7, shape: 'box', at: 'bottom-left', dy: 2 },
  ], [dlg], 4, 4);
  await clearRegions(page);
  await dlg.getByRole('button', { name: 'Close' }).click();
  await expect(dlg).toBeHidden();

  // Walkthrough 5: the milestone strip.
  await calm(win);
  await page.mouse.move(4900, 1300);
  const strip = await region(page, frame, 0, { x: 0, y: 0, w: SIZE.w, h: 270 });
  await marked(page, frame, 'v2-plan-step-milestones.png', [
    { target: win.getByTestId('plan-milestones'), n: 5, shape: 'box', at: 'top-right', inside: true },
  ], [strip], 0, 8);
  await clearRegions(page);

  // Walkthrough 9, first half: Check the work puts the request in the message box, unsent.
  put(REQS, reqsMd(false));
  await win.getByTestId('plan-tab-requirements').click();
  await expect(win.getByTestId('req')).toHaveCount(5);
  await expect(win.getByTestId('req-summary')).toContainText('5 not checked');
  await win.getByRole('button', { name: 'Check the work' }).click();
  await expect(win.getByTestId('plan-message')).toContainText('message box');
  await expect(conv.locator('textarea')).toHaveValue(/check the work against every requirement/, { timeout: 10_000 });
  await page.mouse.move(4900, 1300);
  await page.waitForTimeout(500);
  const box = conv.locator('textarea');
  const sendBtn = conv.getByRole('button', { name: 'Send', exact: true });
  const bb = (await box.boundingBox())!, sb = (await sendBtn.boundingBox())!;
  await markedClip(page, conv, 'v2-plan-step-check-a.png', [
    { target: box, n: 9, label: 'not sent: read it, then Send', shape: 'box', at: 'bottom-right', inside: true, dx: -8, dy: -4 },
  ], async () => ({ x: Math.round(bb.x - 6), y: Math.round(bb.y - 4), width: Math.round(sb.x + sb.width - bb.x + 12), height: Math.round(Math.max(bb.height, sb.y + sb.height - bb.y) + 8) }), 2);
  // Claude's side, played by the spec: it writes each status line under its requirement (the window follows within 5 s).
  put(REQS, reqsMd(true));
  await expect(win.getByTestId('req-summary')).toContainText('2 met', { timeout: 15_000 });
  await expect(win.getByTestId('req-summary')).toContainText('1 not met');
  await page.mouse.move(4900, 1300);
  await page.waitForTimeout(500);
  const sum = win.getByTestId('req-summary');
  await marked(page, frame, 'v2-plan-step-check-b.png', [
    { target: win.getByTestId('plan-message'), n: 9, shape: 'box', at: 'bottom-right', inside: true, dx: -90 },
    { target: sum, n: 9, shape: 'box', at: 'bottom-left' },
  ], [frame], 4, 8);
  // One picture of the two crops: the message box above, what came back below.
  const need = createRequire(import.meta.url);
  // pngjs comes with Playwright's own packages, with no types of its own: just the calls used here.
  interface Png { width: number; height: number; data: Buffer }
  const { PNG } = need('pngjs') as { PNG: {
    new (o: { width: number; height: number }): Png;
    sync: { read(b: Buffer): Png; write(p: Png): Buffer };
    bitblt(from: Png, to: Png, sx: number, sy: number, w: number, h: number, dx: number, dy: number): void;
  } };
  const A = PNG.sync.read(fs.readFileSync(shot('v2-plan-step-check-a.png')));
  const B = PNG.sync.read(fs.readFileSync(shot('v2-plan-step-check-b.png')));
  const gap = 12, W = Math.max(A.width, B.width), out = new PNG({ width: W, height: A.height + gap + B.height });
  out.data.fill(255);
  PNG.bitblt(A, out, 0, 0, A.width, A.height, 0, 0);
  PNG.bitblt(B, out, 0, 0, B.width, B.height, 0, A.height + gap);
  fs.writeFileSync(shot('v2-plan-step-check.png'), PNG.sync.write(out));

  // Walkthrough 8: the Requirements tab as Claude left it (with one requirement opened).
  await calm(win);
  await win.getByTestId('req-toggle').nth(3).click();
  await expect(win.getByTestId('req-details')).toHaveCount(1);
  await page.mouse.move(4900, 1300);
  await page.waitForTimeout(500);
  await marked(page, frame, 'v2-plan-step-requirements.png', [
    { target: win.getByTestId('req').first().locator('xpath=..'), n: 8, shape: 'box', at: 'bottom-right', inside: true, dx: -8, dy: -8 },
    { target: win.getByTestId('req-summary'), n: 8, shape: 'box', at: 'bottom-left' },
    { target: win.getByRole('button', { name: 'Add requirement' }), n: 8, shape: 'box', at: 'top-left' },
  ], [frame], 4, 8);
  await page.context().close();
});

test('the Plan window works for real', async ({ browser }) => {
  // Fresh project: only the Future ideas list, so the window's first open makes the one-time safety copy.
  clean();
  put(IDEAS, ideasMd());
  const ideasBefore = fs.readFileSync(IDEAS, 'utf8');
  const page = await newPage(browser);
  await setUp(page);
  await resetLayout(page);
  if (!tmux) tmux = await startStandIn(page); // run alone: the first test's session isn't there
  await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Plan', 'plan');
  await sizeFloat(page, frame, SIZE.w, SIZE.h, { left: 1600, top: 60 });
  const win = planWindow(page);
  await expect(card(win, 'Dark mode')).toBeVisible({ timeout: 30_000 });

  // The one-time copy of the Future ideas list, unchanged by opening the window.
  await expect.poll(() => (fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS) : []).filter((f) => f.startsWith('ideas-before-plan-')), { timeout: 15_000 }).toHaveLength(1);
  const copy = fs.readdirSync(BACKUPS).find((f) => f.startsWith('ideas-before-plan-'))!;
  expect(fs.readFileSync(path.join(BACKUPS, copy), 'utf8')).toBe(ideasBefore);
  expect(fs.readFileSync(IDEAS, 'utf8')).toBe(ideasBefore);

  put(BOARD, boardMd());
  put(REQS, reqsMd(true));
  await expect(card(win, 'Sign in')).toBeVisible({ timeout: 15_000 });

  // 1. A real drag between columns, written to board.md.
  const mover = card(win, 'Due dates and reminders');
  const mb = (await mover.boundingBox())!;
  const tb = (await column(win, 'building').boundingBox())!;
  await page.mouse.move(mb.x + mb.width / 2, mb.y + 14);
  await page.mouse.down();
  await page.mouse.move(mb.x + mb.width / 2 + 10, mb.y + 24, { steps: 4 });
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height - 20, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => titlesIn(fs.readFileSync(BOARD, 'utf8'), 'Building')).toContain('Due dates and reminders');
  expect(titlesIn(fs.readFileSync(BOARD, 'utf8'), 'Planned')).not.toContain('Due dates and reminders');
  await expect(column(win, 'building').locator('[data-testid="plan-card"][data-title="Due dates and reminders"]')).toBeVisible();

  // 2. A file edited on disk (Sign in to Done): the window follows within 5 s.
  put(BOARD, moveOnDisk(fs.readFileSync(BOARD, 'utf8'), 'Sign in', 'Done'));
  const t0 = Date.now();
  await expect(column(win, 'done').locator('[data-testid="plan-card"][data-title="Sign in"]')).toBeVisible({ timeout: 8_000 });
  const took = Date.now() - t0;
  console.log(`[plan] the window followed the edit on disk in ${took} ms`);
  expect(took).toBeLessThan(6_000);

  // 3. Ideas to Planned and back: the list comes back byte for byte (the last idea goes to the end again), and the first
  //    idea's whole section comes back too, in the end of the list.
  const menuTo = async (title: string, item: string) => {
    await card(win, title).getByTestId('plan-card-menu').click();
    await page.getByRole('menuitem', { name: item }).click();
  };
  await menuTo('Drag tasks to reorder', 'Move to Planned');
  await expect(column(win, 'planned').locator('[data-testid="plan-card"][data-title="Drag tasks to reorder"]')).toBeVisible();
  expect(fs.readFileSync(IDEAS, 'utf8')).not.toContain('Drag tasks to reorder');
  expect(titlesIn(fs.readFileSync(BOARD, 'utf8'), 'Planned')).toContain('Drag tasks to reorder');
  await menuTo('Drag tasks to reorder', 'Move to Idea');
  await expect(column(win, 'idea').locator('[data-testid="plan-card"][data-title="Drag tasks to reorder"]')).toBeVisible();
  await expect.poll(() => fs.readFileSync(IDEAS, 'utf8')).toBe(ideasBefore);
  expect(titlesIn(fs.readFileSync(BOARD, 'utf8'), 'Planned')).not.toContain('Drag tasks to reorder');

  const sections = (t: string) => t.split(/\n(?=## |# )/).map((s) => s.trim()).filter(Boolean).sort();
  await menuTo('Dark mode', 'Move to Planned');
  await expect(column(win, 'planned').locator('[data-testid="plan-card"][data-title="Dark mode"]')).toBeVisible();
  await menuTo('Dark mode', 'Move to Idea');
  await expect(column(win, 'idea').locator('[data-testid="plan-card"][data-title="Dark mode"]')).toBeVisible();
  await expect.poll(() => sections(fs.readFileSync(IDEAS, 'utf8'))).toEqual(sections(ideasBefore));
  // Put the list in its first order again for what follows.
  put(IDEAS, ideasBefore);
  await expect(card(win, 'Share a list with a link')).toBeVisible({ timeout: 10_000 });

  // 4. History: every change kept the version it replaced.
  const hist = path.join(CW, 'plan', 'history');
  expect(fs.existsSync(hist) && fs.readdirSync(hist).length).toBeGreaterThan(0);

  // 5. A form open over a reload: its text comes back.
  await win.getByRole('button', { name: 'Add feature', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add feature' });
  await form.getByLabel('Feature title').fill('Print a list');
  await form.getByLabel('Feature details').fill('A Print button that leaves out the buttons.');
  // newPage's init script empties sessionStorage on every load, which a real reload doesn't: carry it over, so this is a real reload.
  await page.addInitScript(() => { try { const k = localStorage.getItem('cw-e2e-ss'); if (k) { localStorage.removeItem('cw-e2e-ss'); for (const [a, b] of Object.entries(JSON.parse(k) as Record<string, string>)) sessionStorage.setItem(a, b); } } catch { /* none */ } });
  await page.evaluate(() => localStorage.setItem('cw-e2e-ss', JSON.stringify(Object.fromEntries(Object.entries(sessionStorage)))));
  await page.reload();
  // A reload no longer opens the form by itself: a note offers it back (Open it) or drops it (Throw it away).
  await page.getByRole('button', { name: /^Sessions/ }).click();
  const parked = win.getByTestId('plan-parked');
  await expect(parked).toBeVisible({ timeout: 30_000 });
  await expect(parked).toContainText('unfinished form');
  await expect(page.getByRole('dialog', { name: 'Add feature' })).toHaveCount(0);
  await parked.getByRole('button', { name: 'Open it' }).click();
  const form2 = page.getByRole('dialog', { name: 'Add feature' });
  await expect(form2).toBeVisible({ timeout: 15_000 });
  await expect(form2.getByLabel('Feature title')).toHaveValue('Print a list');
  await expect(form2.getByLabel('Feature details')).toHaveValue('A Print button that leaves out the buttons.');
  await form2.getByRole('button', { name: 'Cancel' }).click();
  await expect(form2).toBeHidden();
  await expect(parked).toHaveCount(0);
  await expect(win.getByTestId('plan-board')).toBeVisible({ timeout: 15_000 });

  // 6. The copy's server restarted: the window recovers and still follows the files.
  const cmd = process.env.RESTART_CMD, port = process.env.RESTART_PORT;
  if (cmd && port) {
    const pids = (): string[] => {
      try { return [...new Set([...execFileSync('ss', ['-ltnpH', `sport = :${port}`], { encoding: 'utf8' }).matchAll(/pid=(\d+)/g)].map((m) => m[1]))]; } catch { return []; }
    };
    const old = pids();
    expect(old.length).toBeGreaterThan(0);
    for (const p of old) process.kill(Number(p), 'SIGTERM');
    await expect.poll(() => pids().length, { timeout: 20_000 }).toBe(0);
    const log = fs.openSync(path.join(path.dirname(cmd), 'server.log'), 'a');
    spawn(cmd, [], { detached: true, stdio: ['ignore', log, log] }).unref();
    await expect.poll(() => pids().length, { timeout: 60_000, intervals: [1000] }).toBeGreaterThan(0);
    put(BOARD, moveOnDisk(fs.readFileSync(BOARD, 'utf8'), 'Shared lists', 'Building'));
    await expect(column(win, 'building').locator('[data-testid="plan-card"][data-title="Shared lists"]')).toBeVisible({ timeout: 40_000 });
    await expect(win.getByTestId('plan-board')).toBeVisible();
  } else console.log('[plan] RESTART_CMD / RESTART_PORT not set: the restart step was skipped.');
  await page.context().close();
});
