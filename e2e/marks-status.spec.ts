import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { apiPost, TMUX_SOCKET } from './helpers';
import { RUN, TEST_PROJECT, newPage, startSession, endSession, openWorksheet, win, marked, local, ghost, ghostOver, type TestSession } from './marks-kit';

// Marked-up pictures of the Status & helpers window for its Help walkthrough (web/src/help/topics/status.md), the owner
// Against the live service, in a
// haiku session of its own in the test project. One cheap real turn gives the Context line a reading; the helper and the
// failed step are reported the way Claude Code's hooks do (POST /api/hooks with the session's own key), so the picture does not
// depend on what Claude chooses to do. Every picture is a crop of the Status window only; each badge is the number of the
// walkthrough step it shows.
const NAME = `marks status ${RUN}`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;

test.afterAll(async ({ browser }) => { await endSession(browser, s); });

test('setup: a haiku session in the test project', async ({ browser }) => {
  s = await startSession(browser, NAME);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
  const page = await newPage(browser);
  const sent = await apiPost(page, `/api/sessions/${s.tmux}/input`, { text: 'Reply with only the word: ok', submit: true });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  await page.context().close();
});

test('the window: state, doing, model and mode, context, heard; then a helper and a failed step', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const st = win(page, 'status');
  const ctx = st.getByTestId('status-context');
  await expect(ctx).not.toContainText('not measured', { timeout: 90_000 });
  await expect(st.getByText('Idle', { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(st.getByTestId('heard-line')).toContainText(/hooks heard/, { timeout: 30_000 });
  const value = (label: string) => st.getByText(label, { exact: true }).first().locator('xpath=following-sibling::span[1]');

  // Walkthrough 1 to 4 and 6: State, Doing, Model and Mode, Context with its bar, Heard. Each value's cell runs to the
  // window's right edge, so the boxes and their badges sit at the right-hand end, clear of the words.
  // The badges sit inside each box at its right-hand end (the cells are as wide as the window and empty there), so each
  // one is beside its own row and not between two rows. 4 is the Context row and, below, its colour bar; 6 is Heard.
  // The Context and Heard rows are shorter than a badge, so their boxes are drawn the height of the row pitch (centred on the text)
  // and the badge, which sits at the box's lower right, comes level with the row's own text and not between two rows.
  const tall = async (loc: ReturnType<typeof st.getByTestId>, id: string) => {
    const b = (await loc.boundingBox())!;
    const t = await loc.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const q = r.getBoundingClientRect(); return { y: q.y, height: q.height }; });
    const mid = t.y + t.height / 2;
    return ghost(page, { x: b.x, y: mid - 12, width: b.width, height: 24 }, id);
  };
  await marked(page, st, 'v2-status-step-parts.png', [
    { target: value('State'), n: 1, shape: 'box', at: 'bottom-right', inside: true },
    { target: st.getByTestId('status-line'), n: 2, shape: 'box', at: 'bottom-right', inside: true },
    { target: await ghostOver(page, [value('Model'), value('Mode')], 'g-model'), n: 3, shape: 'box', at: 'bottom-right', inside: true },
    { target: await tall(ctx, 'g-ctx'), n: 4, shape: 'box', at: 'bottom-right', inside: true },
    { target: st.getByTestId('status-context-bar'), n: 4, shape: 'box', at: 'bottom-right' },
    { target: await tall(st.getByTestId('heard-line'), 'g-heard'), n: 6, shape: 'box', at: 'bottom-right', inside: true },
  ], [st.getByText('Helpers running', { exact: false })], 20, 3);

  // A helper and a failed step, reported as Claude Code's hooks do.
  const sid = s!.sessionId;
  const hook = (b: Record<string, unknown>) => local('/api/hooks', { session_id: sid, cwd: TEST_PROJECT, ...b }, s!.tmux);
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Count the lines in PLAN.md and run the tests' });
  await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: `toolu_${RUN}`, tool_input: { subagent_type: 'Explore', description: 'Count lines in PLAN.md', prompt: 'Count the lines.' } });
  await hook({ hook_event_name: 'SubagentStart', agent_id: `ag${RUN}`, agent_type: 'Explore' });
  await hook({ hook_event_name: 'PreToolUse', agent_id: `ag${RUN}`, agent_type: 'Explore', tool_name: 'Read', tool_input: { file_path: `${TEST_PROJECT}/PLAN.md` } });
  await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'npm test exited with code 1: 2 tests failed' });
  const helper = st.getByTestId('helper-row').first();
  await expect(helper).toContainText('Count lines in PLAN.md', { timeout: 20_000 });
  const lastError = st.getByText('Last error', { exact: true });
  await expect(lastError).toBeVisible({ timeout: 20_000 });
  const msg = lastError.locator('xpath=following-sibling::*[1]');
  const heading = st.getByText('Helpers running', { exact: false }).first();
  await marked(page, st, 'v2-status-step-helpers.png', [
    { target: await ghostOver(page, [heading, helper], 'g-helpers'), n: 5, shape: 'box', at: 'top-right' },
    { target: await ghostOver(page, [lastError, msg], 'g-error'), n: 7, shape: 'box', at: 'top-right' },
  ], [msg], 20, 5);
  await hook({ hook_event_name: 'SubagentStop', agent_id: `ag${RUN}`, agent_type: 'Explore' });
  await hook({ hook_event_name: 'Stop' });
  await page.context().close();
});
