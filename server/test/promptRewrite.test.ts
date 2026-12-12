import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { promptRewriteRoutes } from '../src/routes/promptRewrite.js';
import { MAX_REWRITE_CHARS, MAX_RUNNING, REWRITE_TIMEOUT_MS, parseRewrite, promptRewriter, rewriteArgs, rewriteInput, RewriteError } from '../src/services/promptRewrite.js';
import type { SessionView } from '../src/lib/state.js';
import { SECOND } from '../src/services/accounts.js';
import type { RunClaude } from '../src/services/mods/types.js';
import { makeCtx, type TestCtx } from './testctx.js';

// A stand-in for Claude throughout: no test here ever starts the real `claude`.
type Call = { args: string[]; o: Parameters<RunClaude>[1]; cwdExisted: boolean; cwdEmpty: boolean };
let calls: Call[] = [];
let answer: (call: Call) => Promise<{ code: number; stdout: string; stderr: string }>;
let exam = false;
const ok = (rewrite: string) => ({ code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: '', structured_output: { rewrite } }), stderr: '' });

let t: TestCtx;
let app: FastifyInstance;
let tmp: string;
const SID = 'rw-session-1';

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrewrite-')));
  t = makeCtx();
  const run: RunClaude = async (args, o) => {
    const c: Call = { args, o, cwdExisted: !!o?.cwd && fs.existsSync(o.cwd), cwdEmpty: !!o?.cwd && fs.readdirSync(o.cwd).length === 0 };
    calls.push(c);
    return answer(c);
  };
  app = await buildApp(t.ctx, [promptRewriteRoutes({ run, tmpRoot: () => tmp, examOn: () => exam })]);
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: SID, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: tmp } });
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { calls = []; exam = false; answer = async () => ok('Add a notes column to the parts table.'); });

const auth = () => ({ cookie: t.cookie, 'x-csrf-token': t.csrf });
const post = (text: unknown, id = SID) => app.inject({ method: 'POST', url: `/api/sessions/${id}/rewrite`, payload: { text }, headers: auth() });

describe('the rewrite command', () => {
  it('is print mode on Sonnet with no tools, no MCP, no slash commands, nothing saved, hooks off and user settings kept', () => {
    const a = rewriteArgs();
    const val = (flag: string) => a[a.indexOf(flag) + 1];
    expect(a[0]).toBe('-p');
    expect(val('--model')).toBe('sonnet');
    expect(val('--tools')).toBe('');
    expect(a).toContain('--strict-mcp-config');
    expect(a).toContain('--disable-slash-commands');
    expect(a).toContain('--no-session-persistence');
    expect(val('--permission-mode')).toBe('dontAsk'); // never the user settings' bypass, with hooks off
    expect(val('--setting-sources')).toBe('user');
    expect(JSON.parse(val('--settings'))).toEqual({ disableAllHooks: true });
    expect(val('--output-format')).toBe('json');
    expect(JSON.parse(val('--json-schema')).required).toEqual(['rewrite']);
    // Never the flags that would drop the user settings (and the off-limits guard with them) or add anything.
    for (const f of ['--restricted', '--safe-mode', '--plugin-dir', '--add-dir', '--mcp-config', '--dangerously-skip-permissions', '--resume', '--continue']) expect(a).not.toContain(f);
  });

  it('frames the text between marker lines, so a box starting with / is never a command', () => {
    const inp = rewriteInput('/clear then fix it');
    expect(inp.startsWith('/')).toBe(false);
    const m = /BEGIN PROMPT (\w+)/.exec(inp)![1];
    expect(inp).toContain(`BEGIN PROMPT ${m}\n/clear then fix it\nEND PROMPT ${m}`);
    expect(rewriteInput('/clear then fix it')).not.toBe(inp); // a fresh marker each time
  });
});

