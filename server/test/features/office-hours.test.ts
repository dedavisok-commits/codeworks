import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { PAGE_MAX, PARTS, PROMPT_MAX, buildPage, partCounts, type Pieces } from '../../src/features/office-hours/page.js';
import { HIDDEN_FILE, piecesKept, eventRows } from '../../src/features/office-hours/gather.js';
import { makeCtx, putTranscript, userLine, type TestCtx } from '../testctx.js';
import { setGroup } from '../helpers/featureSwitch.js';

// Office-hours packet: the page masks everything (key shapes, a pasted .env, a bearer token, a token in an address's
// query) before it cuts anything, keeps only the parts chosen and has a length cap; end to end, it is built from the session's
// log and CodeWorks' own event log (open errors only, commands tried, files, commits, the branch), refused for other boxes,
// folders that aren't projects and answers the marked 404 while the Education switch is off.

const KEY = 'sk-ant-api03-' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7cDe0fGh3iJk6lMn9oPq2rSt5uVw8xYz';
const ENV_FILE = 'DB_PASSWORD=hunter2hunter2\nSTRIPE_SECRET_KEY=sk_live_' + '51HxYz0123456789abcdefABCDEF';
// A made-up token, put together at run time so the source itself holds nothing token-shaped.
const BEARER = 'Authorization: Bearer ' + ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'].join('.');

const pieces = (x: Partial<Pieces> = {}): Pieces => ({
  project: 'demo', prompts: [], errors: [], tried: [], files: [], commits: [], git: null, since: Date.UTC(2026, 10, 1), until: Date.UTC(2026, 10, 2), ...x,
});

describe('the page', () => {
  it('masks a key, a pasted .env file, a bearer token and a token in an address before anything is cut', () => {
    const p = pieces({
      prompts: [{ at: 1, text: `use ${KEY}` }, { at: 2, text: ENV_FILE }, { at: 3, text: `curl -H "${BEARER}" https://api.example.com/v1?token=abc123secret` }],
      errors: [{ kind: 'test', message: `Expected ${KEY}`, count: 2, at: 4 }],
      tried: [`Running: curl https://x.org/a?key=zzsecretzz -H "${BEARER}"`],
    });
    const { text } = buildPage(p, `my key is ${KEY}`, [...PARTS], 'UTC');
    for (const leak of [KEY.slice(14, 40), 'hunter2hunter2', 'sk_live_51', 'eyJhbGciOiJIUzI1NiJ9.eyJ', 'abc123secret', 'zzsecretzz']) expect(text).not.toContain(leak);
    expect(text).toContain('https://api.example.com/v1');
    expect(text).toMatch(/Tests failed 2 times/);
  });
  it('keeps only the parts chosen, cuts each prompt to whole lines, escapes <, and caps the page', () => {
    const long = Array.from({ length: 100 }, (_, i) => `line ${i} of a long prompt`).join('\n');
    const p = pieces({ prompts: [{ at: 1, text: long }], files: [{ path: 'a.ts', edits: 3 }], git: { branch: 'main', changed: 2 } });
    const only = buildPage(p, 'help <b>me</b>', ['words', 'prompts'], 'UTC').text;
    expect(only).toContain('## What I am stuck on');
    expect(only).toContain('> help &lt;b>me&lt;/b>');
    expect(only).not.toContain('## Files changed');
    expect(only).not.toContain('Branch: main');
    const promptPart = only.split('## My last prompts')[1];
    expect(promptPart.length).toBeLessThan(PROMPT_MAX + 300);
    expect(buildPage(p, '', ['git', 'files'], 'UTC').text).toMatch(/Branch: main[\s\S]*not committed: 2/);
    const huge = buildPage(pieces({ tried: Array.from({ length: 2000 }, (_, i) => `Running: step ${i}`) }), '', ['tried'], 'UTC');
    expect(huge.cut).toBe(true);
    expect(huge.text.length).toBeLessThan(PAGE_MAX + 200);
    expect(partCounts(p, '')).toMatchObject({ words: 0, prompts: 1, files: 1, git: 1 });
  });
});

