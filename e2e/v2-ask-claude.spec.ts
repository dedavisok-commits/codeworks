import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { login, shot, apiPost, TEST_PROJECT, TMUX_SOCKET } from './helpers';

// The Ask AI window keeps his questions outside the
// conversation: CodeWorks hands a new one to Claude after its next step, even mid-task, a turn can't end while one is
// open, and when Claude is idle a question starts a turn by itself. Claude records each answer with the bridge mod's
// tool, and it shows under the question. A real haiku session of its own in the test project (it never touches another):
// T1 asks a question while Claude works through a six-file job: it is answered (42) and the job still finishes.
// T2 drives the window: the answer under the question with its three buttons and a note in the conversation; Dig
// deeper, answered again (the earlier answer folds away); Accepted; a new question typed and answered while Claude is
// idle; Edit & resubmit, answered to the new wording.
const VP = { width: 5120, height: 1440 };
const RUN = Date.now().toString(36);
const NAME = `ask claude ${RUN}`;
const DIR = path.join(TEST_PROJECT, `ask-claude-e2e-${RUN}`);
const FILES = ['one', 'two', 'three', 'four', 'five', 'six'].map((n) => `${n}.txt`);
const SIX = path.join(DIR, 'six.txt');
const JOB = `In ${DIR}, create six files one at a time with the Write tool, ${FILES.slice(0, -1).join(', ')} and ${FILES.at(-1)}, ` +
  'each containing its own name; after each one run sleep 2 with Bash. Then reply DONE.';
const Q1 = 'What is 7 times 6? Reply with just the number.';
const Q2 = 'Which folder is this session working in? Answer with the path only.';
const Q2_REWORDED = 'What is the last part of the path of the folder this session works in?';
/** How long Claude may take to answer: its next step, or the idle wake-up (every 15 s), then a haiku turn. */
const ANSWER_WAIT = 180_000;
test.setTimeout(600_000);
test.describe.configure({ mode: 'serial' });

/** The list as GET /api/sessions/:id/ask-claude returns it (server/src/services/askClaude.ts); only what these checks read. */
interface AskAnswer { text: string; at: number; round: number; question: string; helper: boolean }
interface AskQuestion {
  id: string; text: string; askedAt: number; status: 'open' | 'helper' | 'answered' | 'accepted';
  round: number; want: 'ask' | 'deeper' | 'reworded'; previousText?: string; handedAt?: number; answers: AskAnswer[];
}
interface AskList { list: AskQuestion[] | null; connected: boolean; reason?: string }

let tmuxName = '';
let sessionId = '';
const contexts = new Set<BrowserContext>();
const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' });
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  contexts.add(ctx);
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}
async function closePage(page: Page) { contexts.delete(page.context()); await page.context().close(); }

/** Our session as the server lists it (found by its unique name), for a cleanup after a setup that failed half-way. */
const findLive = (page: Page) => page.evaluate(async (name) => {
  const r = await (await fetch('/api/sessions')).json() as { sessions: Array<{ id: string; tmux?: string; name?: string }> };
  return r.sessions.find((s) => s.name === name && s.tmux) ?? null;
}, NAME);
const statusOf = (page: Page): Promise<string> => page.evaluate(async (sid) =>
  ((await (await fetch('/api/sessions')).json()).sessions as Array<{ id: string; status: string }>).find((s) => s.id === sid)?.status ?? '', sessionId);
const askList = (page: Page): Promise<AskList> => page.evaluate(async (sid) => (await fetch(`/api/sessions/${encodeURIComponent(sid)}/ask-claude`)).json(), sessionId);
async function question(page: Page, qid: string): Promise<AskQuestion> {
  const q = (await askList(page)).list?.find((x) => x.id === qid);
  if (!q) throw new Error(`${qid} isn't in this session's Ask AI list`);
  return q;
}

test.afterAll(async ({ browser }) => {
  try {
    for (const ctx of contexts) await ctx.close().catch(() => undefined); // a failed test's page must not save the layout again
    contexts.clear();
    const page = await newPage(browser);
    try {
      const live = tmuxName && sessionId ? null : await findLive(page);
      if (!sessionId && live) sessionId = live.id;
      const tmux = tmuxName || live?.tmux;
      if (tmux) await apiPost(page, `/api/sessions/${tmux}`, {}, 'DELETE').catch(() => undefined);
      await apiPost(page, '/api/layouts', { folder: TEST_PROJECT, layout: null }, 'PUT').catch(() => undefined); // the Ask AI window floats in this folder's layout
    } finally { await closePage(page); }
  } finally {
    // After the session has ended, so nothing writes them again: its files, its question list and its checklist.
    fs.rmSync(DIR, { recursive: true, force: true });
    if (sessionId) {
      for (const f of [`ask-${sessionId.slice(0, 8)}.json`, `task-${sessionId.slice(0, 8)}.md`]) fs.rmSync(path.join(TEST_PROJECT, '.codeworks', f), { force: true });
    }
  }
});

