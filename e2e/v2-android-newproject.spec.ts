import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { login, shot, apiPost } from './helpers';

// New project › Android app, against the real service. The Android apps folder is
// pointed at a throwaway git repo in ~/projects/test (never the owner's ~/projects) for the run. Create makes the
// app folder with its own git (CLAUDE.md with "## This app" and a .gitignore), ignores the app in the parent repo,
// writes the Android instructions block into the parent CLAUDE.md (keeping what was there), commits only those two
// files in the parent, lists the app as a project, and starts the session in Interview mode. Everything is undone.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const ROOT = path.join('/srv/www/test', `cwdroid-${RUN}`);
const NAME = `cwapp-${RUN}`;
const DIR = path.join(ROOT, NAME);
const PKG = `net.serverhost.cwapp${RUN.replace(/[^a-z0-9]/g, '')}`;
const slug = (p: string) => path.join(os.homedir(), '.claude', 'projects', p.replace(/[^a-zA-Z0-9]/g, '-'));
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
test.setTimeout(240_000);

let tmuxName = '';
let oldAndroidRoot: string | null = null;

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test('New project › Android app: app folder with its own git, parent ignore + instructions block, project listed, interview session', async ({ browser }) => {
  // The throwaway apps folder: a git repo with the owner's kind of text already in its CLAUDE.md, and a staged file of "his".
  fs.mkdirSync(ROOT);
  fs.writeFileSync(path.join(ROOT, 'CLAUDE.md'), `# droid test\n\nExisting text ${RUN}.\n`);
  git(ROOT, 'init', '-q');
  git(ROOT, 'add', 'CLAUDE.md');
  git(ROOT, 'commit', '-q', '-m', 'start');
  fs.writeFileSync(path.join(ROOT, 'notes.txt'), 'staged by the owner\n');
  git(ROOT, 'add', 'notes.txt');

  const page = await newPage(browser);
  oldAndroidRoot = (await page.evaluate(async () => (await (await fetch('/api/settings')).json()).androidRoot)) as string;
  expect((await apiPost(page, '/api/settings', { androidRoot: ROOT }, 'PUT')).status).toBe(200);

  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByTestId('new-project').click();
  const dlg = page.getByRole('dialog', { name: 'New project' });
  await expect(dlg.getByTestId('claude-md-preview')).toBeVisible({ timeout: 15_000 });
  await dlg.getByRole('radio', { name: 'Android app' }).check();
  await expect(dlg.getByTestId('android-fields')).toBeVisible();
  await dlg.getByLabel('Folder name').fill(NAME);
  await expect(dlg.getByTestId('android-where')).toContainText(DIR);
  await expect(dlg.getByLabel('App name')).toHaveValue(new RegExp(`^Cwapp ${RUN}$`, 'i'));
  // The live check refuses what Play or the code would refuse, then takes a good id.
  await dlg.getByLabel('Package id').fill('com.example.thing');
  await expect(dlg).toContainText(/Google Play refuses it/);
  await dlg.getByLabel('Package id').fill('com.sam.fun');
  await expect(dlg).toContainText(/"fun" can't be a part/);
  await dlg.getByLabel('Package id').fill(PKG);
  await expect(dlg.getByRole('checkbox', { name: 'Start with an interview about the app' })).toBeChecked();
  const preview = dlg.getByTestId('claude-md-preview');
  await expect(preview).toContainText('## This app');
  await expect(preview).toContainText(`Package id: ${PKG}`);
  await dlg.getByTestId('android-instructions').click();
  await expect(dlg.getByTestId('android-template-preview')).toContainText('## Android apps in this folder');
  // Before anything is made: the server must not start the rules index's refresh for an app of this run (the run's logins
  // are marked as its own, helpers.ts mintSessionId). The pointer block it adds (null: none, as on a test copy) is previewed.
  const tpl = await page.evaluate(async () => (await (await fetch('/api/projects/template')).json()) as { pointer: string | null; indexRefresh: boolean });
  expect(tpl.indexRefresh, 'an app made by a test run must not start the rules index refresh').toBe(false);
  if (tpl.pointer) await expect(preview).toContainText(tpl.pointer);
  await dlg.getByRole('radio', { name: 'Haiku' }).check();
  await dlg.getByRole('checkbox', { name: /Take a snapshot at start/ }).uncheck();
  await expect(dlg.locator('input[data-testid^="section-"]:disabled')).toHaveCount(0); // no section is locked on
  await dlg.screenshot({ path: shot('v2-new-android-app.png') });
  await dlg.getByRole('button', { name: 'Create and start' }).click();
  await expect(dlg).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('[data-view="interview"]').first()).toBeVisible({ timeout: 20_000 });

  // The app: its own repo, first commit with CLAUDE.md and .gitignore.
  const md = fs.readFileSync(path.join(DIR, 'CLAUDE.md'), 'utf8');
  // The pointer block (when the server adds one) right under the title; no section is copied on its own.
  expect(md.startsWith(`# ${NAME}\n\n${tpl.pointer ? `${tpl.pointer}\n\n` : ''}## This app`)).toBe(true);
  expect(md).toMatch(/## This app\n/);
  expect(md).toContain(`Package id: ${PKG}`);
  expect(md).toContain(`${ROOT}/CLAUDE.md`);
  expect(fs.readFileSync(path.join(DIR, '.gitignore'), 'utf8')).toMatch(/^\*\.jks$/m);
  expect(git(DIR, 'ls-files').split('\n').sort()).toEqual(['.gitignore', 'CLAUDE.md']);

  // The parent: the app ignored, the instructions block added below the owner's text, only those two files committed.
  expect(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')).toMatch(new RegExp(`^/${NAME}/$`, 'm'));
  const parent = fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');
  expect(parent).toContain(`Existing text ${RUN}.`);
  expect(parent).toContain('<!-- codeworks:android-apps:start');
  expect(parent).toContain('## Android apps in this folder (kept current by CodeWorks)');
  expect(parent).toContain('<!-- codeworks:android-apps:end -->');
  expect(git(ROOT, 'log', '-1', '--format=%s')).toMatch(new RegExp(`^New Android app ${NAME}`));
  expect(git(ROOT, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort()).toEqual(['.gitignore', 'CLAUDE.md']);
  expect(git(ROOT, 'diff', '--cached', '--name-only')).toBe('notes.txt'); // The owner's staged file left alone

  // CodeWorks lists the app as its own project, and its session runs there.
  await expect.poll(async () => page.evaluate(async () => ((await (await fetch('/api/projects')).json()) as Array<{ path: string }> | { projects: Array<{ path: string }> }))
    .then((r) => (Array.isArray(r) ? r : r.projects).some((p) => p.path === DIR)), { timeout: 40_000 }).toBe(true);
  const live = await page.evaluate(async (dir) => ((await (await fetch('/api/sessions')).json()).sessions as Array<{ cwd: string; tmux?: string }>).find((s) => s.cwd === dir && s.tmux) ?? null, DIR);
  expect(live).not.toBeNull();
  tmuxName = live!.tmux!;
  await page.locator('[data-win-id][data-view="interview"]').first().screenshot({ path: shot('v2-new-android-app-interview.png') });
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  if (oldAndroidRoot) await apiPost(page, '/api/settings', { androidRoot: oldAndroidRoot }, 'PUT').catch(() => undefined);
  await apiPost(page, '/api/layouts', { folder: DIR, layout: null }, 'PUT').catch(() => undefined);
  await page.context().close();
  // Only what this test made: the throwaway apps folder and Claude Code's folders for it and the app.
  if (ROOT.includes('/cwdroid-')) { fs.rmSync(ROOT, { recursive: true, force: true }); fs.rmSync(slug(DIR), { recursive: true, force: true }); fs.rmSync(slug(ROOT), { recursive: true, force: true }); }
});
