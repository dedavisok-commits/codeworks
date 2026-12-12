import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { login, shot, apiPost, forgetRecent, noSnapshot, CLEAN_COPY } from './helpers';

// New session in any folder, against the real service: New session › Browse… opens the folder browser;
// Quick access › Home, then a throwaway folder in the home folder; dot-folders show only with Show hidden folders; a
// folder that holds keys (.ssh) is locked; a typed path goes there; Use this folder makes it the session's folder,
// which isn't a project. The session starts there and its worksheet opens. Claude Code first asks whether to trust the
// folder, and the Conversation window shows that question with both answers as buttons; the Files window keeps the
// folder's files closed. Last, the test answers "No, exit": Claude Code closes, which ends the session. Everything this
// test made is removed after: the session, its layout, the folder, Claude Code's folder for it, the session's own folder
// CodeWorks keeps outside it, and its line in the recent folders.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const HOME = os.homedir();
const DIR = path.join(HOME, `cwfs-${RUN}`);
const CLAUDE_DIR = path.join(HOME, '.claude', 'projects', DIR.replace(/[^a-zA-Z0-9]/g, '-'));
/** Where the server keeps folder sessions' own folders, for when it didn't say (server/src/config.ts STATE_DIR). */
const STATE_BASE = process.env.CODEWORKS_STATE_DIR
  ?? (process.env.CODEWORKS_DATA_DIR ? `${path.resolve(process.env.CODEWORKS_DATA_DIR)}-state` : path.join(HOME, '.local', 'state', 'codeworks'));
const NAME = `folder check ${RUN}`;
const TRUST_YES = 'Yes, I trust this folder';
const TRUST_NO = 'No, exit';
test.setTimeout(240_000);

let REAL = DIR; // the folder as the server sees it (its real path)
let HOME_REAL = HOME;
let tmuxName = '';
let sessionId = '';
let stateDir = ''; // the session's own folder, as the server reported it (launch.stateDir)

type Live = { id: string; tmux?: string; name?: string; cwd: string; status?: string; needs?: { kind?: string }; launch?: { kind?: string; stateDir?: string } };
type Pane = { name: string; dead: boolean };
/** This test's session as the server lists it (its name is this run's own): the running one, else the latest. */
const findSession = (page: Page) => page.evaluate(async (name) => {
  const r = await (await fetch('/api/sessions')).json() as { sessions: Live[] };
  const mine = r.sessions.filter((s) => s.name === name);
  return mine.find((s) => s.tmux) ?? mine[0] ?? null;
}, NAME);
const findLive = async (page: Page) => { const s = await findSession(page); return s?.tmux ? s : null; };
/** The session and its terminal as the server lists them now. */
const listed = (page: Page) => page.evaluate(async ({ id, tmux }) => {
  const r = await (await fetch('/api/sessions')).json() as { sessions: Live[]; tmux: Pane[] };
  return { session: r.sessions.find((s) => s.id === id) ?? null, pane: r.tmux.find((t) => t.name === tmux) ?? null };
}, { id: sessionId, tmux: tmuxName });
/** What the session's terminal shows now (the same read the Conversation window's answer card uses). */
const screenOf = (page: Page) => page.evaluate(async (t) => ((await (await fetch(`/api/sessions/${t}/screen`)).json()) as { text?: string }).text ?? '', tmuxName);

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

test.beforeAll(() => {
  // alpha and beta are ordinary folders; .hidden shows only with Show hidden folders; beta/.ssh is a keys folder.
  for (const d of ['alpha', '.hidden', 'beta/.ssh']) fs.mkdirSync(path.join(DIR, d), { recursive: true });
  for (const d of ['', 'alpha', '.hidden', 'beta', 'beta/.ssh']) fs.chmodSync(path.join(DIR, d), d.endsWith('.ssh') ? 0o700 : 0o755);
  REAL = fs.realpathSync(DIR);
  HOME_REAL = fs.realpathSync(HOME);
});

