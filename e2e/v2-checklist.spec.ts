import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { login, apiPost, TMUX_SOCKET } from './helpers';

// the step checklist is mandatory for every CodeWorks session. A real haiku session gets a
// multi-step job that changes files (and no mention of the checklist): when its turn is over, its checklist file
// exists with ticked steps, whether it wrote it from the system prompt or after the bridge mod sent it back.
const RUN = Date.now().toString(36);
const DIR = path.join('/srv/www/test', `checklist-e2e-${RUN}`);
test.setTimeout(300_000);
let tmuxName = '';
let taskFile = '';

async function newPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await login(page);
  return page;
}

test('a working turn ends with the step checklist written', async ({ browser }) => {
  const page = await newPage(browser);
  const r = await apiPost(page, '/api/sessions', { project: '/srv/www/test', model: 'haiku', permissionMode: 'acceptEdits', snapshot: false, name: `checklist ${RUN}` });
  tmuxName = r.json.tmux;
  const id = r.json.sessionId as string;
  taskFile = path.join('/srv/www/test', '.codeworks', `task-${id.slice(0, 8)}.md`);
  const status = () => page.evaluate(async (sid) => ((await (await fetch('/api/sessions')).json()).sessions as Array<{ id: string; status: string }>).find((s) => s.id === sid)?.status ?? '', id);
  const screen = () => execFileSync('tmux', ['-L', TMUX_SOCKET, 'capture-pane', '-p', '-J', '-t', `=${tmuxName}:`], { encoding: 'utf8' });
  await expect.poll(screen, { timeout: 40_000 }).toMatch(/─{8,}[\s\S]*❯[\s\S]*─{8,}/); // Claude Code's input line is up
  const sent = await apiPost(page, `/api/sessions/${tmuxName}/input`, {
    text: `In ${DIR}, create three files with the Write tool: one.txt, two.txt and three.txt, each containing its own name. Then read them back and reply DONE.`,
    submit: true,
  });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  await expect.poll(() => fs.existsSync(path.join(DIR, 'three.txt')), { timeout: 180_000 }).toBe(true);
  await expect.poll(status, { timeout: 180_000, intervals: [2000] }).toBe('idle');
  await expect.poll(() => fs.existsSync(taskFile), { timeout: 60_000 }).toBe(true);
  const md = fs.readFileSync(taskFile, 'utf8');
  expect(md).toMatch(/- \[[ xX]\] /);
  console.log('checklist:\n' + md);
  await page.context().close();
});

test.afterAll(async ({ browser }) => {
  const page = await newPage(browser);
  if (tmuxName) await apiPost(page, `/api/sessions/${tmuxName}`, {}, 'DELETE').catch(() => undefined);
  await page.context().close();
  fs.rmSync(DIR, { recursive: true, force: true });
  if (taskFile) fs.rmSync(taskFile, { force: true });
});
