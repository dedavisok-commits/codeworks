import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { RUN, TEST_PROJECT, ghost, ghostOver, newPage, startSession, endSession, openWorksheet, win, head, marked, type TestSession } from './marks-kit';

// Marked-up pictures of the Changes window for its Help walkthrough (web/src/help/topics/changes.md). Against the live service, in a haiku session
// of its own in the test project. The test project is no git repository, so (as v2-files-preview does) a throwaway one is
// made for the run and taken away again; a .gitignore that lets only the demo folder through keeps the project's other
// folders out of the list. If the project is a repository already, nothing is touched and the test skips. Every picture is
// a crop of the Changes window; each badge is the number of the walkthrough step it shows.
const NAME = `marks changes ${RUN}`;
const GIT_DIR = path.join(TEST_PROJECT, '.git');
const IGNORE = path.join(TEST_PROJECT, '.gitignore');
const DEMO = 'marks-changes';
const DEMO_DIR = path.join(TEST_PROJECT, DEMO);
const git = (...a: string[]) => execFileSync('git', ['-C', TEST_PROJECT, '-c', 'user.name=Sam (demo)', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { encoding: 'utf8' });
const put = (f: string, text: string) => fs.writeFileSync(path.join(DEMO_DIR, f), text);
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;
let made = false;

test.afterAll(async ({ browser }) => {
  await endSession(browser, s);
  if (made) { fs.rmSync(GIT_DIR, { recursive: true, force: true }); fs.rmSync(IGNORE, { force: true }); fs.rmSync(DEMO_DIR, { recursive: true, force: true }); }
});

test('setup: a throwaway repository and a haiku session', async ({ browser }) => {
  test.skip(fs.existsSync(GIT_DIR) || fs.existsSync(IGNORE), `${TEST_PROJECT} is a git repository already: not touched`);
  made = true;
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  fs.writeFileSync(IGNORE, `/*\n!/.gitignore\n!/${DEMO}/\n`);
  put('kept.txt', 'This file does not change.\n');
  put('gone.txt', 'This file will be deleted.\n');
  put('old-name.txt', 'This file will be renamed.\n');
  put('login.php', '<?php\n// The login page\nif ($user = null) {\n    header("Location: /");\n}\n');
  git('init', '-q', '-b', 'main');
  git('add', '.gitignore', DEMO);
  git('commit', '-q', '-m', 'Start the login page');
  put('login.php', '<?php\n// The login page\nif ($user = null) {\n    header("Location: /");\n}\necho "Please sign in";\n');
  git('commit', '-q', '-am', 'Show a sign-in message');
  // What is left uncommitted: a change, a staged new file, a new file git does not know, a deletion, a rename.
  put('login.php', '<?php\n// The login page\nif ($user === null) {\n    header("Location: /");\n}\necho "Please sign in";\necho "Welcome back";\n');
  put('staged.txt', 'Staged for the next commit.\n');
  git('add', path.join(DEMO, 'staged.txt'));
  put('notes.txt', 'Not in git yet.\n');
  fs.rmSync(path.join(DEMO_DIR, 'gone.txt'));
  git('mv', path.join(DEMO, 'old-name.txt'), path.join(DEMO, 'new-name.txt'));
  s = await startSession(browser, NAME);
});

test('the window: the Changes tab and its letters, a diff, Refresh, the Commits tab', async ({ browser }) => {
  test.skip(!made, 'no throwaway repository');
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const ch = win(page, 'changes');
  await ch.getByRole('button', { name: /Refresh/ }).click();
  const tab = ch.getByRole('tab', { name: /^Changes/ });
  await tab.click();
  const row = (f: string) => ch.getByTestId(`change-${DEMO}/${f}`);
  await expect(row('login.php')).toBeVisible({ timeout: 20_000 });
  for (const f of ['staged.txt', 'notes.txt', 'gone.txt']) await expect(row(f)).toBeVisible();
  await expect(ch.locator('.files-row .st')).toHaveCount(5);
  await expect(tab).toContainText('(5)');

  // Walkthrough 1, 2, 4 and 6: the tab with its count, the letters, Refresh and the project box.
  const letters = ch.locator('.files-row .st');
  await marked(page, ch, 'v2-changes-step-list.png', [
    { target: await ghost(page, { ...(await tab.boundingBox())!, width: (await tab.boundingBox())!.width + 8 }, 'g-tab'), n: 1, shape: 'box', at: 'bottom-right', inside: true }, // inside the tab, right of "(5)" (8 px of room for it): outside its top right the badge sits on the branch box
    { target: await ghostOver(page, [letters.first(), letters.last()], 'g-letters'), n: 2, shape: 'box', at: 'top-right' },
    { target: ch.getByRole('button', { name: /Refresh/ }), n: 4, shape: 'box', at: 'bottom-left' },
    { target: ch.getByTestId('project-select'), n: 6, shape: 'box', at: 'bottom-left' },
  ], [head(ch), row('new-name.txt')], 20, 3);

  // Walkthrough 3: a file clicked, its two versions side by side.
  await row('login.php').click();
  const diff = ch.getByTestId('diff-editor');
  await expect(diff.locator('.view-lines').first()).toContainText('$user = null', { timeout: 20_000 });
  await expect(diff.locator('.view-lines').last()).toContainText('Welcome back');
  const d = (await diff.boundingBox())!;
  const half = d.width / 2;
  const before = await ghost(page, { x: d.x, y: d.y, width: half, height: d.height }, 'g-before');
  const after = await ghost(page, { x: d.x + half, y: d.y, width: half, height: d.height }, 'g-after');
  await marked(page, ch, 'v2-changes-step-diff.png', [
    { target: row('login.php'), n: 3, shape: 'box', at: 'top-right' },
    { target: ch.locator('.files-head .muted'), n: 3, shape: 'box', at: 'bottom-right' },
    { target: before, label: 'before', shape: 'box', at: 'bottom-left', inside: true },
    { target: after, label: 'after', shape: 'box', at: 'bottom-right', inside: true },
  ], [head(ch)], 20, 3);

  // Walkthrough 5: the Commits tab, a commit opened to the files it changed.
  await ch.getByRole('tab', { name: 'Commits' }).click();
  const commits = ch.locator('[data-testid^="commit-"]');
  await expect(commits).toHaveCount(2, { timeout: 20_000 });
  await commits.first().click();
  const changed = ch.locator('.files-list .files-row[style*="padding-left: 22px"]').first();
  await expect(changed).toBeVisible();
  await marked(page, ch, 'v2-changes-step-commits.png', [
    { target: ch.getByRole('tab', { name: 'Commits' }), n: 5, shape: 'box', at: 'top-left' },
    { target: commits.first(), n: 5, shape: 'box', at: 'top-right' },
    { target: changed, n: 5, shape: 'box', at: 'bottom-right' },
  ], [head(ch), commits.last()], 20, 3);
  await page.context().close();
});
