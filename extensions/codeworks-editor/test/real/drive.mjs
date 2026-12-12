// Drives the real code-server for run.sh: makes a project + a stand-in session in the CodeWorks test copy, then uses
// Playwright to open a file, select two lines, set a breakpoint and run a Node debug stop, and checks what reached
// CodeWorks (editor_state's route) and that "Ask Claude about this" landed as a question. Prints PASS/FAIL per check.
// editor_state is asked through the stand-in session's own process (relay.mjs in its tmux pane), since CodeWorks serves
// it only to calls from the claimed session's processes; one direct call checks that refusal.
/* global process, console, URL, setTimeout, fetch */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const REPO = path.resolve(new URL('../../../..', import.meta.url).pathname);
const require = createRequire(path.join(REPO, 'package.json'));
const { chromium } = require('playwright');
const Database = require('better-sqlite3');
const { ROOT, WS, CW_URL, CS_URL, EDITOR_KEY, HOOK_KEY } = process.env;

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : detail ? ` -- ${detail}` : ''}`); if (!ok) failed++; return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, every = 500) {
  const end = Date.now() + ms; let last;
  while (Date.now() < end) { last = await fn(); if (last) return last; await sleep(every); }
  return last;
}

// ---- the test copy: project root, a login, a stand-in session -------------------------------------------------------
const db = new Database(path.join(ROOT, 'data', 'codeworks.db'));
const sid = crypto.randomBytes(32).toString('base64url'), csrf = crypto.randomBytes(24).toString('base64url'), now = Date.now();
db.prepare('INSERT INTO auth_sessions (id, csrf, created, expires) VALUES (?,?,?,?)').run(sid, csrf, now, now + 3_600_000);
db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run('settings', JSON.stringify({ projectRoots: [path.join(ROOT, 'projects')] }));
db.close();

const api = async (p, body, headers = {}) => {
  const r = await fetch(CW_URL + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  let j = null; try { j = await r.json(); } catch { /* none */ }
  return { status: r.status, json: j };
};
// editor_state, asked by the session itself: a request file for relay.mjs (in the session's tmux pane), then its answer.
const relayDir = path.join(ROOT, 'relay');
let relayN = 0;
async function state(id, parts) {
  const n = `${process.pid}-${++relayN}`;
  fs.mkdirSync(relayDir, { recursive: true });
  const tmp = path.join(relayDir, `req-${n}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ path: '/api/mod/editor/state', key: HOOK_KEY, body: { sessionId: id, ...(parts ? { parts } : {}) } }));
  fs.renameSync(tmp, path.join(relayDir, `req-${n}.json`));
  const res = path.join(relayDir, `res-${n}.json`);
  const got = await until(() => fs.existsSync(res), 12000, 100);
  if (!got) return { status: 0, json: { error: 'the stand-in session did not answer (relay.mjs)' } };
  const out = JSON.parse(fs.readFileSync(res, 'utf8'));
  fs.rmSync(res, { force: true });
  return out;
}

// Before any session: the ask must be refused with a 409 naming the project (the window is known, no session yet).
// CodeWorks takes a question only from a window it keeps, so the probe window reports first, and closes after.
const win = 'real-test-probe-window';
const edKey = { authorization: `Bearer ${EDITOR_KEY}` };
const empty = { v: 1, window: win, folders: [WS], focused: false, diagnostics: { errors: 0, warnings: 0, items: [] }, breakpoints: [] };
await api('/api/editor/report', { ...empty, seq: 1 }, edKey);
const probe = await api('/api/editor/ask', { v: 1, window: win, folders: [WS], selection: { path: path.join(WS, 'app.js'), from: { line: 1, col: 1 }, to: { line: 2, col: 3 }, text: 'x' } }, edKey);
await api('/api/editor/report', { ...empty, seq: 2, closed: true }, edKey);
check('ask with no session is refused (409) naming the project', probe.status === 409 && /demo-app/.test(probe.json?.error ?? ''), JSON.stringify(probe));

const started = await api('/api/sessions', { project: WS, snapshot: false }, { cookie: `cw_sid=${sid}`, 'x-csrf-token': csrf });
const sessionId = started.json?.sessionId;
if (!check('stand-in session started in the test copy (own tmux socket)', started.status === 200 && !!sessionId, JSON.stringify(started))) process.exit(1);