describe('POST /api/sessions/:id/rewrite', () => {
  it('needs the login and CSRF token', async () => {
    expect((await app.inject({ method: 'POST', url: `/api/sessions/${SID}/rewrite`, payload: { text: 'x' } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: `/api/sessions/${SID}/rewrite`, payload: { text: 'x' }, headers: { cookie: t.cookie } })).statusCode).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('sends only the text, on the input, from a fresh empty folder that is removed after, with the time limit and the process group', async () => {
    const r = await post('add notes colum to parts\r\ntable');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ text: 'Add a notes column to the parts table.' });
    expect(calls).toHaveLength(1);
    const c = calls[0];
    expect(c.args).toEqual(rewriteArgs());
    expect(c.args.join(' ')).not.toContain('notes colum'); // never on the command line
    expect(c.o?.input).toContain('add notes colum to parts\ntable');
    expect(c.o?.timeoutMs).toBe(REWRITE_TIMEOUT_MS);
    expect(c.o?.group).toBe(true);
    expect(c.cwdExisted && c.cwdEmpty).toBe(true);
    expect(path.dirname(c.o!.cwd!)).toBe(tmp);
    expect(fs.existsSync(c.o!.cwd!)).toBe(false);
    // The session's own account: a Main session runs without CLAUDE_CONFIG_DIR.
    expect(c.o?.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it('refuses an empty box, too much text, an unknown session and an exam, without asking Claude', async () => {
    expect((await post('   ')).statusCode).toBe(400);
    expect((await post(42)).statusCode).toBe(400);
    expect((await post('a'.repeat(MAX_REWRITE_CHARS + 1))).statusCode).toBe(413);
    expect((await post('hello', 'no-such-session')).statusCode).toBe(404);
    exam = true;
    const r = await post('hello');
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatch(/exam/);
    expect(calls).toHaveLength(0);
  });

  it('runs one rewrite at a time per session', async () => {
    let release!: () => void;
    answer = () => new Promise((res) => { release = () => res(ok('first')); });
    const first = post('one');
    await new Promise((r) => setTimeout(r, 20));
    const second = await post('two');
    expect(second.statusCode).toBe(409);
    release();
    expect((await first).json()).toEqual({ text: 'first' });
    answer = async () => ok('again');
    expect((await post('three')).json()).toEqual({ text: 'again' });
  });

  it('keeps errors tidy: timeout, Claude errors, unreadable answers, a run that throws', async () => {
    answer = async () => ({ code: 124, stdout: '', stderr: '(timed out)' });
    let r = await post('x');
    expect(r.statusCode).toBe(504);
    expect(r.json().error).toMatch(/within a minute.*left as it was/);
    answer = async () => ({ code: 1, stdout: JSON.stringify({ is_error: true, result: 'Claude AI usage limit reached|1765000000' }), stderr: '' });
    r = await post('x');
    expect(r.statusCode).toBe(502);
    expect(r.json().error).toMatch(/out of usage/);
    answer = async () => ({ code: 1, stdout: 'garbage', stderr: 'boom' });
    expect((await post('x')).json().error).toMatch(/couldn't be read/);
    answer = async () => { throw new Error('spawn failed'); };
    r = await post('x');
    expect(r.statusCode).toBe(500);
    expect(r.json().error).not.toContain('spawn failed');
    // A run that threw leaves no folder behind and doesn't hold the session.
    expect(fs.readdirSync(tmp).filter((n) => n.startsWith('cw-rewrite-'))).toEqual([]);
    answer = async () => ok('fine');
    expect((await post('x')).statusCode).toBe(200);
  });
});

describe('parseRewrite', () => {
  it('takes only the rewrite field, without control characters', () => {
    expect(parseRewrite(ok('  line one\r\nline\u0007 two  '), 'Main')).toBe('line one\nline two');
    expect(parseRewrite({ code: 0, stdout: `noise\n${ok('last line').stdout}`, stderr: '' }, 'Main')).toBe('last line');
  });
  it('refuses an empty or missing rewrite, and a sign-in problem says so', () => {
    expect(() => parseRewrite(ok('  '), 'Main')).toThrow(RewriteError);
    expect(() => parseRewrite({ code: 0, stdout: JSON.stringify({ is_error: false, result: 'hi' }), stderr: '' }, 'Main')).toThrow(/no rewrite/);
    expect(() => parseRewrite({ code: 1, stdout: JSON.stringify({ is_error: true, result: 'Not logged in · Please run /login' }), stderr: '' }, 'claude2')).toThrow(/claude2 Claude account needs signing in/);
  });
});

describe('the rewrite service', () => {
  const view = (id: string, extra: Partial<SessionView> = {}) => ({ id, ...extra }) as SessionView;
  const seen: Array<Parameters<RunClaude>[1]> = [];
  const held: Array<() => void> = [];
  const run: RunClaude = (_args, o) => { seen.push(o); return new Promise((res) => {
    const done = () => res(ok('done'));
    held.push(done);
    o?.signal?.addEventListener('abort', () => res({ code: 130, stdout: '', stderr: '(cancelled)' }));
  }); };
  beforeEach(() => { seen.length = 0; held.length = 0; });
  const rw = () => promptRewriter({ run, tmpRoot: () => tmp, examOn: () => false });

  it("runs on the session's own account: claude2 sets its folder; a session on another box runs as Main", async () => {
    const r = rw();
    const a = r.rewrite(view('c2', { account: '2' }), 'x');
    const b = r.rewrite(view('box', { account: '2', host: 'otherbox' }), 'y');
    await new Promise((res) => setTimeout(res, 10));
    held.forEach((f) => f());
    await Promise.all([a, b]);
    expect(seen[0]?.env?.CLAUDE_CONFIG_DIR).toBe(SECOND.dir);
    expect(seen[1]?.env?.CLAUDE_CONFIG_DIR).toBeUndefined();
  });

  it('stops the run when the page goes away, and frees the session at once', async () => {
    const r = rw();
    const ac = new AbortController();
    const p = r.rewrite(view('s1'), 'x', ac.signal);
    await new Promise((res) => setTimeout(res, 10));
    expect(r.busy('s1')).toBe(true);
    ac.abort();
    await expect(p).rejects.toMatchObject({ status: 499 });
    expect(r.busy('s1')).toBe(false);
    expect(seen[0]?.signal).toBe(ac.signal);
  });

  it(`runs at most ${MAX_RUNNING} rewrites at once across sessions`, async () => {
    const r = rw();
    const ps = Array.from({ length: MAX_RUNNING }, (_, i) => r.rewrite(view(`m${i}`), 'x'));
    await new Promise((res) => setTimeout(res, 10));
    await expect(r.rewrite(view('one-more'), 'x')).rejects.toMatchObject({ status: 429 });
    held.forEach((f) => f());
    await Promise.all(ps);
    expect(seen).toHaveLength(MAX_RUNNING);
  });
});
