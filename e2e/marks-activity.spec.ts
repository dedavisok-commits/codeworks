import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { RUN, TEST_PROJECT, newPage, startSession, endSession, openWorksheet, win, head, marked, local, ghostOver, type TestSession } from './marks-kit';
import { TMUX_SOCKET } from './helpers';

// Marked-up pictures of the Activity window for its Help walkthrough (web/src/help/topics/activity.md), the owner
// Against the live service, in a
// haiku session of its own in the test project. The steps are reported the way Claude Code's hooks do (POST /api/hooks
// with the session's own key), so the rows do not depend on what Claude chooses to do. Pictures are crops of the Activity window
// of the test session only: the window starts on this session and its Clear filters button is never pressed (it would
// list every session's steps). Each badge is the number of the walkthrough step it shows.
const NAME = `marks activity ${RUN}`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;

test.afterAll(async ({ browser }) => { await endSession(browser, s); });

test('setup: a haiku session in the test project', async ({ browser }) => {
  s = await startSession(browser, NAME);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
});

test('the window: rows, a command and an edit opened, the filters, Pause', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const hook = (b: Record<string, unknown>) => local('/api/hooks', { session_id: s!.sessionId, cwd: TEST_PROJECT, ...b }, s!.tmux);
  const step = async (id: string, tool: string, input: Record<string, unknown>, response: unknown, ms: number, fail?: string) => {
    await hook({ hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id: id, tool_input: input });
    if (fail) await hook({ hook_event_name: 'PostToolUseFailure', tool_name: tool, tool_use_id: id, tool_input: input, error: fail });
    else await hook({ hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id: id, tool_input: input, tool_response: response, duration_ms: ms });
  };
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Fix the login bug and run the unit tests' });
  await step(`t1${RUN}`, 'Read', { file_path: `${TEST_PROJECT}/login.php` }, { ok: true }, 12);
  await step(`t2${RUN}`, 'Edit', { file_path: `${TEST_PROJECT}/login.php`, old_string: "if ($user = null) {", new_string: "if ($user === null) {" }, 'The file has been updated.', 41);
  await step(`t3${RUN}`, 'Bash', { command: 'php tests/run.php', description: 'Run the unit tests' }, { stdout: 'login: ok\nlogout: ok\n2 tests, 0 failures\n', stderr: '' }, 1959);
  await step(`t4${RUN}`, 'Bash', { command: 'npm run build', description: 'Build the site' }, null, 0, 'npm run build exited with code 1');
  await hook({ hook_event_name: 'Stop' });

  const act = win(page, 'activity');
  const row = (text: string) => act.locator('.frow', { hasText: text }).first();
  await expect(row('Running: Run the unit tests')).toBeVisible({ timeout: 20_000 });
  await expect(row('Running: Build the site')).toBeVisible();
  const line = (text: string) => row(text).locator('.line');

  // Walkthrough 2: each row's icon, time, session name, one-line summary and run time.
  const cmd = line('Running: Run the unit tests');
  await expect(cmd.locator('.dur')).toHaveText('1959ms', { timeout: 20_000 });
  await marked(page, act, 'v2-activity-step-rows.png', [
    { target: cmd, n: 2, label: 'icon · time · session · what it did · how long it took', shape: 'box', at: 'top-right' },
    { target: line('Running: Build the site'), n: 2, label: 'red: it failed', shape: 'box', at: 'bottom-right' },
  ], [head(act), line('Prompt: Fix the login bug'), line('Finished responding')], 20, 3);

  // Walkthrough 3: a command opened (its command and its output), then an edit (the lines taken out and put in).
  const cmdRow = row('Running: Run the unit tests');
  await line('Running: Run the unit tests').click();
  await expect(cmdRow.getByText('Output (stdout)')).toBeVisible();
  await cmdRow.locator('.detail').scrollIntoViewIfNeeded();
  await marked(page, act, 'v2-activity-step-open.png', [
    { target: line('Running: Run the unit tests'), n: 3, label: 'click a row to open it', shape: 'box', at: 'top-right' },
    { target: cmdRow.locator('.detail'), n: 3, label: 'Command, then Output', shape: 'box', at: 'bottom-right', inside: true },
  ], [head(act)], 20, 3);
  await line('Running: Run the unit tests').click();
  const editRow = row('Editing login.php');
  await line('Editing login.php').click();
  await expect(editRow.getByText(/Change: .*login\.php/)).toBeVisible();
  await editRow.locator('.detail').scrollIntoViewIfNeeded();
  await marked(page, act, 'v2-activity-step-edit.png', [
    { target: line('Editing login.php'), n: 3, shape: 'box', at: 'top-right' },
    { target: editRow.locator('.detail'), n: 3, label: 'Change: red taken out, green put in', shape: 'box', at: 'bottom-right', inside: true },
  ], [head(act)], 20, 3);
  await line('Editing login.php').click();

  // Walkthrough 4: the filters; only the tool is picked here (the session filter stays on this session).
  const toolSel = act.getByLabel('Filter by tool');
  await toolSel.selectOption('Bash');
  await expect(act.locator('.frow')).toHaveCount(2);
  await marked(page, act, 'v2-activity-step-filters.png', [
    { target: act.getByLabel('Filter by agent'), n: 4, shape: 'box', at: 'top-right' },
    { target: toolSel, n: 4, label: 'here: Bash only', shape: 'box', at: 'top-right' },
    { target: act.getByLabel('Search activity'), n: 4, shape: 'box', at: 'top-right' },
    { target: act.getByRole('button', { name: 'Clear filters' }), n: 4, shape: 'box', at: 'bottom-right' },
  ], [head(act), act.locator('.frow').first(), act.locator('.frow').last()], 20, 3);
  await toolSel.selectOption('');

  // Walkthrough 5: Pause freezes the list; what arrives meanwhile is counted on the button and on the pill at the bottom.
  const pause = act.getByRole('button', { name: /Pause/ });
  await pause.click();
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Now add a logout page' });
  await hook({ hook_event_name: 'Stop' });
  const resume = act.getByRole('button', { name: /Resume \(\d+ new\)/ });
  await expect(resume).toBeVisible({ timeout: 20_000 });
  const pill = act.getByRole('button', { name: /\d+ new — jump to latest/ });
  await expect(pill).toBeVisible();
  await marked(page, act, 'v2-activity-step-pause.png', [
    { target: resume, n: 5, shape: 'box', at: 'top-right' },
    { target: pill, n: 5, shape: 'box', at: 'top-left' },
  ], [head(act)], 20, 3);
  await resume.click();
  await page.context().close();
});
