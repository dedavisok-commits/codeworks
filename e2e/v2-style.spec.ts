import { test, expect, type Browser, type Page } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { login, shot, apiPost } from './helpers';

// The Style guide window, against the real service: edit a colour and watch the sample sheet and contrast badges follow,
// Save to docs/style-guide.json + docs/STYLE.md + .claude/rules/style-guide.md, a change made on disk meanwhile is never
// overwritten (Keep mine / Load theirs), Scan suggests a guide from the project's CSS, Check lists an off-palette
// colour and Send to Claude puts that list in the message box (not sent).
const VP = { width: 5120, height: 1440 };
const PROJECT = '/srv/www/test';
const RUN = Date.now().toString(36);
const NAME = `style check ${RUN}`;
const FILES = { json: 'docs/style-guide.json', md: 'docs/STYLE.md', rules: '.claude/rules/style-guide.md' } as const;
const CSS = 'style-e2e.css';
const DIRS = ['docs', '.claude', '.claude/rules'] as const;
const abs = (rel: string) => path.join(PROJECT, rel);
test.setTimeout(240_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';
/** What was there before this spec ran: files are put back as they were, folders it made are removed when empty. */
const before = { files: new Map<string, Buffer | null>(), dirs: new Map<string, boolean>() };

type Guide = { colors: { light: Record<string, string>; dark: Record<string, string> } } & Record<string, unknown>;
interface StyleGet { project: string; guide: Guide | null; hash: string | null; error?: string; paths: { json: string; md: string; rules: string } }

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
const resetLayout = (page: Page) => apiPost(page, '/api/layouts', { folder: PROJECT, layout: null }, 'PUT');
const getStyle = (page: Page) => page.evaluate(async (p) => (await (await fetch(`/api/style?project=${encodeURIComponent(p)}`)).json()) as StyleGet, PROJECT);
const sha1 = (buf: Buffer) => crypto.createHash('sha1').update(buf).digest('hex');

test.beforeAll(() => {
  for (const rel of [...Object.values(FILES), CSS]) {
    let buf: Buffer | null = null;
    try { if (fs.lstatSync(abs(rel)).isFile()) buf = fs.readFileSync(abs(rel)); } catch { /* not there */ }
    before.files.set(rel, buf);
  }
  for (const d of DIRS) before.dirs.set(d, fs.existsSync(abs(d)));
});

test.afterAll(async ({ browser }) => {
  for (const [rel, buf] of before.files) {
    if (buf) fs.writeFileSync(abs(rel), buf);
    else fs.rmSync(abs(rel), { force: true });
  }
  // Deepest first; only folders this spec made, and only when nothing else is in them.
  for (const d of [...DIRS].reverse()) {
    if (before.dirs.get(d)) continue;
    try { if (fs.readdirSync(abs(d)).length === 0) fs.rmdirSync(abs(d)); } catch { /* gone or not empty */ }
  }
  const page = await newPage(browser);
  await resetLayout(page).catch(() => undefined); // the Style guide window floats in this folder's layout
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
});

test('setup: a test session', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const r = await apiPost(page, '/api/sessions', { project: PROJECT, model: 'haiku', permissionMode: 'manual', snapshot: false, name: NAME });
  expect(r.status).toBe(200);
  tmuxName = r.json.tmux; sessionId = r.json.sessionId;
  await expect.poll(async () => page.evaluate(async (id) => ((await (await fetch(`/api/events?session=${id}&kind=session_start`)).json()).events ?? []).length, sessionId), { timeout: 30_000 }).toBeGreaterThan(0);
  await page.context().close();
});

