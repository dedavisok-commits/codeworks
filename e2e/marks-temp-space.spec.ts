import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { newPage, resetLayout, endSession, openWorksheet, marked, regionOf, clearRegions, apiPost, RUN, TEST_PROJECT } from './marks-kit-b';
import { hideForShot } from './helpers';

// Marked-up pictures of the Temp gauge and Temp cleanup for their Help walkthrough (web/src/help/topics/temp-space.md).
// NEVER against the live CodeWorks: only against a test copy that measures a made-up temp space of its own
// (CODEWORKS_TEMP_ROOT: a small memory-backed folder with a per-user limit, filled with made-up files), named to this spec
// with CW_COPY=temp and CW_TEMP_ROOT, so the pictures show nothing of the box's real /tmp. The copy's session is a
// stand-in (its `claude` on PATH is a script that never starts Claude), so nothing reports to the live CodeWorks; the
// spec makes that session's own temp folder in the made-up space before measuring. Every picture is a crop of the
// Conversation window or of the gauge's and the alert's popups; each badge is the number of the walkthrough step it shows.
// The Temp space list's pictures need made-up projects too: CW_TEMP_PROJECTS names an empty folder for them (the copy's
// project root is set to it for the run), so the list shows only made-up names. Clean up goes to the stand-ins, which
// have no Claude input line: the request stays waiting in the copy's own Up next list and is never typed anywhere.
const ROOT = process.env.CW_TEMP_ROOT ?? '';
const PROJECTS = process.env.CW_TEMP_PROJECTS ?? '';
const NAME = `temp space marks ${RUN}`;
test.skip(process.env.CW_COPY !== 'temp' || !ROOT || !PROJECTS, 'Temp space pictures are taken only against a test copy with a made-up temp space (CW_COPY=temp, CW_TEMP_ROOT, CW_TEMP_PROJECTS).');
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';
let sessionDir = '';
const others: string[] = [];
const made: string[] = [];

const uid = process.getuid?.() ?? 1000;
const slugOf = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-');
const fill = (file: string, bytes: number) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.alloc(bytes, 7)); };
const measured = (page: Page, sessionId: string) => page.evaluate(async (id) => {
  const s = await (await fetch('/api/temp-space')).json() as { walking: boolean; sessions: Array<{ id: string }> };
  return !s.walking && s.sessions.some((x) => x.id === id);
}, sessionId);

test.afterAll(async ({ browser }) => {
  if (sessionDir) fs.rmSync(sessionDir, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, `big-download-${RUN}.iso`), { force: true });
  for (const m of made) fs.rmSync(m, { recursive: true, force: true });
  const page = await newPage(browser);
  try {
    await resetLayout(page).catch(() => undefined);
    for (const x of [tmux, ...others]) await endSession(page, x);
  } finally { await page.context().close(); }
});

/** A stand-in session in a made-up project, and its temp folder of `bytes`. */
async function project(page: Page, name: string, session: string, bytes: number) {
  const dir = path.join(PROJECTS, name);
  fs.mkdirSync(dir, { recursive: true });
  const r = await apiPost(page, '/api/sessions', { project: dir, model: 'haiku', permissionMode: 'manual', snapshot: false, name: session });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  others.push(String(r.json.tmux));
  const id = String(r.json.sessionId);
  const folder = path.join(ROOT, `claude-${uid}`, slugOf(fs.realpathSync(dir)), id);
  fill(path.join(folder, 'scratchpad', 'data.bin'), bytes);
  made.push(folder);
  return { id, dir: fs.realpathSync(dir) };
}
/** A session folder nobody runs: an old helper's in `slug`. */
function oldFolder(slug: string, id: string, bytes: number, days: number) {
  const folder = path.join(ROOT, `claude-${uid}`, slug, id);
  const file = path.join(folder, 'tasks', 'run.output');
  fill(file, bytes);
  const then = new Date(Date.now() - days * 86_400_000);
  for (const p of [file, path.dirname(file), folder]) fs.utimesSync(p, then, then);
  made.push(folder);
}

