import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { apiPost, shot, TMUX_SOCKET } from './helpers';
import { RUN, TEST_PROJECT, newPage, startSession, endSession, openWorksheet, addWindow, win, head, marked, local, type TestSession } from './marks-kit';

// Marked-up pictures of the Timeline & notes window for its Help walkthrough (web/src/help/topics/timeline.md), the owner
// Against the live service, in a
// haiku session of its own in the test project. The milestones are reported the way Claude Code's hooks do (POST
// /api/hooks with the session's own key), the note is pinned from the window itself, and /cw-note is typed in the Conversation
// window and handled by the session's bridge mod. Every picture is a crop of one window of the test project; each badge is
// the number of the walkthrough step it shows.
const NAME = `marks timeline ${RUN}`;
const NOTE = 'deployed to test';
const SLASH = 'layout approved';
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;

test.afterAll(async ({ browser }) => { await endSession(browser, s); });

test('setup: a haiku session in the test project', async ({ browser }) => {
  s = await startSession(browser, NAME);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
});

test('the window: rows, a pinned note, /cw-note, and the note in full in Activity', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const hook = (b: Record<string, unknown>) => local('/api/hooks', { session_id: s!.sessionId, cwd: TEST_PROJECT, ...b }, s!.tmux);
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Start the payment rework' });
  await hook({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'npm test exited with code 1' });
  await hook({ hook_event_name: 'Stop' });
  const tl = await addWindow(page, 'Timeline & notes', 'timeline');
  const row = (text: string) => tl.getByText(text, { exact: false }).first().locator('xpath=../..');
  await expect(tl.getByText('Prompt: Start the payment rework')).toBeVisible({ timeout: 20_000 });

  // Walkthrough 1: the rows, each with its dot, how long ago and what happened.
  await marked(page, tl, 'v2-timeline-step-rows.png', [
    { target: row('Prompt: Start the payment rework'), n: 1, shape: 'box', at: 'top-right', label: 'dot · how long ago · what happened' },
    { target: row('Bash failed'), n: 1, shape: 'box', at: 'top-right' },
  ], [head(tl)], 20, 3);

  // Walkthrough 2: the note typed in the box, then pinned.
  const box = tl.getByPlaceholder('Pin a note to this session…');
  const pin = tl.getByRole('button', { name: 'Pin', exact: true });
  await box.fill(NOTE);
  await marked(page, tl, 'v2-timeline-step-pin.png', [
    { target: box, n: 2, label: 'type the note, then Enter or Pin', shape: 'box', at: 'top-right', inside: true },
    { target: pin, shape: 'box' },
  ], [head(tl), row('Prompt: Start the payment rework')], 20, 3);
  await pin.click();
  const pinned = row(`Note: ${NOTE}`);
  await expect(pinned).toBeVisible({ timeout: 20_000 });
  await marked(page, tl, 'v2-timeline-step-pinned.png', [
    { target: pinned, n: 2, label: 'the pinned note, at the top, pink dot', shape: 'box', at: 'top-right' },
  ], [head(tl), row('Prompt: Start the payment rework')], 20, 3);

  // Walkthrough 3: /cw-note typed in the Conversation window's message box, sent, pinned by the bridge mod.
  const conv = win(page, 'conversation');
  const msg = conv.locator('textarea');
  await msg.fill(`/cw-note ${SLASH}`);
  await marked(page, conv, 'v2-timeline-step-slash.png', [
    { target: msg, n: 3, label: 'your message: /cw-note and then your note', shape: 'box', at: 'bottom-left', inside: true },
    { target: conv.getByRole('button', { name: 'Send', exact: true }), n: 3 },
  ], [msg], 20, 3);
  await conv.getByRole('button', { name: 'Send', exact: true }).click();
  const slashRow = row(`Note: ${SLASH}`);
  const bridged = await expect(slashRow).toBeVisible({ timeout: 90_000 }).then(() => true, () => false);
  if (!bridged) await apiPost(page, '/api/notes', { text: SLASH, session: s!.sessionId }); // the note itself, if the slash command didn't reach the mod in time
  await expect(slashRow).toBeVisible({ timeout: 20_000 });

  // The intro picture: the whole Timeline & notes window, unmarked (its box, then the milestones, newest first).
  await page.mouse.move(0, 0);
  await tl.screenshot({ path: shot('v2-timeline-window.png') });

  // Walkthrough 4: the long note in full: its row in the Activity window (✍), opened to Details.
  await head(tl).getByRole('button').last().click(); // the floating Timeline window covers the Activity window's top
  await expect(tl).toHaveCount(0);
  const act = win(page, 'activity');
  const noteRow = act.locator('.frow', { hasText: `Note: ${NOTE}` }).first();
  await expect(noteRow).toBeVisible({ timeout: 20_000 });
  await noteRow.locator('.line').click();
  await expect(noteRow.getByText('Details', { exact: true })).toBeVisible();
  await marked(page, act, 'v2-timeline-step-activity.png', [
    { target: noteRow.locator('.line'), n: 4, label: 'the note\'s row (✍): click it', shape: 'box', at: 'top-right' },
    { target: noteRow.locator('.detail'), n: 4, label: 'Details: the whole note', shape: 'box', at: 'bottom-right', inside: true },
  ], [head(act)], 20, 3);
  await page.context().close();
});