test('Style guide: edit, live sample and contrast, save, stale-hash conflict, scan, check, send to Claude', async ({ browser }) => {
  test.skip(!tmuxName, 'needs the setup test');
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]').first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Style guide', exact: true }).click();
  const win = page.getByTestId('style-guide');
  await expect(win).toBeVisible({ timeout: 20_000 });
  const status = win.getByTestId('style-status');
  await expect(status).not.toHaveText('Loading…', { timeout: 15_000 });
  const hex = (mode: 'light' | 'dark', key: string) => win.getByTestId(`style-hex-${mode}-${key}`);
  const sample = win.getByTestId('style-sample');
  const badge = win.getByTestId('style-contrast-primaryText-primary');

  await test.step('Reset to default, change a colour: the sample sheet and a contrast badge follow', async () => {
    await win.getByTestId('style-reset').click();
    await expect(win.getByTestId('style-message')).toContainText('Back to the default guide');
    await expect(hex('light', 'primary')).toHaveValue('#2563eb');
    await expect(sample).toHaveAttribute('srcdoc', /--color-primary: #2563eb;/);
    await expect(badge).toHaveText(/:1 AA pass$/); // white on #2563eb
    const was = (await badge.textContent()) ?? '';

    // A pale yellow behind white button text: the sample shows it and the badge fails AA.
    await hex('light', 'primary').fill('#fde047');
    await expect(sample).toHaveAttribute('srcdoc', /--color-primary: #fde047;/);
    await expect(badge).toHaveText(/:1 fail$/);
    expect(await badge.textContent()).not.toBe(was);
    await expect(status).toHaveText(/Not saved yet|Unsaved changes/);
  });

  await test.step('Save: the API and the three files on disk have it', async () => {
    await win.getByTestId('style-save').click();
    await expect(status).toHaveText('Saved', { timeout: 10_000 });
    await expect(win.getByTestId('style-message')).toContainText('Saved.');
    await expect(win.getByTestId('style-where')).toContainText('docs/STYLE.md');
    await expect(win.getByTestId('style-save')).toBeDisabled();

    const got = await getStyle(page);
    expect(got.guide?.colors.light.primary).toBe('#fde047');
    expect(got.paths).toEqual({ json: abs(FILES.json), md: abs(FILES.md), rules: abs(FILES.rules) });
    for (const rel of Object.values(FILES)) expect(fs.lstatSync(abs(rel)).isFile()).toBe(true);
    const disk = fs.readFileSync(abs(FILES.json));
    expect(got.hash).toBe(sha1(disk));
    expect((JSON.parse(disk.toString('utf8')) as Guide).colors.light.primary).toBe('#fde047');
    const md = fs.readFileSync(abs(FILES.md), 'utf8');
    expect(md).toContain('# Style guide');
    expect(md).toMatch(/\| `--color-primary` \| #fde047 \|/);
    expect(fs.readFileSync(abs(FILES.rules), 'utf8')).toContain('docs/STYLE.md');
    await win.screenshot({ path: shot('v2-style-guide.png') });
  });

  await test.step('A change made on disk meanwhile: Save stops at Keep mine / Load theirs, Load theirs shows the disk value', async () => {
    const cur = await getStyle(page);
    expect(cur.guide).not.toBeNull();
    const theirs = structuredClone(cur.guide!) as Guide;
    theirs.colors.light.primary = '#0e7490';
    const theirsText = JSON.stringify(theirs, null, 2) + '\n';
    fs.writeFileSync(abs(FILES.json), theirsText);
    const dangerOnDisk = theirs.colors.light.danger;

    // Edited here on the old hash (the window doesn't watch the file): Save must not overwrite the disk.
    await hex('light', 'danger').fill('#9f1239');
    await expect(status).toHaveText('Unsaved changes');
    await win.getByTestId('style-save').click();
    const conflict = win.getByTestId('style-conflict');
    await expect(conflict).toBeVisible({ timeout: 10_000 });
    await expect(conflict).toContainText('changed on disk');
    await expect(conflict.getByRole('button', { name: 'Keep mine' })).toBeEnabled();
    await expect(conflict.getByRole('button', { name: 'Load theirs' })).toBeEnabled();
    expect(fs.readFileSync(abs(FILES.json), 'utf8')).toBe(theirsText);
    await win.screenshot({ path: shot('v2-style-conflict.png') });

    await conflict.getByRole('button', { name: 'Load theirs' }).click();
    await expect(conflict).toHaveCount(0);
    await expect(hex('light', 'primary')).toHaveValue('#0e7490');
    await expect(hex('light', 'danger')).toHaveValue(dangerOnDisk);
    await expect(status).toHaveText('Saved');
    expect(fs.readFileSync(abs(FILES.json), 'utf8')).toBe(theirsText);
  });

  await test.step('Scan: a CSS file in the project fills the form and shows the review banner', async () => {
    // Many uses of one near-white background and one near-black text colour, so they outrank anything else in ~/projects/test.
    const rules = Array.from({ length: 12 }, (_, i) => `.e2e-${RUN}-${i} { background: #fdfdfd; color: #1c1c1c; }`);
    fs.writeFileSync(abs(CSS), [...rules, `.e2e-${RUN}-oops { color: #ff00ff; }`, ''].join('\n'));
    await win.getByTestId('style-scan').click();
    const note = win.getByTestId('style-scan-note');
    await expect(note).toBeVisible({ timeout: 20_000 });
    await expect(note).toContainText(/Suggested from \d+ files? in the project: review and press Save/);
    await expect(hex('light', 'bg')).toHaveValue('#fdfdfd');
    await expect(hex('light', 'text')).toHaveValue('#1c1c1c');
    await expect(status).toHaveText('Unsaved changes');
    await expect(sample).toHaveAttribute('srcdoc', /--color-bg: #fdfdfd;/);
    await win.screenshot({ path: shot('v2-style-scan.png') });
    // Nothing is saved by a Scan.
    expect((await getStyle(page)).guide?.colors.light.bg).not.toBe('#fdfdfd');
  });

  await test.step('Check lists the off-palette colour; Send to Claude puts the list in the message box, unsent', async () => {
    await win.getByTestId('style-check').click();
    const findings = win.getByTestId('style-findings');
    await expect(findings).toBeVisible({ timeout: 30_000 });
    await expect(findings).toContainText(CSS);
    const oops = findings.getByTestId('style-finding').filter({ hasText: `e2e-${RUN}-oops` }).filter({ hasText: '#ff00ff' });
    await expect(oops).toHaveCount(1);
    await expect(oops).toContainText('line 13');
    await expect(oops).toContainText('colour');
    await expect(win.getByTestId('style-count-color')).toBeVisible();
    await expect(win.getByTestId('style-tab-check')).toContainText(/Check results \(\d+\)/);
    await win.screenshot({ path: shot('v2-style-check.png') });

    await win.getByTestId('style-send').click();
    await expect(win.getByTestId('style-message')).toContainText('The list is in your message box');
    const box = page.locator('[data-view="conversation"]').first().getByRole('textbox');
    await expect(box).toHaveValue(/CodeWorks' style check found \d+ place/);
    await expect(box).toHaveValue(new RegExp(`- ${CSS.replace(/[.]/g, '\\.')}:13 colour #ff00ff -> #`));
    await expect(box).toHaveValue(/Read docs\/STYLE\.md/);
    const evs = await page.evaluate(async (id) => (await (await fetch(`/api/events?session=${id}&kind=prompt`)).json()), sessionId);
    expect((evs.events ?? evs).length).toBe(0);
    await box.fill('');
  });
  await page.context().close();
});
