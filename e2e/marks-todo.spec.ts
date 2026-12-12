import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { shot, hideForShot, TMUX_SOCKET } from './helpers';
import { RUN, TEST_PROJECT, ghostOver, newPage, startSession, endSession, openWorksheet, win, head, marked, local, statusOf, type TestSession } from './marks-kit';

// Marked-up pictures of the To-do & plan window for its Help walkthrough (web/src/help/topics/todo.md). Against the live service, in a haiku session
// of its own in the test project. The step checklist is written by this spec, as Claude writes its own
// (.codeworks/task-<first 8 of the session id>.md), and the session is made to look busy with a prompt hook, so the
// picture does not depend on what Claude does. The whole plan is a docs/PLAN.md written for the run and taken away again.
// Every picture is a crop of the To-do & plan window; each badge is the number of the walkthrough step it shows.
const NAME = `marks todo ${RUN}`;
const PLAN = path.join(TEST_PROJECT, 'docs', 'PLAN.md');
const CHECKLIST = [
  '- [x] Read the brief',
  '  - When: first',
  '  - How: Claude reads brief.md',
  '  - Who: Claude',
  '  - ETA: 2 min',
  '- [ ] Write the login page',
  '  - When: right now, after step 1',
  '  - How: a PHP file, login.php, with a form; tried through the test site',
  '  - Who: Claude, with a Haiku helper writing the styles',
  '  - ETA: 10 min',
  '- [ ] Check it in the browser',
  '  - ETA: 5 min',
  '- [ ] Try it on the phone',
  '  - Who: the owner',
  '  - ETA: 5 min',
  '',
].join('\n');
const PLAN_MD = [
  '# Login page', '', '## Build', '- [x] Set up the project', '- [ ] Write the login page', '- [ ] Add the payment form', '',
  '## Ship', '- [ ] Try it on the phone', '  - Who: the owner', '- [ ] Write the release notes', '',
].join('\n');
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;
let hadPlan = false;

test.afterAll(async ({ browser }) => {
  await endSession(browser, s);
  if (!hadPlan) fs.rmSync(PLAN, { force: true });
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  hadPlan = fs.existsSync(PLAN);
  expect(hadPlan, `${PLAN} is somebody else's: not touched`).toBe(false);
  s = await startSession(browser, NAME);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
});