test('setup: a haiku session in the test project', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: TEST_PROJECT, model: 'haiku', permissionMode: 'acceptEdits', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux;
  sessionId = r.json.sessionId;
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/); // Claude Code's input line is up
  expect(await askList(page)).toMatchObject({ list: [] }); // CodeWorks started it, so it has a list, empty for now
  await closePage(page);
});

test('T1: a question asked while Claude works is answered, and the job still finishes', async ({ browser }) => {
  const page = await newPage(browser);
  const sent = await apiPost(page, `/api/sessions/${tmuxName}/input`, { text: JOB, submit: true });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  // Mid-task: Claude is working and has written its first file.
  await expect.poll(async () => (await statusOf(page)) === 'working' && fs.existsSync(path.join(DIR, FILES[0])), { timeout: 120_000, intervals: [500] }).toBe(true);
  const asked = await apiPost(page, `/api/sessions/${sessionId}/ask-claude`, { text: Q1 });
  expect(asked.status, JSON.stringify(asked.json)).toBe(200);
  expect(asked.json.question).toMatchObject({ id: 'q1', text: Q1, status: 'open', round: 1, want: 'ask', answers: [] });

  // Answered with the bridge mod's tool. Note what the session was doing when the answer was first seen.
  const seen = { status: '', files: -1 };
  await expect.poll(async () => {
    const q = (await askList(page)).list?.find((x) => x.id === 'q1');
    if (q?.status === 'answered' && seen.files < 0) {
      seen.status = await statusOf(page);
      seen.files = FILES.filter((f) => fs.existsSync(path.join(DIR, f))).length;
    }
    return q?.status ?? 'missing';
  }, { timeout: ANSWER_WAIT, intervals: [1000] }).toBe('answered');
  const q1 = await question(page, 'q1');
  const first = q1.answers[0];
  expect(q1.answers.at(-1)).toMatchObject({ round: 1, question: Q1 });
  expect(q1.answers.at(-1)?.text).toMatch(/\b42\b/);
  expect(q1.handedAt).toBeGreaterThanOrEqual(q1.askedAt);

  // The job carries on to its end.
  await expect.poll(() => fs.existsSync(SIX), { timeout: 180_000 }).toBe(true);
  await expect.poll(() => statusOf(page), { timeout: 180_000, intervals: [2000] }).toBe('idle');
  console.log(`[ask-claude] q1 was handed to Claude ${secs((q1.handedAt ?? q1.askedAt) - q1.askedAt)} after it was asked and answered ` +
    `${secs(first.at - q1.askedAt)} after it was asked${first.helper ? ' (by a helper)' : ''}, ` +
    `${first.at < fs.statSync(SIX).mtimeMs ? 'while the six-file job was still going (before six.txt)' : 'after six.txt was written'}; ` +
    `when the answer was first seen the session was ${seen.status || 'unknown'} with ${seen.files} of 6 files written. Answer: ${JSON.stringify(first.text)}`);

  // Activity has the question's story.
  const events = await page.evaluate(async (sid) =>
    ((await (await fetch(`/api/events?session=${encodeURIComponent(sid)}&limit=2000`)).json()).events as Array<{ kind: string; payload?: { qid?: string } }>), sessionId);
  for (const kind of ['ask_claude_added', 'ask_claude_handed', 'ask_claude_answered']) {
    expect(events.some((e) => e.kind === kind && e.payload?.qid === 'q1'), `${kind} event for q1`).toBe(true);
  }
  await closePage(page);
});

