import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { RUN, TEST_PROJECT, ghostOver, newPage, startSession, endSession, openWorksheet, win, head, marked, local, statusOf, type TestSession } from './marks-kit';
import { TMUX_SOCKET } from './helpers';

// Marked-up pictures of the Files window for its Help walkthrough (web/src/help/topics/files.md). Against the live service, in a haiku session
// of its own in the test project, on a demo folder made for the run (marks-files/) and taken away again. "Claude is working
// on this file" is made the way Claude Code's hooks would (a prompt, then an Edit of that file: POST /api/hooks with the session's own
// key), and the save conflict by changing the file on disk while it is open for editing. Every picture is a crop of one
// window of the test project; each badge is the number of the walkthrough step it shows.
const NAME = `marks files ${RUN}`;
const DEMO = 'marks-files';
const DEMO_DIR = path.join(TEST_PROJECT, DEMO);
const FILE = 'login.php';
const REL = `${DEMO}/${FILE}`;
const ABS = path.join(DEMO_DIR, FILE);
const TEXT = '<?php\n// The login page\nif ($user === null) {\n    header("Location: /");\n}\necho "Please sign in";\n';
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });
let s: TestSession | null = null;

test.afterAll(async ({ browser }) => {
  await endSession(browser, s);
  fs.rmSync(DEMO_DIR, { recursive: true, force: true });
});

test('setup: a demo folder and a haiku session', async ({ browser }) => {
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  fs.writeFileSync(ABS, TEXT);
  fs.writeFileSync(path.join(DEMO_DIR, 'style.css'), 'body { font-family: sans-serif; }\n');
  fs.writeFileSync(path.join(DEMO_DIR, 'README.md'), '# The login demo\n\nA page that asks you to sign in.\n');
  s = await startSession(browser, NAME);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/);
});

test('the window: the folder list, a file read-only, Edit and Save, the Claude warning, a save conflict', async ({ browser }) => {
  const page = await newPage(browser);
  await openWorksheet(page, NAME);
  const fw = win(page, 'files');
  await expect(fw.getByTestId('project-select')).toHaveValue(TEST_PROJECT);
  const dir = fw.getByTestId(`dir-${DEMO}`);
  await expect(dir).toBeVisible({ timeout: 20_000 });
  await dir.click();
  const file = fw.getByTestId(`file-${REL}`);
  await expect(file).toBeVisible();
  await file.click();
  const editor = fw.getByTestId('editor');
  await expect(editor.locator('.view-lines')).toContainText('The login page', { timeout: 20_000 });
  const title = fw.locator('.files-head b');
  const editBtn = fw.getByTestId('edit-toggle');

  // Walkthrough 1, 2, 7 and 8: the folder list, a folder opened and a file clicked, read-only; Refresh and the project box.
  await marked(page, fw, 'v2-files-step-open.png', [
    { target: fw.getByRole('tab', { name: 'Files' }), n: 1, shape: 'box', at: 'bottom-right' },
    { target: fw.getByTestId('project-select'), n: 8, shape: 'box', at: 'top-right' },
    { target: fw.getByRole('button', { name: /Refresh/ }), n: 7, shape: 'box', at: 'bottom-left' },
    { target: await ghostOver(page, [dir, file], 'g-tree'), n: 2, shape: 'box', at: 'top-right' },
    { target: await ghostOver(page, [title], 'g-path'), n: 2, shape: 'box', at: 'bottom-left' },
    { target: editBtn, n: 4, shape: 'box', at: 'bottom-right' },
  ], [head(fw)], 20, 3);

  // Walkthrough 4: Edit, a change typed; ● after the name, Save lit up.
  await editBtn.click();
  await expect(editBtn).toHaveText('Stop editing');
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('echo "Welcome back";\n');
  const save = fw.getByTestId('save');
  await expect(save).toBeEnabled();
  await expect(title).toContainText('●');
  await marked(page, fw, 'v2-files-step-edit.png', [
    { target: editBtn, n: 4, shape: 'box', at: 'bottom-right' },
    { target: title, n: 4, label: '● = unsaved changes', shape: 'box', at: 'top-right' },
    { target: save, n: 4, shape: 'box', at: 'bottom-left' },
  ], [head(fw), editor], 20, 3);
  await save.click();
  const saved = fw.getByText(/^Saved /);
  await expect(saved).toBeVisible({ timeout: 20_000 });
  await marked(page, fw, 'v2-files-step-saved.png', [
    { target: saved, n: 4, shape: 'box', at: 'top-right' },
  ], [head(fw), title], 20, 3);
  await fw.locator('.files-banner button', { hasText: '×' }).click();

  // Walkthrough 6: the file changed on disk while it is open for editing: Save stops with a conflict.
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('echo "Goodbye";\n');
  await expect(save).toBeEnabled();
  fs.writeFileSync(ABS, `${TEXT}echo "Changed by someone else";\n`);
  await page.waitForTimeout(1500);
  await save.click();
  const dialog = fw.getByRole('dialog', { name: 'Save conflict' });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  // The dialog covers the middle of the page, outside the Files window: the picture is the dialog alone.
  const modal = dialog.locator('.modal');
  await marked(page, modal, 'v2-files-step-conflict.png', [
    { target: modal.locator('.body'), n: 6, shape: 'box', at: 'top-right', inside: true },
    { target: dialog.getByRole('button', { name: 'Cancel', exact: true }), n: 6, shape: 'box', at: 'bottom-left' },
    { target: dialog.getByRole('button', { name: /Reload from disk/ }), n: 6, shape: 'box', at: 'bottom-left' },
    { target: dialog.getByTestId('overwrite'), n: 6, shape: 'box', at: 'bottom-right' },
  ], [modal], 20, 3);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Walkthrough 5: Claude is working on this file (a prompt, then an Edit of it): Edit shows the yellow bar first.
  page.on('dialog', (d) => void d.accept()); // "Discard unsaved changes?"
  await editBtn.click(); // Stop editing: the unsaved change goes
  await expect(editBtn).toHaveText('Edit', { timeout: 10_000 });
  const hook = (b: Record<string, unknown>) => local('/api/hooks', { session_id: s!.sessionId, cwd: TEST_PROJECT, ...b }, s!.tmux);
  const warning = fw.getByTestId('claude-warning');
  const anyway = warning.getByRole('button', { name: 'Edit anyway' });
  // Edit shows the bar first only while the window sees the session working and Claude's Edit of this file: the prompt and
  // the Edit are reported again each try (a session with no real turn behind it goes back to idle by itself), and an
  // edit mode entered too early is left again.
  await expect.poll(async () => {
    if (await anyway.isVisible()) return true;
    await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Welcome people back on the login page' });
    await hook({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: `e${RUN}${Date.now()}`, tool_input: { file_path: ABS, old_string: 'x', new_string: 'y' } });
    await page.waitForTimeout(800);
    if ((await editBtn.textContent()) !== 'Edit') { await editBtn.click(); await page.waitForTimeout(300); }
    if ((await editBtn.textContent()) === 'Edit') await editBtn.click();
    await page.waitForTimeout(500);
    return anyway.isVisible();
  }, { timeout: 60_000, intervals: [500] }).toBe(true);
  await marked(page, fw, 'v2-files-step-claude.png', [
    { target: warning, n: 5, shape: 'box', at: 'bottom-right' },
  ], [head(fw), title], 20, 3);
  await hook({ hook_event_name: 'Stop' });
  await page.context().close();
});