test('New session › Browse… picks a folder that is not a project; the session starts there with its project windows closed', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'New session' }).first().click();
  const dlg = page.getByRole('dialog', { name: /new Claude session/i });
  const box = dlg.getByRole('combobox', { name: 'Folder' });
  await expect(dlg.getByRole('combobox').first()).toHaveAttribute('data-testid', 'ns-folder'); // still the first box
  await box.click();
  await page.getByRole('option', { name: 'Browse…' }).click();

  const fb = page.getByRole('dialog', { name: 'Choose a folder' });
  await expect(fb).toBeVisible();
  const row = (p: string) => fb.locator(`[data-testid="fb-row"][data-path="${p}"]`);
  const hidden = fb.getByRole('switch', { name: 'Show hidden folders' });
  await fb.locator(`[data-testid="fb-quick-item"][data-path="${HOME}"]`).click();
  await expect(fb.getByTestId('fb-path')).toHaveValue(HOME_REAL);
  await row(REAL).dblclick();
  await expect(fb.getByTestId('fb-path')).toHaveValue(REAL);
  await expect(fb.getByTestId('fb-kind')).toHaveText('Not a project');

  // Dot-folders only with the switch.
  await expect(fb.getByTestId('fb-row')).toHaveCount(2);
  await expect(row(`${REAL}/.hidden`)).toHaveCount(0);
  await hidden.check();
  await expect(row(`${REAL}/.hidden`)).toHaveAttribute('data-hidden', 'true');
  await hidden.uncheck();
  await expect(row(`${REAL}/.hidden`)).toHaveCount(0);

  // A folder that holds keys: shown with a lock and its reason, never opened or picked.
  await row(`${REAL}/beta`).dblclick();
  await expect(fb.getByTestId('fb-path')).toHaveValue(`${REAL}/beta`);
  await hidden.check();
  const ssh = row(`${REAL}/beta/.ssh`);
  await expect(ssh).toHaveAttribute('data-locked', 'true');
  await expect(ssh).toHaveAttribute('aria-disabled', 'true');
  await ssh.dblclick({ force: true }); // aria-disabled: Playwright would wait for it to be enabled
  await ssh.click({ force: true });
  await expect(fb.getByTestId('fb-path')).toHaveValue(`${REAL}/beta`); // it didn't open
  await expect(fb.getByTestId('fb-selected')).toHaveText(`${REAL}/beta/.ssh`);
  await expect(fb.getByTestId('fb-locked-why')).toContainText(/logins or keys/);
  await expect(fb.getByTestId('fb-pick')).toBeDisabled();
  await hidden.uncheck();

  // A typed path (~ is the home folder) and Enter go there.
  await fb.getByTestId('fb-path').fill(`~/${path.basename(DIR)}`);
  await fb.getByTestId('fb-path').press('Enter');
  await expect(fb.getByTestId('fb-path')).toHaveValue(REAL);
  await expect(fb.getByTestId('fb-selected')).toHaveText(REAL);
  await expect(fb.getByTestId('fb-pick')).toBeEnabled();
  // The tree keeps open every folder on the way to the start folder, whose parents can list every project's folder:
  // close This computer, so the picture shows Quick access and this test's folder only.
  await fb.locator('[role="treeitem"][data-path="/"]').press('ArrowLeft');
  await expect(fb.getByTestId('fb-tree').locator('[role="treeitem"][data-path^="/"]:not([data-path="/"]):not([data-testid="fb-quick-item"])')).toHaveCount(0);
  await fb.screenshot({ path: shot('v2-folder-browser.png') });
  await fb.getByRole('button', { name: 'Use this folder' }).click();
  await expect(fb).toHaveCount(0);

  // Back in New session: the folder is in the box, and it says what that means.
  await expect(box).toContainText(REAL);
  await expect(dlg.getByTestId('ns-folder-kind')).toHaveText(/^Not a project: Claude works here, but Files, Changes, Notepad/);
  await dlg.getByLabel(/^Name/).fill(NAME);
  await dlg.getByRole('radio', { name: /^Haiku/ }).check();
  await dlg.getByRole('radio', { name: 'Ask me first', exact: true }).check();
  const low = dlg.getByRole('radio', { name: 'Low', exact: true });
  if (await low.count()) await low.check();
  await noSnapshot(dlg);
  if (!CLEAN_COPY) await expect(dlg.getByRole('checkbox', { name: /Skip the snapshot/ })).not.toBeChecked();
  await dlg.getByRole('checkbox', { name: /Remote Control/ }).setChecked(false);
  await dlg.getByRole('button', { name: 'Start session' }).click();
  await expect(dlg).toHaveCount(0, { timeout: 30_000 });

  // Its worksheet opens, and the session runs in the folder.
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => findLive(page), { timeout: 20_000 }).not.toBeNull();
  const live = (await findLive(page))!;
  tmuxName = live.tmux!;
  sessionId = live.id;
  stateDir = live.launch?.stateDir ?? '';
  expect(live.cwd).toBe(REAL);
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();

  // Claude Code (2.1.296) first asks whether to trust a folder it hasn't been told to trust ("Quick safety check: Is this
  // a project you created or one you trust?"). The throwaway folder is new, and trust is never saved for the home folder
  // above it, so it asks on every run. The answers have no numbers and the highlighted one (❯) is "No, exit": Enter or
  // Esc there closes Claude Code. CodeWorks shows the question in the Conversation window as a card with one button per
  // answer, and never answers it by itself. The test checks both answers are offered and leaves the question open until
  // the very end, where it clicks "No, exit". It never clicks "Yes": that would save the throwaway folder as trusted in
  // ~/.claude.json, which this test must not touch.
  await expect.poll(async () => (await screenOf(page)).includes(TRUST_YES), {
    timeout: 45_000, message: "Claude Code didn't ask whether to trust the folder (is a folder above it marked as trusted?)",
  }).toBe(true);
  const conv = page.locator('[data-dock-id][data-view="conversation"]');
  const card = conv.getByTestId('approval');
  const choice = (label: string) => card.locator(`[data-testid="approval-choice"][data-label="${label}"]`);
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.getByTestId('approval-choice')).toHaveCount(2);
  await expect(choice(TRUST_YES)).toHaveText(TRUST_YES);
  await expect(choice(TRUST_NO)).toHaveText(TRUST_NO);
  // The server says what the session waits for: the folder-trust question.
  await expect.poll(async () => { const { session } = await listed(page); return `${session?.status} ${session?.needs?.kind}`; }, { timeout: 15_000 }).toBe('needs_input trust');

  // Its project windows stay closed: Files and Changes say so instead of showing another project.
  await expect(page.locator('[data-dock-id][data-view="files"]').getByTestId('not-a-project')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-dock-id][data-view="changes"]').getByTestId('not-a-project')).toBeVisible();
  await expect(page.locator('[data-dock-id][data-view="files"]')).toContainText(REAL);
  // It is a recent folder now (the next New session offers it).
  const recent = await page.evaluate(async () => (await fetch('/api/folders/recent')).json() as Promise<unknown>);
  const paths = (Array.isArray(recent) ? recent : (recent as { recent?: Array<{ path: string }> }).recent ?? []).map((r: { path: string }) => r.path);
  expect(paths).toContain(REAL);
  await conv.screenshot({ path: shot('v2-folder-session.png') });

  // Last: answer the trust question "No, exit". Nothing has answered it meanwhile (it is still on screen). Claude Code
  // closes, and with it the session: its terminal stops, the server no longer counts it as running, and its worksheet
  // stops showing its windows.
  expect(await screenOf(page)).toContain(TRUST_YES);
  // The card's answer is the keys it sends (Approval › answerShown → POST /keys): wait for that request, so a failure
  // says whether CodeWorks didn't send the answer, the server refused it, or Claude Code got it and didn't close.
  const keysPath = `/api/sessions/${encodeURIComponent(tmuxName)}/keys`;
  const answered = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === keysPath, { timeout: 15_000 }).catch(() => null);
  await choice(TRUST_NO).click();
  const keys = await answered;
  expect(keys, `the card sent no answer; it shows: ${(await card.innerText().catch(() => '')).slice(-300)}`).not.toBeNull();
  expect(keys!.status(), `the server refused the answer: ${await keys!.text().catch(() => '')}`).toBe(200);
  await expect.poll(async () => {
    const { session, pane } = await listed(page);
    if (pane && !pane.dead) {
      // What Claude Code shows instead of closing: the question (the answer didn't take) or what it does now.
      const screen = await screenOf(page).catch(() => '');
      const last = screen.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' · ').slice(0, 200);
      return `Claude Code is still running (${screen.includes(TRUST_YES) ? 'the trust question is still on screen' : `its screen ends: ${last}`})`;
    }
    if (session?.tmux) return 'CodeWorks still counts the session as running';
    return session?.status === 'done' || session?.status === 'failed' ? 'ended' : `status ${session?.status ?? 'unknown'}`;
  }, { timeout: 30_000 }).toBe('ended');
  await expect(card).toHaveCount(0);
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  try {
    const page = await newPage(browser);
    try {
      const found = await findSession(page); // a failure may have come before we learned its tmux name
      const tmux = tmuxName || found?.tmux;
      sessionId ||= found?.id ?? '';
      stateDir ||= found?.launch?.stateDir ?? '';
      // Ends it if it still runs (never by answering the trust question), or clears the closed terminal it left.
      if (tmux) await apiPost(page, `/api/sessions/${tmux}`, {}, 'DELETE').catch(() => undefined);
      for (const folder of new Set([DIR, REAL])) await apiPost(page, '/api/layouts', { folder, layout: null }, 'PUT').catch(() => undefined);
    } finally { await page.context().close(); }
  } finally {
    await forgetRecent([DIR, REAL]).catch(() => undefined);
    // Only what this test made: its folder, Claude Code's folder for it (the transcript) and the session's own folder
    // CodeWorks keeps outside it (checklist and uploads), where the server said it made it.
    if (path.basename(DIR).startsWith('cwfs-') && path.dirname(DIR) === HOME) {
      fs.rmSync(DIR, { recursive: true, force: true });
      fs.rmSync(CLAUDE_DIR, { recursive: true, force: true });
    }
    const id8 = sessionId.slice(0, 8);
    const own = stateDir || (id8 ? path.join(STATE_BASE, 'folder-sessions', id8) : '');
    if (/^[0-9a-f]{8}$/.test(id8) && path.isAbsolute(own) && path.basename(own) === id8 && path.basename(path.dirname(own)) === 'folder-sessions') {
      fs.rmSync(own, { recursive: true, force: true });
    }
  }
});