test('the window: the Current task meter, the steps, one opened, the Whole plan, the tokens', async ({ browser }) => {
  const page = await newPage(browser);
  fs.mkdirSync(path.dirname(PLAN), { recursive: true });
  fs.writeFileSync(PLAN, PLAN_MD);
  fs.writeFileSync(path.join(TEST_PROJECT, '.codeworks', `task-${s!.sessionId.slice(0, 8)}.md`), CHECKLIST);
  await local('/api/hooks', { hook_event_name: 'UserPromptSubmit', session_id: s!.sessionId, cwd: TEST_PROJECT, prompt: 'Build the login page' }, s!.tmux); // the session is working
  await openWorksheet(page, NAME);
  const td = win(page, 'todo');
  const steps = td.getByTestId('todo-step');
  await expect(steps).toHaveCount(4, { timeout: 30_000 });
  // Busy: the prompt again until the session shows as working, and step 2 as running.
  await expect.poll(async () => {
    await local('/api/hooks', { hook_event_name: 'UserPromptSubmit', session_id: s!.sessionId, cwd: TEST_PROJECT, prompt: 'Build the login page' }, s!.tmux);
    return (await statusOf(page, s!.sessionId)) === 'working' && /running/.test(await steps.nth(1).getByTestId('todo-step-chip').textContent() ?? '');
  }, { timeout: 30_000, intervals: [1500] }).toBe(true);
  await expect(td.getByTestId('todo-plan-section').first()).toBeVisible({ timeout: 60_000 }); // the project scan has found docs/PLAN.md
  const meter = (title: string) => td.getByText(title, { exact: true }).first().locator('xpath=../..');
  const body = td.getByTestId('todo-plan');
  // Claude's track record is made from the owner's real sessions in every project (its steps' texts show under "show all"), so
  // nothing that comes from it is in a picture: the two lines about it are hidden, and so is the ETA line of an opened step,
  // which says "at Claude's track record: …". The windows' walkthrough step 3 (the track record) gets no picture.
  // (taken out of the layout, not just made invisible: a hidden line leaves an empty gap in the picture)
  for (const id of ['todo-track-eta', 'todo-track']) await td.getByTestId(id).evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).style.display = 'none'; if (e.getAttribute('data-testid') === 'todo-track' && e.parentElement) e.parentElement.style.display = 'none'; })); // the track record's own wrapper too: it would keep a gap

  // Walkthrough 2 and 4: the Current task meter with its source line, and the steps.
  await marked(page, td, 'v2-todo-step-meter.png', [
    { target: meter('Current task'), n: 2, shape: 'box', at: 'top-right' },
    { target: td.getByTestId('todo-source'), n: 2, shape: 'box', at: 'top-right' },
    { target: await ghostOver(page, [steps.first(), steps.last()], 'g-steps'), n: 4, shape: 'box', at: 'bottom-right' },
  ], [head(td), td.getByTestId('todo-help')], 20, 4);

  // Walkthrough 5: a step opened to its When, How, Who and ETA.
  await steps.nth(1).click();
  const detail = td.getByTestId('todo-step-detail');
  await expect(detail).toHaveCount(1);
  // The ETA line shows, with the clause about Claude's track record cut out of its text (see the overview picture below).
  await detail.getByTestId('todo-detail-eta').evaluate((el) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) n.nodeValue = (n.nodeValue ?? '').replace(/ · at Claude's track record: about [^·]*·/, ' ·');
  });
  await expect(detail.getByTestId('todo-detail-eta')).not.toContainText('track record');
  await marked(page, td, 'v2-todo-step-open.png', [
    { target: steps.nth(1), n: 5, shape: 'box', at: 'bottom-left' }, // its top right would cover step 1's "done"
    { target: detail, n: 5, label: 'When, How, Who and ETA', shape: 'box', at: 'top-right', inside: true },
  ], [head(td), steps.first(), steps.last()], 20, 4);

  // The overview picture (v2-todo-details.png): the whole window with step 2 open and its ETA line showing, as the
  // Help page's caption says. Nothing that comes from Claude's track record (made from the owner's real sessions) is in it:
  // its two lines are taken out of the layout, and the clause about it is cut from the ETA line's text.
  await td.evaluate((w) => w.scrollTo?.(0, 0));
  await td.getByTestId('todo-step-detail').evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
  for (const id of ['todo-track-eta', 'todo-track']) await td.getByTestId(id).evaluateAll((els) => els.forEach((e) => { (e as HTMLElement).style.display = 'none'; if (e.getAttribute('data-testid') === 'todo-track' && e.parentElement) e.parentElement.style.display = 'none'; })); // the track record's own wrapper too: it would keep a gap
  await detail.getByTestId('todo-detail-eta').evaluate((el) => {
    el.style.visibility = '';
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) n.nodeValue = (n.nodeValue ?? '').replace(/ · at Claude's track record: about [^·]*·/, ' ·');
  });
  await expect(detail.getByTestId('todo-detail-eta')).toContainText('Estimated 10 min');
  await expect(detail.getByTestId('todo-detail-eta')).not.toContainText('track record');
  await td.screenshot({ path: shot('v2-todo-details.png') });
  await steps.nth(1).click();

  // Walkthrough 6 and 7: the Whole plan and the tokens used, further down (the window scrolls).
  await body.getByText('Whole plan', { exact: true }).scrollIntoViewIfNeeded();
  const tokens = td.getByTestId('token-summary');
  await tokens.scrollIntoViewIfNeeded();
  await expect(tokens).toBeVisible({ timeout: 20_000 });
  // The numbers are live totals of this box's sessions: hidden for the picture (layout kept), the labels stay.
  await hideForShot(tokens.locator(':scope > div > span:nth-child(2)'));
  await hideForShot(tokens.locator(':scope > span').last());
  const plan = meter('Whole plan');
  await plan.scrollIntoViewIfNeeded();
  const open = td.getByTestId('todo-plan-item').last();
  await marked(page, td, 'v2-todo-step-plan.png', [
    { target: await ghostOver(page, [plan, td.getByTestId('todo-plan-section').last(), open], 'g-plan'), n: 6, shape: 'box', at: 'top-right' },
    { target: tokens, n: 7, shape: 'box', at: 'top-right' },
  ], [head(td)], 20, 4);
  await local('/api/hooks', { hook_event_name: 'Stop', session_id: s!.sessionId, cwd: TEST_PROJECT }, s!.tmux);
  await page.context().close();
});
