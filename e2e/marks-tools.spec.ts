import { test, expect, type Locator, type Page } from '@playwright/test';
import { newPage, resetLayout, startSession, endSession, openWorksheet, addWindow, sizeFloat, marked, RUN } from './marks-kit-b';

// Marked-up pictures of the Tools & connectors window for its Help walkthrough (web/src/help/topics/tools.md), the owner
// Against the live service, in a
// haiku session of its own in the test project. The session does one cheap turn (it reads a file of the test project and
// asks CodeWorks' own bridge for the test project's Waiting On You list, which only reads), so there is something it
// "used". The window lists the connectors, skills and plugins of the signed-in account and the agent services on this
// box, none of which belong in a picture: every picture is taken with the filter box narrowed to one harmless thing
// (a public connector, CodeWorks' own bridge, a built-in skill), and the box's own part is left out of every crop (it
// names the box's services). Every picture is a crop of the Tools & connectors window; each badge is the number
// of the walkthrough step it shows.
const NAME = `tools marks ${RUN}`;
const PROMPT = 'Use the Read tool on demo/index.html. Then call the waiting_on_you_list tool of the codeworks-bridge once. '
  + 'Write no text at all before both are done. Then reply with only the word: done';
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmux = '';
let sessionId = '';

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  try { await resetLayout(page).catch(() => undefined); await endSession(page, tmux); } finally { await page.context().close(); }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  await resetLayout(page);
  const s = await startSession(page, NAME, 'acceptEdits');
  tmux = s.tmux; sessionId = s.sessionId;
  await page.context().close();
});

test('the Tools & connectors pictures', async ({ browser }) => {
  const page: Page = await newPage(browser);
  const conv = await openWorksheet(page, NAME);
  const frame = await addWindow(page, 'Tools & connectors', 'tools');
  await sizeFloat(page, frame, 860, 640, { left: 1350, top: 100 });
  const win = page.getByTestId('tools-view');
  await expect(win).toBeVisible({ timeout: 20_000 });

  // One cheap turn, so the window has a transcript and something that was used.
  await conv.locator('textarea').fill(PROMPT);
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(conv.locator('textarea')).toHaveValue('');
  const refreshBtn = win.getByRole('button', { name: 'Refresh now' });
  const filter = win.getByPlaceholder('Filter connectors, tools, skills, plugins…');
  const bridge = win.locator('[data-testid^="server-"]').filter({ hasText: /codeworks-bridge/ }).first();
  await filter.fill('bridge');
  const used = await expect.poll(async () => {
    await refreshBtn.click().catch(() => undefined);
    return (await bridge.count()) > 0 && /used \d+×/.test(await bridge.innerText());
  }, { timeout: 200_000, intervals: [3000] }).toBe(true).then(() => true, () => false);
  test.skip(!used, 'Claude did not call the bridge tool in time: the tools pictures are left as they were');

  // Walkthrough 2 and 3: connector groups, the dot, "not used" (a public connector, narrowed by the filter).
  await filter.fill('context7');
  const groups = win.locator('[data-testid^="server-"]').filter({ hasText: /context7/i });
  await expect(groups.first()).toBeVisible();
  await page.mouse.move(2600, 1300);
  const head = win.getByText(/connectors|From plugins/).first();
  // Crop: the filter row and the connector groups, stopping before Skills.
  const skills = win.getByText('Skills', { exact: true }).first();
  const dot = groups.first().locator('span[title]').first();
  await marked(page, frame, 'v2-tools-step-groups.png', [
    { target: head, n: 2, shape: 'box', at: 'top-left' },
    { target: dot, n: 2, shape: 'box', at: 'bottom-left' },
    { target: groups.first().getByText(/not used|used \d+×/), n: 3, shape: 'box', at: 'top-right' },
  ], [filter, groups.first(), groups.last()], 6);
  void skills;

  // Walkthrough 3, 4 and 5: used 1×, opened: the tools it gives, the ones used filled; the filter that narrowed the list.
  await filter.fill('bridge');
  if (!(await bridge.getAttribute('aria-expanded') === 'true')) await bridge.click();
  await expect(bridge).toHaveAttribute('aria-expanded', 'true');
  const usedText = bridge.getByText(/used \d+×/);
  const usedChip = win.locator('.fui-Badge', { hasText: /waiting_on_you_list ×\d+/ }).first();
  await expect(usedChip).toBeVisible();
  await page.mouse.move(2600, 1300);
  await marked(page, frame, 'v2-tools-step-open.png', [
    { target: filter, n: 5, shape: 'box', at: 'top-right' },
    { target: usedText, n: 3, shape: 'box', at: 'top-right' },
    { target: usedChip, n: 4, shape: 'box', at: 'bottom-left' },
    { target: bridge.locator('svg').first(), n: 4, shape: 'box', at: 'bottom-left' },
  ], [filter, bridge, usedChip, win.getByText('Skills', { exact: true }).first()], 8);

  // Walkthrough 6: skills, narrowed to a built-in one; 7: the built-in tools it used.
  await filter.fill('simplify');
  await page.mouse.move(2600, 1300);
  const skillsHead = win.getByText('Skills', { exact: true }).first();
  const skillChip = win.locator('.fui-Badge', { hasText: /^simplify/ }).first();
  await expect(skillChip).toBeVisible();
  const builtin = win.getByText('Built-in tools used', { exact: true }).first();
  const readChip = win.locator('.fui-Badge', { hasText: /^Read ×/ }).first();
  await filter.fill('');
  await filter.fill('simplify');
  await marked(page, frame, 'v2-tools-step-skills.png', [
    { target: skillsHead, n: 6, shape: 'box', at: 'top-left' },
    { target: skillChip, n: 6, shape: 'box', at: 'bottom-left' },
  ], [filter, skillsHead, skillChip], 6);
  void builtin; void readChip;

  // Walkthrough 9: the refresh button.
  await marked(page, frame, 'v2-tools-step-refresh.png', [
    { target: refreshBtn, n: 9, shape: 'box', at: 'bottom-left' },
    { target: filter, n: 5, shape: 'box', at: 'top-left' },
  ], [filter, refreshBtn], 6);
  void (null as unknown as Locator); void sessionId;
  await page.context().close();
});
