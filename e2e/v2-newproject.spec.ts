import { test, expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { login, shot, apiPost } from './helpers';

// New project, against the real service: Home › New project shows the main CLAUDE.md's sections
// (none ticked on its own) and a live preview; Create makes the folder with git, CLAUDE.md and memory, and
// starts a session there; the Rules & memory window then edits CLAUDE.md and adds memory. Everything is removed after.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `cwnp-${RUN}`;
const DIR = path.join(process.env.CW_PROJECT_ROOT ?? '/srv/www', NAME); // a test copy names its own project root
const CLAUDE_DIR = path.join(os.homedir(), '.claude', 'projects', DIR.replace(/[^a-zA-Z0-9]/g, '-'));
const MEM = path.join(CLAUDE_DIR, 'memory');
test.setTimeout(240_000);

let tmuxName = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test('New project: sections and preview, then folder, git, CLAUDE.md, memory and a session; Rules & memory edits them', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByTestId('new-project').click();
  const dlg = page.getByRole('dialog', { name: 'New project' });
  await expect(dlg.getByTestId('claude-md-preview')).toBeVisible({ timeout: 15_000 });
  // What the server offers: the main CLAUDE.md's sections as they are now (the test ticks the first and leaves the second),
  // the rules index's pointer block it adds (null: none, as on a test copy), and whether a project this run makes would
  // start the index's refresh, which it must not (the run's logins are no sign-in's, helpers.ts mintSessionId).
  const tpl = await page.evaluate(async () => (await (await fetch('/api/projects/template')).json()) as {
    sections: Array<{ id: string; title: string }>; pointer: string | null; indexRefresh: boolean;
  });
  expect(tpl.indexRefresh, 'a project made by a test run must not start the rules index refresh').toBe(false);
  expect(tpl.sections.length, 'the main CLAUDE.md has a section to tick').toBeGreaterThan(0);
  const [first] = tpl.sections;
  // No section is ticked or locked on its own; one is off until ticked.
  await expect(dlg.locator('input[data-testid^="section-"]:disabled')).toHaveCount(0);
  const pick = dlg.locator(`[data-testid="section-${first.id}"]`);
  await expect(pick).not.toBeChecked();
  await dlg.getByLabel('Folder name').fill(NAME);
  await pick.check();
  await dlg.getByLabel('Project notes').fill(`Throwaway e2e project ${RUN}.`);
  await dlg.getByRole('button', { name: 'Add a memory entry' }).click();
  await dlg.getByLabel('Memory 1 title').fill('Test memory');
  await dlg.getByLabel('Memory 1 text').fill(`Remember ${RUN}.`);
  const preview = dlg.getByTestId('claude-md-preview');
  await expect(preview).toContainText(`# ${NAME}`);
  await expect(preview).toContainText(`## ${first.title}`);
  for (const s of tpl.sections.slice(1)) await expect(preview).not.toContainText(`## ${s.title}`);
  await expect(preview).toContainText(`## Project notes\n\nThrowaway e2e project ${RUN}.`);
  if (tpl.pointer) await expect(preview).toContainText(tpl.pointer);
  await dlg.getByRole('radio', { name: 'Haiku' }).check();
  await dlg.getByRole('radio', { name: 'Ask me first' }).check();
  const snap = dlg.getByRole('checkbox', { name: /Take a snapshot at start/ }); // home only
  if (await snap.count()) await snap.uncheck();
  await dlg.screenshot({ path: shot('v2-new-project-dialog.png') });
  await dlg.getByRole('button', { name: 'Create and start' }).click();
  await expect(dlg).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('[data-dock-id][data-view="conversation"]')).toBeVisible({ timeout: 20_000 });

  // On disk: CLAUDE.md as previewed, git with the first commit, memory with just the entry.
  const md = fs.readFileSync(path.join(DIR, 'CLAUDE.md'), 'utf8');
  // The pointer block (when the server adds one) right under the title; nothing is copied on its own, so the ticked section
  // comes next.
  expect(md.startsWith(`# ${NAME}\n\n${tpl.pointer ? `${tpl.pointer}\n\n` : ''}## ${first.title}`)).toBe(true);
  for (const s of tpl.sections.slice(1)) expect(md).not.toContain(`## ${s.title}`);
  expect(execFileSync('git', ['log', '--format=%s'], { cwd: DIR, encoding: 'utf8' }).trim()).toBe('New project: CLAUDE.md');
  const index = fs.readFileSync(path.join(MEM, 'MEMORY.md'), 'utf8');
  expect(index).not.toMatch(/hard-rule/);
  expect(index).toContain('[Test memory](test-memory.md)');
  const live = await page.evaluate(async (dir) => ((await (await fetch('/api/sessions')).json()).sessions as Array<{ cwd: string; tmux?: string }>).find((s) => s.cwd === dir && s.tmux) ?? null, DIR);
  expect(live).not.toBeNull();
  tmuxName = live!.tmux!;

  // Rules & memory: append to CLAUDE.md and save; add a memory entry.
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Rules & memory' }).click();
  const rm = page.getByTestId('rules-memory');
  await expect(rm.getByTestId('claude-md-text')).toHaveValue(/## Project notes/, { timeout: 15_000 });
  await expect(rm.getByTestId('memory-entry')).toHaveCount(1);
  const box = rm.getByTestId('claude-md-text');
  await box.fill(`${await box.inputValue()}\nAdded from the window ${RUN}.\n`);
  await rm.getByTestId('claude-md-save').click();
  await expect(rm.getByText(/CLAUDE.md saved/)).toBeVisible();
  expect(fs.readFileSync(path.join(DIR, 'CLAUDE.md'), 'utf8')).toContain(`Added from the window ${RUN}.`);
  await rm.getByRole('button', { name: 'Add a memory entry' }).click();
  await rm.getByLabel('Memory 1 title').fill('Second memory');
  await rm.getByLabel('Memory 1 text').fill('Added later.');
  await rm.getByTestId('memory-save').click();
  await expect(rm.getByTestId('memory-entry')).toHaveCount(2);
  expect(fs.readFileSync(path.join(MEM, 'MEMORY.md'), 'utf8')).toContain('[Second memory](second-memory.md)');
  await rm.screenshot({ path: shot('v2-rules-memory.png') });
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await apiPost(page, '/api/layouts', { folder: DIR, layout: null }, 'PUT').catch(() => undefined);
  await page.context().close();
  // Only what this test made: its folder and Claude Code's folder for it (memory and transcripts).
  if (NAME.startsWith('cwnp-')) { fs.rmSync(DIR, { recursive: true, force: true }); fs.rmSync(CLAUDE_DIR, { recursive: true, force: true }); }
});
