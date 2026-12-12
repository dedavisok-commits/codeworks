import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { RUN, ghostOver, newPage, startSession, endSession, openWorksheet, addWindow, head, marked, type TestSession } from './marks-kit';
import { TMUX_SOCKET } from './helpers';

// Marked-up pictures of the Up next window for its Help walkthrough (web/src/help/topics/upnext.md). Against the live service, in a haiku
// session of its own in the test project. One cheap job really goes (it makes the Show sent list); the jobs for the
// list picture are set to go at a set time, so nothing else is typed into the session. Every picture is a crop of one
// window of the test project; each badge is the number of the walkthrough step it shows.
const NAME = `marks up next ${RUN}`;
const FIRST = 'Reply with only the word: ok';
const LATER = 'Run the unit tests and tell me what failed';
const AFTER = 'Update the README with what changed';
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;

test.afterAll(async ({ browser }) => { await endSession(browser, s); });

test('setup: a haiku session in the test project', async ({ browser }) => {
  s = await startSession(browser, NAME);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
});

test('the window: the box and Goes, a set time, a job that goes, the list and the line above it', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const up = await addWindow(page, 'Up next', 'upnext');
  const box = up.getByRole('textbox', { name: 'The job' });
  const goes = up.getByLabel('When it goes');
  const goesRow = up.getByText('Goes', { exact: true }).locator('xpath=..');
  const add = up.getByRole('button', { name: 'Add', exact: true });

  // Walkthrough 1 to 3: the job typed in the box, Goes (as soon as the session is free) and Add.
  await box.fill(FIRST);
  await marked(page, up, 'v2-upnext-step-box.png', [
    { target: box, n: 1, label: 'type the job here', shape: 'box', at: 'bottom-left', inside: true },
    { target: goesRow, n: 2, shape: 'box', at: 'bottom-right' },
    { target: add, n: 3, shape: 'box' },
  ], [head(up)], 20, 3);

  // Walkthrough 2: "at a set time" brings a date and time field.
  await goes.selectOption('time');
  const when = up.getByLabel('Time it goes');
  await expect(when).toBeVisible();
  await marked(page, up, 'v2-upnext-step-time.png', [
    { target: await ghostOver(page, [goesRow, when], 'g-goes'), n: 2, label: 'at a set time: pick when', shape: 'box', at: 'bottom-right' },
  ], [head(up), box], 20, 3);
  await goes.selectOption('free');

  // Walkthrough 3 and 5: Add; once the session is free the job goes, and moves into Show sent.
  await add.click();
  const sentToggle = up.getByRole('button', { name: /(Show|Hide) sent \(1\)/ });
  const got = await expect(sentToggle).toBeVisible({ timeout: 150_000 }).then(() => true, () => false);
  if (!got) console.log(`[up next] the job did not go in time; the line above the list said: ${await up.getByTestId('up-next-hold').textContent().catch(() => '(none)')}`);
  await expect(sentToggle).toBeVisible();
  await sentToggle.click();
  const sent = up.getByTestId('up-next-sent').first();
  await expect(sent).toBeVisible();
  await marked(page, up, 'v2-upnext-step-sent.png', [
    { target: await ghostOver(page, [sentToggle, sent], 'g-sent'), n: 5, label: 'sent: the job moved here', shape: 'box', at: 'top-right' },
  ], [head(up)], 20, 3);
  await sentToggle.click();

  // Walkthrough 3 and 4: two jobs in the list, the first set for later, and the line that says why the next one waits.
  await box.fill(LATER);
  await goes.selectOption('time');
  await add.click();
  const jobs = up.getByTestId('up-next-job');
  await expect(jobs).toHaveCount(1, { timeout: 20_000 });
  await goes.selectOption('free');
  await box.fill(AFTER);
  await add.click();
  await expect(jobs).toHaveCount(2, { timeout: 20_000 });
  const hold = up.getByTestId('up-next-hold');
  await expect(hold).toContainText(/waits until/);
  await marked(page, up, 'v2-upnext-step-list.png', [
    { target: hold, n: 4, label: 'why the next job waits', shape: 'box', at: 'top-right' },
    { target: jobs.nth(0).locator('xpath=./div[1]'), n: 3, label: 'its place, its id and when it was added', shape: 'box', at: 'top-right' },
    { target: jobs.nth(1).locator('xpath=./div[1]'), n: 3, shape: 'box', at: 'top-right' },
  ], [head(up), jobs.nth(1)], 20, 4);
  await page.context().close();
});