// ---- the editor -----------------------------------------------------------------------------------------------------
const browser = await chromium.launch({ headless: true });
const page = await (await browser.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
const shots = path.join(ROOT, 'shots'); fs.mkdirSync(shots, { recursive: true });
const shot = (n) => page.screenshot({ path: path.join(shots, n + '.png') }).catch(() => {});
const notes = [];
try {
  await page.goto(`${CS_URL}/?folder=${encodeURIComponent(WS)}`, { waitUntil: 'domcontentloaded' });
  await page.locator('.monaco-workbench').waitFor({ timeout: 60000 });
  // Quick open app.js
  await page.waitForTimeout(3000);
  await page.locator('.explorer-folders-view .monaco-list-row', { hasText: 'app.js' }).first().dblclick();
  const editor = page.locator('.monaco-editor .view-lines').first();
  await editor.waitFor({ timeout: 20000 });
  await page.waitForTimeout(1000);
  check('file app.js opened in the editor', (await page.locator('.tabs-container .tab.active').first().innerText().catch(() => '')).includes('app.js'));

  // Select lines 1-2 (Ctrl+Home, then Shift+Down twice selects lines 1-2 entirely).
  await page.locator('.monaco-editor .view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');

  // Two whole lines selected: reported as ending at the end of line 2, not at column 1 of line 3.
  const first = await until(async () => { const r = await state(sessionId); return r.status === 200 && /app\.js/.test(r.json?.text ?? '') && /Selected text \(lines 1:1 to 2:\d+\)/.test(r.json.text) && r.json.text; }, 25000);
  check('editor_state route returns the project window with file app.js', !!first, JSON.stringify(await state(sessionId)));
  // The same call from a program outside the session's processes (this driver) is refused.
  const direct = await api('/api/mod/editor/state', { sessionId }, { authorization: `Bearer ${HOOK_KEY}` });
  check("editor_state refuses a call from outside the session's own processes", direct.status === 403 && !/app\.js/.test(JSON.stringify(direct.json)), JSON.stringify(direct));
  if (first) {
    check('selection reported (the selected lines)', /function add\(a, b\)/.test(first) && /const sum/.test(first), first.slice(0, 1500));
  }

  // Breakpoint on line 3 (the "return sum" line): go to the line, F9.
  await page.keyboard.press('Control+g');
  await page.keyboard.type('3');
  await page.keyboard.press('Enter');
  await page.keyboard.press('F9');
  await page.waitForTimeout(600);
  const bp = await until(async () => { const r = await state(sessionId, ['breakpoints']); return /app\.js/.test(r.json?.text ?? '') && /3/.test(r.json?.text ?? '') && !/No breakpoints/.test(r.json.text) && r.json.text; }, 15000);
  check('breakpoint on app.js line 3 reported', !!bp, JSON.stringify(await state(sessionId, ['breakpoints'])));

  // Start debugging with the launch config (F5); it stops at the breakpoint.
  await page.keyboard.press('F5');
  const toolbar = await page.locator('.debug-toolbar').first().waitFor({ timeout: 45000 }).then(() => true, () => false);
  await shot('debug');
  const dbg = await until(async () => { const r = await state(sessionId, ['debugger']); const t = r.json?.text ?? ''; return /add/.test(t) && /sum|a\b/.test(t) && !/No debug session|not stopped/.test(t) && t; }, 40000, 1000);
  check('debugger stopped: stack and locals reported', !!dbg, `toolbar=${toolbar} ` + JSON.stringify(await state(sessionId, ['debugger'])));
  if (dbg) { notes.push('--- debugger part ---\n' + dbg); check('stack names add and a local value is shown', /add/.test(dbg) && /\ba\b.*2|\bb\b.*3/s.test(dbg), dbg); }

  // Ask Claude about this, through the command palette.
  await page.keyboard.press('Shift+F5'); // stop debugging, then select again in the editor
  await page.waitForTimeout(1500);
  await page.locator('.monaco-editor .view-line').first().click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  await page.waitForTimeout(1000);
  await page.keyboard.press('F1');
  await page.waitForTimeout(500);
  await page.keyboard.type('>CodeWorks: Ask Claude about this');
  await page.waitForTimeout(800);
  await page.keyboard.press('Enter');
  // The question box is the palette's input turned into a prompt: wait for its prompt text before typing.
  await page.locator('.quick-input-widget', { hasText: 'What do you want to ask Claude' }).waitFor({ timeout: 15000 });
  await page.keyboard.type('What does add do?');
  await page.keyboard.press('Enter');
  await shot('ask');
  const askFile = await until(() => {
    const dir = path.join(WS, '.codeworks');
    const f = fs.existsSync(dir) ? fs.readdirSync(dir).find((n) => /^ask-.*\.json$/.test(n)) : null;
    return f ? path.join(dir, f) : null;
  }, 15000);
  let ok = false, why = 'no ask-*.json in the project .codeworks folder';
  if (askFile) {
    const j = JSON.parse(fs.readFileSync(askFile, 'utf8'));
    const t = j.questions?.map((q) => q.text).join('\n') ?? '';
    ok = /What does add do\?/.test(t) && /app\.js/.test(t) && /function add/.test(t); why = t.slice(0, 800);
  }
  check('"Ask Claude about this" landed as an Ask AI question (question, file, lines)', ok, why);
  await shot('final');
} catch (e) {
  check('driver ran without an exception', false, String(e?.stack ?? e));
  await shot('error');
  // Keep screenshots of a failure outside the scratch folder that is about to be deleted.
  const keep = path.join(path.dirname(ROOT), 'editor-real-last-failure'); fs.rmSync(keep, { recursive: true, force: true }); fs.cpSync(shots, keep, { recursive: true });
  console.log('screenshots kept in', keep);
} finally {
  await browser.close();
}
for (const n of notes) console.log(n);
console.log(failed ? `\nRESULT: FAIL (${failed} failed)` : '\nRESULT: PASS');
process.exit(failed ? 1 : 0);