test('T2: the window: the answer under the question, a note in the conversation, Dig deeper, Accepted, a new question, Edit & resubmit', async ({ browser }) => {
  const page = await newPage(browser);
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(page.locator('[data-view="conversation"]')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  await page.getByRole('button', { name: /Add window/ }).click();
  await page.getByRole('menuitem', { name: 'Ask AI', exact: true }).click();
  const ask = page.getByTestId('ask-claude');
  await expect(ask).toBeVisible({ timeout: 20_000 });
  const card = (qid: string) => ask.locator(`[data-testid="ask-claude-question"][data-qid="${qid}"]`);

  // q1 from T1: its answer under it, with the time it came in and the three buttons.
  const q1 = card('q1');
  await expect(q1).toHaveAttribute('data-status', 'answered');
  await expect(ask.getByTestId('ask-claude-unavailable')).toHaveCount(0);
  await expect(ask.getByTestId('ask-claude-offline')).toHaveCount(0); // the mod checks in every 15 s
  await expect(q1).toContainText(Q1);
  await expect(q1.getByTestId('ask-claude-answer')).toContainText('42');
  await expect(q1.getByTestId('ask-claude-answered-at')).toContainText(/Answered \d{1,2}:\d{2}/);
  for (const name of ['Accepted', 'Dig deeper', 'Edit & resubmit']) await expect(q1.getByRole('button', { name, exact: true })).toBeVisible();
  // The one-line note in the conversation.
  const note = page.locator('[data-dock-id][data-view="conversation"]').getByTestId('ask-claude-note').first();
  await expect(note).toBeVisible({ timeout: 20_000 });
  await expect(note).toContainText('q1');
  // Only the Ask AI window: a whole page can show other projects' names.
  await page.locator('[data-win-id][data-view="askclaude"]').screenshot({ path: shot('v2-ask-claude.png') });

  // Dig deeper: open again, then answered again by the idle wake-up; the first answer folds under "Earlier answers".
  await q1.getByRole('button', { name: 'Dig deeper', exact: true }).click();
  await expect(q1).toHaveAttribute('data-status', 'open');
  await expect(q1).toContainText('You asked for more detail at');
  await expect(q1).toHaveAttribute('data-status', 'answered', { timeout: ANSWER_WAIT });
  const deeper = await question(page, 'q1');
  expect(deeper.round).toBe(2);
  expect(deeper.answers.at(-1)?.round).toBe(2);
  await q1.getByText(`Earlier answers (${deeper.answers.length - 1})`).click();
  await expect(q1.getByTestId('ask-claude-earlier')).toHaveCount(deeper.answers.length - 1);

  // Accepted: it closes and folds away at the bottom, without buttons.
  await q1.getByRole('button', { name: 'Accepted', exact: true }).click();
  await expect(q1).toHaveCount(0);
  await ask.getByText('Show accepted (1)').click();
  await expect(q1).toHaveAttribute('data-status', 'accepted');
  await expect(q1).toContainText(/Accepted \d{1,2}:\d{2}/);
  await expect(q1.getByRole('button', { name: 'Dig deeper', exact: true })).toHaveCount(0);
  await expect(ask.getByText('Hide accepted (1)')).toBeVisible();
  expect((await question(page, 'q1')).status).toBe('accepted');

  // A new question, typed and asked with Enter while Claude is idle: Open with the time asked, then answered.
  const input = ask.getByRole('textbox', { name: 'Your question' });
  await input.fill(Q2);
  await input.press('Enter');
  await expect(input).toHaveValue('');
  const q2 = card('q2');
  await expect(q2).toHaveAttribute('data-status', 'open');
  await expect(q2.getByText('Open', { exact: true })).toBeVisible();
  await expect(q2.getByTestId('ask-claude-asked')).toContainText(/Asked \d{1,2}:\d{2}\s*[AP]M/);
  await expect(q2).toContainText(Q2);
  await expect(q2).toHaveAttribute('data-status', 'answered', { timeout: ANSWER_WAIT });
  await expect(q2.getByTestId('ask-claude-answer')).toContainText('/srv/www/test');

  // Edit & resubmit: the reworded question is answered again; the earlier answer keeps the wording it answered.
  await q2.getByRole('button', { name: 'Edit & resubmit', exact: true }).click();
  const reword = ask.getByRole('textbox', { name: 'Reworded question' });
  await expect(reword).toHaveValue(Q2);
  await reword.fill(Q2_REWORDED);
  await ask.getByRole('button', { name: 'Resubmit', exact: true }).click();
  await expect(q2).toHaveAttribute('data-status', 'open');
  await expect(q2).toContainText(Q2_REWORDED);
  await expect(q2).toContainText('You reworded it at');
  await expect(q2).toHaveAttribute('data-status', 'answered', { timeout: ANSWER_WAIT });
  const reworded = await question(page, 'q2');
  expect(reworded).toMatchObject({ text: Q2_REWORDED, previousText: Q2, round: 2 });
  expect(reworded.answers[0]).toMatchObject({ round: 1, question: Q2 });
  expect(reworded.answers.at(-1)).toMatchObject({ round: 2, question: Q2_REWORDED });
  await expect(q2.getByTestId('ask-claude-answer')).toContainText(/\btest\b/);
  await q2.getByText(`Earlier answers (${reworded.answers.length - 1})`).click();
  await expect(q2.getByTestId('ask-claude-earlier').first()).toContainText('To your earlier wording');
  console.log(`[ask-claude] q1 after Dig deeper: ${JSON.stringify(deeper.answers.at(-1)?.text.slice(0, 300))}; q2 reworded: ${JSON.stringify(reworded.answers.at(-1)?.text)}`);
  await closePage(page);
});
