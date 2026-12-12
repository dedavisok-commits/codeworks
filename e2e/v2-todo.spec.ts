import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { login, apiPost, shot, TMUX_SOCKET } from './helpers';

// click a step in the To-do & plan window and see when, how, who and ETA, with
// honest estimates. Its own haiku session in the test project: (A) a checklist the test writes, checked through the API
// and in the window (click a step for its details, then a tick shows it done); (B) a real two-file job, after which
// the session's checklist is ticked and carries detail lines, asked for by the system prompt and the bridge mod.
const VP = { width: 5120, height: 1440 };
const PROJECT = '/srv/www/test';
const RUN = Date.now().toString(36);
const DIR = path.join(PROJECT, `todo-e2e-${RUN}`);
const NAME = `todo check ${RUN}`;
test.setTimeout(300_000);
test.describe.configure({ mode: 'serial' });

let tmuxName = '';
let sessionId = '';
let taskFile = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ viewport: VP, screen: VP, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { sessionStorage.clear(); localStorage.setItem('cw-e2e', '1'); });
  await login(page);
  return page;
}

/** The parts of GET /api/sessions/:id/todo this spec reads. */
interface Todo {
  source: string | null;
  steps: Array<{ n: number; text: string; state: string; claude: { when: string; how: string; who: string; eta: string }; estimateMin: number | null; startsInMin: number | null }>;
  task: { done: number; total: number; eta: { minutes: number | null; basis: string } } | null;
}
/** An indented When/How/Who/ETA line as the checklist format allows it (bullet optional, the key may be bold). */
const DETAIL = /^[ \t]+(?:[-*+][ \t]+)?(?:\*\*)?(When|How|Who|ETA)(?:\*\*)?[ \t]*:/mi;
const todo = (page: Page) => page.evaluate(async (id) => {
  const r = await fetch(`/api/sessions/${id}/todo`);
  return r.ok ? ((await r.json()) as Todo) : null;
}, sessionId);

/** The step checklist the test writes for A: step 1 done, step 2 with all four details, step 3 with an ETA only. */
const checklist = (step2Done: boolean) => [
  '- [x] Read the brief',
  `- [${step2Done ? 'x' : ' '}] Write the notes`,
  '  - When: after step 1',
  '  - How: Claude writes notes.txt with the Write tool',
  '  - Who: a Haiku helper',
  '  - ETA: 10 min',
  '- [ ] Check the notes',
  '  - ETA: 5 min',
  '',
].join('\n');

test('setup: a test session', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: PROJECT, model: 'haiku', permissionMode: 'acceptEdits', snapshot: false, name: NAME });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  tmuxName = r.json.tmux;
  sessionId = r.json.sessionId;
  taskFile = path.join(PROJECT, '.codeworks', `task-${sessionId.slice(0, 8)}.md`);
  await page.context().close();
});

test('A: a step opens on a click to When, How, Who and ETA, and a tick shows it done', async ({ browser }) => {
  const page = await newPage(browser);
  fs.mkdirSync(path.dirname(taskFile), { recursive: true });
  fs.writeFileSync(taskFile, checklist(false));

  // The API: step 2 is the current one with Claude's 10 minutes; step 3 starts after them; 15 minutes left in all.
  await expect.poll(async () => {
    const t = await todo(page);
    const [, two, three] = t?.steps ?? [];
    return {
      steps: t?.steps.length,
      current: ['running', 'waiting', 'paused'].includes(two?.state ?? ''),
      how: two?.claude.how,
      estimate: two?.estimateMin,
      startsIn: three?.startsInMin,
      eta: t?.task?.eta.minutes,
      byEstimates: /Claude's estimates/.test(t?.task?.eta.basis ?? ''),
    };
  }, { timeout: 30_000, intervals: [1000] }).toEqual({ steps: 3, current: true, how: 'Claude writes notes.txt with the Write tool', estimate: 10, startsIn: 10, eta: 15, byEstimates: true });

  // The window.
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const row = page.locator('tr', { hasText: NAME }).first();
  await expect.poll(async () => { await page.getByRole('button', { name: 'Refresh', exact: true }).click(); return row.count(); }, { timeout: 30_000, intervals: [1500] }).toBeGreaterThan(0);
  await row.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('button', { name: 'Classic 4 × 2' }).click();
  const view = page.locator('[data-view="todo"]');
  const steps = view.getByTestId('todo-step');
  await expect(steps).toHaveCount(3, { timeout: 20_000 });
  const two = steps.nth(1);
  await expect(two).toHaveAttribute('aria-expanded', 'false');
  await two.click();
  await expect(two).toHaveAttribute('aria-expanded', 'true');
  const detail = view.getByTestId('todo-step-detail');
  await expect(detail).toHaveCount(1);
  await expect(detail.getByTestId('todo-detail-when')).toContainText(/Running now|On hold|Up next/); // the session is idle: up next
  await expect(detail.getByTestId('todo-detail-when')).toContainText('after step 1'); // Claude's own When line
  await expect(detail.getByTestId('todo-detail-how')).toContainText('notes.txt');
  await expect(detail.getByTestId('todo-detail-who')).toContainText('Haiku helper');
  await expect(detail.getByTestId('todo-detail-eta')).toContainText('Estimated 10 min');
  await view.screenshot({ path: shot('v2-todo-details.png') });

  // Step 2 ticked in the file: its chip says done.
  fs.writeFileSync(taskFile, checklist(true));
  await expect(two.getByTestId('todo-step-chip')).toContainText('done', { timeout: 20_000 });
  await page.context().close();
});

test('B: a real session writes its checklist with detail lines', async ({ browser }) => {
  const page = await newPage(browser);
  fs.rmSync(taskFile, { force: true }); // A's list: the session starts this job with none
  const status = () => page.evaluate(async (sid) => ((await (await fetch('/api/sessions')).json()).sessions as Array<{ id: string; status: string }>).find((s) => s.id === sid)?.status ?? '', sessionId);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/); // Claude Code's input line is up
  const sent = await apiPost(page, `/api/sessions/${tmuxName}/input`, {
    text: `In ${DIR}, create two files with the Write tool: a.txt and b.txt, each containing its own name. Then read them back and reply DONE.`,
    submit: true,
  });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  await expect.poll(() => fs.existsSync(path.join(DIR, 'b.txt')), { timeout: 180_000 }).toBe(true);
  await expect.poll(status, { timeout: 180_000, intervals: [2000] }).toBe('idle');
  // The end-of-turn check may send Claude back once to write the list, so wait for the file rather than read it once.
  const md = () => { try { return fs.readFileSync(taskFile, 'utf8'); } catch { return ''; } };
  await expect.poll(md, { timeout: 90_000, intervals: [2000] }).toMatch(/- \[[xX]\] /);
  await expect.poll(md, { timeout: 30_000, intervals: [2000] }).toMatch(DETAIL);
  console.log('checklist:\n' + md());
  // CodeWorks read those lines (unless Claude's own to-do list changed after the file, which then wins).
  const t = await todo(page);
  if (t?.source === 'step checklist') expect(t.steps.some((s) => !!(s.claude.when || s.claude.how || s.claude.who || s.claude.eta)), JSON.stringify(t.steps)).toBe(true);
  await page.context().close();
});

// Serial mode skips what follows a failure: always end the test session and remove what it made.
test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
  fs.rmSync(DIR, { recursive: true, force: true });
  if (taskFile) fs.rmSync(taskFile, { force: true });
});