test('a file path clicked in the Terminal opens in the Files window at that line', async ({ browser }) => {
  // At 2300 x 1300 the page zoom is 1.0, where a click lands on the terminal's cell where it is drawn (v2-terminal-features.spec.ts).
  const page = await newPage(browser, { width: 2300, height: 1300 });
  await openWorksheet(page, NAME);
  const term = win(page, 'terminal');
  const fw = win(page, 'files');
  await term.locator('.xterm-screen').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1000);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${s!.tmux}:`], { encoding: 'utf8' });
  await term.locator('.xterm').click();
  await page.keyboard.type('!');
  await page.waitForTimeout(300);
  await page.keyboard.type(` echo "Fixed the check in ${REL}:3"`);
  await page.keyboard.press('Enter');
  await expect.poll(screen, { timeout: 30_000 }).toContain(`${REL}:3`);
  await expect.poll(async () => { const a = screen(); await page.waitForTimeout(3500); return a === screen() && !/esc to interrupt|thinking/.test(a); }, { timeout: 90_000, intervals: [500] }).toBe(true);
  // The path in the command's output (the newest line that holds it, in the part Claude Code echoes back).
  const box = (await term.locator('.xterm-screen').boundingBox())!;
  const hit = await page.evaluate((needle) => {
    const t = (window as unknown as { __cwTerm: { cols: number; rows: number; buffer: { active: { viewportY: number; getLine(i: number): { translateToString(trim?: boolean): string } | undefined } } } }).__cwTerm;
    const b = t.buffer.active;
    for (let y = t.rows - 1; y >= 0; y--) {
      const line = b.getLine(b.viewportY + y)?.translateToString(true) ?? '';
      const x = line.indexOf(needle);
      if (x >= 0) return { x, y, cols: t.cols, rows: t.rows };
    }
    return null;
  }, `${REL}:3`);
  expect(hit).not.toBeNull();
  const at = { x: box.x + (hit!.x + 8.5) * (box.width / hit!.cols), y: box.y + (hit!.y + 0.5) * (box.height / hit!.rows) };
  await page.mouse.move(at.x - 2, at.y);
  await page.mouse.move(at.x, at.y);
  await page.waitForTimeout(400);
  await page.mouse.click(at.x, at.y);
  const lit = fw.locator('.cw-line-hit').first();
  await expect(lit).toBeVisible({ timeout: 15_000 });
  await expect(fw.locator('.files-head b')).toContainText(REL);
  // The line stays lit for 3 seconds: the picture is taken at once.
  await marked(page, fw, 'v2-files-step-jump.png', [
    { target: lit, n: 3, shape: 'box', at: 'bottom-right' },
    { target: fw.locator('.files-head b'), n: 3, shape: 'box', at: 'top-right' },
  ], [head(fw)], 20, 3);
  await page.context().close();
});