describe('the feature, end to end', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let tmp: string;
  let proj: string;
  const sid = crypto.randomUUID();
  const post = (body: unknown) => app.inject({ method: 'POST', url: '/api/office-hours', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: body as object });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], {
    cwd, encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  const ev = (session: string, kind: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: session, project: 'demo', agent: 'main', kind, summary: '', payload, ...extra });

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwoffice-')));
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });
    t = makeCtx([root]);
    piecesKept.ms = 0; // each call gathers afresh (one test below checks the keeping)
    // The project root is a repository of its own too: a project inside it with no .git of its own gets no git part.
    git(root, 'init', '-q');
    fs.mkdirSync(path.join(root, 'inner'));
    git(proj, 'init', '-q');
    fs.writeFileSync(path.join(proj, 'a.js'), 'one\n');
    git(proj, 'add', '.'); git(proj, 'commit', '-qm', 'first');
    fs.writeFileSync(path.join(proj, 'a.js'), 'two\n');
    fs.writeFileSync(path.join(proj, 'b.js'), 'new\n');
    ev(sid, 'session_start', { cwd: proj });
    ev(sid, 'post_tool_use', { cwd: proj, tool_name: 'Edit', tool_input: { file_path: path.join(proj, 'a.js'), old_string: 'one', new_string: 'two' } });
    ev(sid, 'tool_failure', { cwd: proj, tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'Exit code 1\nFAIL a.test.js\n1 failed' });
    ev(sid, 'post_tool_use', { cwd: proj, tool_name: 'Bash', tool_input: { command: `curl -H "x-api-key: ${KEY}" https://api.example.com` }, tool_response: { stdout: 'ok' } });
    ev(sid, 'post_tool_use', { cwd: proj, tool_name: 'Bash', tool_input: { command: 'cat .env' }, tool_response: { stdout: ENV_FILE } });
    ev(sid, 'post_tool_use', { cwd: proj, tool_name: 'Edit', tool_input: { file_path: path.join(proj, '.env'), old_string: 'a', new_string: 'b' } });
    ev(sid, 'post_tool_use', { cwd: proj, tool_name: 'Edit', tool_input: { file_path: path.join(tmp, 'outside.txt'), old_string: 'a', new_string: 'b' } });
    const now = Date.now();
    putTranscript(t, '-tmp-demo', sid,
      userLine('from before this session started', { cwd: proj, sessionId: sid }, new Date(now - 8 * 86_400_000).toISOString())
      + userLine('make the tests pass', { cwd: proj, sessionId: sid }, new Date(now + 1000).toISOString())
      + userLine('/clear', { cwd: proj, sessionId: sid }, new Date(now + 2000).toISOString())
      + userLine(`it still fails, here is my .env:\n${ENV_FILE}`, { cwd: proj, sessionId: sid }, new Date(now + 3000).toISOString()));
    restore = setEditionForTests('home');
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { await stopFeatures(); restore(); await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('is off at home with the Education switch: the marked 404', async () => {
    expect(featureOn('office-hours')).toBe(false);
    const r = await post({ session: sid });
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('office-hours');
  });

  it('builds the page from the session: its prompts (no slash commands), the open error, what was tried, files, branch', async () => {
    expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
    const r = await post({ session: sid, words: `I can't make a.test.js pass. ${KEY}` });
    expect(r.statusCode).toBe(200);
    const { text, counts, cut } = r.json();
    expect(cut).toBe(false);
    expect(text).toMatch(/^# I'm stuck: demo/);
    expect(text).toContain("> I can't make a.test.js pass.");
    expect(text).toContain('> make the tests pass');
    expect(text).not.toContain('/clear');
    expect(text).toMatch(/## Errors still open\n\n- Tests failed/);
    expect(text).toContain('Running: npm test (failed)');
    expect(text).toContain('A step that touched a file that can hold keys or passwords (hidden)');
    expect(text).toContain('- a.js');
    expect(text).toContain('Branch: main');
    expect(text).toContain('Files changed and not committed: 2');
    for (const leak of [KEY.slice(14, 40), 'hunter2hunter2', 'sk_live_51']) expect(text).not.toContain(leak);
    expect(counts).toMatchObject({ words: 1, prompts: 2, errors: 1, git: 1 });
    // The week's limit holds.
    expect(text).not.toContain('from before this session started');
    // A file outside the project is left out; a key file's name is hidden.
    expect(text).not.toContain('outside.txt');
    expect(text).toContain(`- ${HIDDEN_FILE}`);
  });

  it("a prompt CodeWorks typed itself (a handoff's first message) is never shown as the person's own", async () => {
    const s2 = crypto.randomUUID();
    ev(s2, 'session_start', { cwd: proj });
    ev(s2, 'prompt', { cwd: proj, prompt: 'Read /srv/p/HANDOFF.md first: it is the handoff from the session before this one. Carry on.' });
    ev(s2, 'prompt', { cwd: proj, prompt: 'my own prompt' });
    const r = (await post({ session: s2 })).json();
    expect(r.text).toContain('> my own prompt');
    expect(r.text).not.toContain('HANDOFF');
  });

  it('stays fast on huge stored payloads: 1 MB with no "…", and adversarial ones, are gathered in well under a second', async () => {
    const s3 = crypto.randomUUID();
    ev(s3, 'session_start', { cwd: proj });
    const MB = 1024 * 1024;
    const add = (kind: string, payload: Record<string, unknown>) => t.ctx.db.prepare('INSERT INTO events (ts, session_id, project, agent, kind, summary, payload) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(Date.now(), s3, 'demo', 'main', kind, 'x', JSON.stringify(payload));
    add('tool_failure', { cwd: proj, tool_name: 'Bash', tool_input: { command: `npm test ${'a'.repeat(MB)}` }, error: `Exit code 1\n${'b'.repeat(MB)}` });
    add('tool_failure', { cwd: proj, tool_name: 'Bash', tool_input: { command: 'npm test' }, error: `Exit code 1\n${'c'.repeat(MB)}…${'d'.repeat(10)}` });
    add('post_tool_use', { cwd: proj, tool_name: 'Bash', tool_input: { command: `git commit -m ${'e'.repeat(MB)}` }, tool_response: { stdout: `[main abcdef2] ${'f'.repeat(MB)}…` } });
    add('post_tool_use', { cwd: proj, tool_name: 'Edit', tool_input: { file_path: `${proj}/${'g'.repeat(MB)}.js`, old_string: 'a', new_string: 'b' } });
    const started = Date.now();
    const r = await post({ session: s3 });
    const took = Date.now() - started;
    expect(r.statusCode).toBe(200);
    // About a quarter of a second on a quiet box; the old pattern took minutes. 10 s leaves room for a box at load 20 to 50
    // (one request can't be re-run here: it records events) without losing the point.
    expect(took).toBeLessThan(10_000);
  });

  it('reads the stored events: a cut commit line is dropped whole, a Read\'s output is never loaded, a long error keeps its first 4,000 characters', async () => {
    const s4 = crypto.randomUUID();
    ev(s4, 'session_start', { cwd: proj });
    // A commit line the event store cut in half (its "…[truncated N chars]" mark) is dropped whole.
    ev(s4, 'post_tool_use', { cwd: proj, tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, tool_response: { stdout: '[main abcdef3] Fix the half line\n…[truncated 999 chars]' } });
    // A Read step's output is never loaded.
    ev(s4, 'post_tool_use', { cwd: proj, tool_name: 'Read', tool_input: { file_path: `${proj}/a.js` }, tool_response: { file: 'x' } });
    const rows2 = eventRows(t.ctx, s4, 0, Date.now() + 1000);
    expect(rows2.some((r) => r.tool === 'Read')).toBe(false);
    expect(rows2.find((r) => r.tool === 'Bash')?.stdout).not.toMatch(/abcdef3/);
    // A stored error with no line break keeps its first 4,000 characters (so the error still shows); a payload that isn't
    // JSON is skipped.
    ev(s4, 'tool_failure', { cwd: proj, tool_name: 'Bash', tool_input: { command: 'npm test' }, error: `Exit code 1 ${'z'.repeat(9000)}` });
    t.ctx.db.prepare("INSERT INTO events (ts, session_id, project, agent, kind, summary, payload) VALUES (?, ?, 'demo', 'main', 'tool_failure', 'x', 'not json')").run(Date.now(), s4);
    const rows3 = eventRows(t.ctx, s4, 0, Date.now() + 1000);
    expect(rows3.filter((r) => r.kind === 'tool_failure').map((r) => r.error.length)).toEqual([4000]);
  });

  it("the student's own words are shown; the browser's time zone is used", async () => {
    const r = (await post({ session: sid, words: 'stuck in the build', parts: ['words'], tz: 'Asia/Tokyo' })).json();
    expect(r.text).toContain('> stuck in the build');
    expect((await post({ session: sid, tz: 'Not/AZone' })).statusCode).toBe(200);
    // Words on one line longer than the 20,000 looked at are cut plainly, not lost (masking hides the long line itself).
    const long = (await post({ session: sid, words: 'x'.repeat(25_000), parts: ['words'] })).json();
    expect(long.counts.words).toBe(1);
    expect(long.text).toContain('## What I am stuck on');
  });

  it('keeps the gathered pieces for a while, so typing only rebuilds the page', async () => {
    piecesKept.ms = 60_000;
    const first = (await post({ session: sid, parts: ['tried'] })).json().text;
    ev(sid, 'post_tool_use', { cwd: proj, tool_name: 'Bash', tool_input: { command: 'echo kept-out' }, tool_response: { stdout: '' } });
    expect((await post({ session: sid, parts: ['tried'] })).json().text).toBe(first);
    piecesKept.ms = 0;
    expect((await post({ session: sid, parts: ['tried'] })).json().text).toContain('echo kept-out');
  });

  it('keeps only the parts chosen, and refuses bad input', async () => {
    const r = await post({ session: sid, parts: ['errors'] });
    expect(r.json().text).toContain('## Errors still open');
    expect(r.json().text).not.toContain('## My last prompts');
    expect((await post({ session: sid, parts: ['nope'] })).statusCode).toBe(400);
    expect((await post({ session: 'x' })).statusCode).toBe(400);
    expect((await post({ session: crypto.randomUUID() })).json()).toEqual({ error: 'No packet for that session' });
    expect((await app.inject({ method: 'POST', url: '/api/office-hours', headers: { cookie: t.cookie }, payload: { session: sid } })).statusCode).toBe(403);
  });

  it("a fixed error isn't open; with the log gone the prompts come from CodeWorks' own events", async () => {
    ev(sid, 'post_tool_use', { cwd: proj, tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: 'Tests 3 passed' } });
    const other = crypto.randomUUID();
    ev(other, 'session_start', { cwd: proj });
    ev(other, 'prompt', { cwd: proj, prompt: `please fix it ${KEY}` });
    const a = (await post({ session: sid })).json().text;
    expect(a).not.toContain('## Errors still open');
    const b = (await post({ session: other })).json().text;
    expect(b).toContain('> please fix it');
    expect(b).not.toContain(KEY.slice(14, 40));
  });

  it('refuses another box, and a folder that is not a project', async () => {
    const box = crypto.randomUUID();
    ev(box, 'session_start', { cwd: proj }, { host: 'otherbox' });
    expect((await post({ session: box })).statusCode).toBe(400);
    const folder = crypto.randomUUID();
    ev(folder, 'session_start', { cwd: os.tmpdir() });
    expect((await post({ session: folder })).json().error).toMatch(/isn't in a project folder/);
    const hidden = crypto.randomUUID();
    t.ctx.sessions.setHidden(hidden, true);
    ev(hidden, 'session_start', { cwd: proj });
    expect((await post({ session: hidden })).json().error).toMatch(/hidden session/);
  });

  it('a project inside a bigger repository, with no .git of its own, gets no git part', async () => {
    const inner = crypto.randomUUID();
    ev(inner, 'session_start', { cwd: path.join(path.dirname(proj), 'inner') });
    const r = (await post({ session: inner })).json();
    expect(r.counts.git).toBe(0);
    expect(r.text).not.toContain('## Where the project is');
  });
});