test('the Temp space pictures', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmux = String(r.json.tmux);
  const sessionId = String(r.json.sessionId);
  // The session's own temp folder, as Claude Code keeps it: scratch files and the output of its commands.
  sessionDir = path.join(ROOT, `claude-${uid}`, slugOf(fs.realpathSync(TEST_PROJECT)), sessionId);
  fill(path.join(sessionDir, 'scratchpad', 'manual', 'fixtures.tar'), 6_000_000);
  fill(path.join(sessionDir, 'scratchpad', 'manual', 'notes.txt'), 40_000);
  fill(path.join(sessionDir, 'scratchpad', 'report.html'), 900_000);
  fill(path.join(sessionDir, 'tasks', 'b7f2k9.output'), 1_200_000);
  fill(path.join(sessionDir, 'tasks', 'c1d8q3.output'), 300_000);
  fill(path.join(ROOT, `big-download-${RUN}.iso`), 1_500_000); // a loose file of the spec's own, removed after
  // The Temp space list: made-up projects, each with its stand-in session; a test session (the one above) has no button.
  expect((await apiPost(page, '/api/settings', { projectRoots: [path.dirname(TEST_PROJECT), PROJECTS] }, 'PUT')).status).toBe(200);
  const acme = await project(page, 'acme', 'Login fix', 2_600_000);
  await project(page, 'billing', 'Invoice export', 4_200_000);
  await project(page, 'reports', 'Weekly reports', 900_000);
  oldFolder(`${slugOf(acme.dir)}--claude-worktrees-wf-1e8f`, '7c1e9a40-0000-4000-8000-000000000001', 3_100_000, 5);
  oldFolder(`${slugOf(acme.dir)}--claude-worktrees-wf-22b1`, '3fa07d11-0000-4000-8000-000000000002', 700_000, 1);
  oldFolder('-home-someone-scratch', 'd02c5be7-0000-4000-8000-000000000004', 400_000, 5);
  const loose = [`acme-build-${RUN}a1`, `acme-build-${RUN}b2`, `acme-build-${RUN}c3`].map((n) => path.join(ROOT, n));
  for (const f of loose) { fill(f, 300_000); made.push(f); }
  // Measure now (the copy measures at most once every 30 s, so ask again until a walk has seen the folder).
  await expect.poll(async () => { await apiPost(page, '/api/temp-space/refresh', {}); return measured(page, sessionId); }, { timeout: 90_000, intervals: [3000] }).toBe(true);

  const conv = await openWorksheet(page, NAME);
  const errorCleanup = conv.getByTestId('composer-error-cleanup');
  const tempCleanup = conv.getByTestId('composer-temp-cleanup');
  const gauge = conv.getByTestId('temp-meter');
  await expect(gauge).toBeVisible({ timeout: 20_000 });
  await expect(conv.getByTestId('temp-meter-mine')).toContainText('this session');
  await page.mouse.move(2600, 1300);

  // Walkthrough 1-2: Temp cleanup right after Error cleanup, and the gauge after it.
  await marked(page, conv, 'v2-tempspace-step-button.png', [
    { target: errorCleanup, label: 'Error cleanup', shape: 'box', at: 'top-left' },
    { target: tempCleanup, n: 2, shape: 'box', at: 'top-left', dy: -2 },
    { target: gauge, n: 1, shape: 'box', at: 'top-right' },
  ], [errorCleanup, tempCleanup, gauge], 6);

  // Walkthrough 1: the gauge's details.
  await gauge.click();
  const details = page.getByTestId('temp-details');
  await page.getByTestId('temp-tab-this').click();
  await expect(details.getByTestId('temp-items')).toContainText('↳ manual', { timeout: 20_000 });
  await page.mouse.move(2600, 1300);
  await page.waitForTimeout(800); // the popup fades in
  const around = await regionOf(page, [details], 26); // room for the marks around the popup's edges
  await marked(page, around, 'v2-tempspace-step-details.png', [
    { target: details.getByTestId('temp-limit-line'), n: 1, shape: 'box', at: 'top-right', dy: 4 },
    { target: details.getByTestId('temp-items'), n: 2, shape: 'box', at: 'top-right', inside: true },
    { target: details.getByTestId('temp-shares'), n: 3, shape: 'box', at: 'top-right', inside: true },
    { target: details.getByTestId('temp-loose'), n: 4, shape: 'box', at: 'top-right', inside: true },
    { target: details.getByTestId('temp-refresh'), n: 5, shape: 'box', at: 'top-right' },
  ], [details], 4, 12);
  await clearRegions(page);
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();

  // Walkthrough 2: pressed, the message goes to the session (no picture: its first line names the owner; Help quotes it).
  await tempCleanup.click();
  // The stand-in has no Claude input line, so the copy answers "Not sent" (a real session gets the message).
  await expect(conv.getByText(/Not sent: Couldn't find Claude's input line|CodeWorks › Temp cleanup/).first()).toBeVisible({ timeout: 30_000 });

  // The top bar's alert from 80 % full, and the Temp space list it opens.
  const alert = page.getByTestId('temp-alert');
  await expect(alert).toBeVisible();
  await alert.click();
  const box = page.getByTestId('temp-alert-details');
  await expect(box).toBeVisible();
  const rows = box.getByTestId('temp-row');
  await expect(rows.filter({ hasText: 'Invoice export' })).toBeVisible({ timeout: 20_000 });
  await page.mouse.move(2600, 1300);
  await page.waitForTimeout(800); // the popup fades in
  // The pills beside it are the copy's own (its stand-in session has no hooks): not part of this picture.
  for (const id of ['hearing-alert', 'needs-you']) { const l = page.getByTestId(id); if (await l.count()) await hideForShot(l); }
  const both = await regionOf(page, [alert, box], 10);
  await marked(page, both, 'v2-tempspace-alert.png', [
    { target: alert, n: 'A', label: 'from 80% full', shape: 'box', at: 'bottom-left' },
  ], [alert, box], 6, 4);
  await clearRegions(page);

  // Finding who holds the space, step by step: each kind of row, and the loose files with their likely project.
  const live = rows.filter({ hasText: 'Invoice export' });
  const ended = rows.filter({ hasText: 'Ended session 7c1e9a40' });
  const noButton = rows.filter({ hasText: 'Hands off' }).first();
  await expect(ended).toContainText('Clean up goes to Login fix');
  await expect(ended).toContainText('which may remove this folder');
  await expect(noButton.getByTestId('temp-row-clean')).toHaveCount(0);
  await expect(rows.filter({ hasText: 'Ended session d02c5be7' })).toContainText("it wasn't in a project");
  await expect(box.getByTestId('temp-likely').first()).toHaveText(' · likely acme');
  const list = box.getByTestId('temp-list');
  const around2 = await regionOf(page, [box], 26);
  await marked(page, around2, 'v2-tempspace-list.png', [
    { target: box.getByTestId('temp-limit-line'), n: 1, shape: 'box', at: 'top-right', dy: 4 },
    { target: box.getByTestId('temp-top'), n: 2, shape: 'box', at: 'top-right' },
    { target: live, n: 3, shape: 'box', at: 'top-right', inside: true, dx: -86 },
    { target: ended, n: 4, shape: 'box', at: 'top-right', inside: true, dx: -86 },
    { target: noButton, n: 5, shape: 'box', at: 'top-right', inside: true },
    { target: box.getByTestId('temp-loose'), n: 6, shape: 'box', at: 'top-right', inside: true },
  ], [list], 4, 12);
  await clearRegions(page);

  // Clean up the top 5: it shows which and asks; nothing goes until Send.
  await box.getByTestId('temp-top').click();
  const ask = box.getByTestId('temp-top-ask');
  const picks = ask.getByTestId('temp-top-pick');
  await expect(picks.first()).toBeVisible();
  const lines = await picks.allTextContents();
  expect(lines.join('\n')).toContain('Invoice export');
  expect(lines.join('\n')).toContain('Login fix, for Ended session 7c1e9a40');
  expect(lines.join('\n')).not.toContain('temp space marks'); // the test session
  await page.waitForTimeout(300);
  await marked(page, ask, 'v2-tempspace-top5.png', [
    { target: ask.locator('ol'), n: 1, shape: 'box', at: 'top-right', inside: true },
    { target: box.getByTestId('temp-top-yes'), n: 2, shape: 'box', at: 'top-right' },
    { target: box.getByTestId('temp-top-no'), n: 3, shape: 'box', at: 'top-right' },
  ], [ask], 6, 4);
  await clearRegions(page);
  await box.getByTestId('temp-top-yes').click();
  await expect(box.getByTestId('temp-top-done')).toContainText('Lined up for', { timeout: 20_000 });
  // Each stand-in now holds a request with its own folder in its copy's Up next list, waiting for an input line it never shows.
  for (const row of [live, rows.filter({ hasText: 'Login fix' }).first()]) await expect(row).toContainText('Request waiting its turn', { timeout: 20_000 });
  const jobs = await page.evaluate(async (id) => (await (await fetch(`/api/sessions/${id}/up-next`)).json()) as { list: Array<{ text: string; status: string }> }, acme.id);
  expect(jobs.list).toHaveLength(1);
  expect(jobs.list[0].status).toBe('waiting');
  expect(jobs.list[0].text).toContain(`/${acme.id}\``); // its own folder
  expect(jobs.list[0].text).toContain('7c1e9a40-0000-4000-8000-000000000001'); // the ended folder it may remove
  await page.keyboard.press('Escape');
  await page.context().close();
});
