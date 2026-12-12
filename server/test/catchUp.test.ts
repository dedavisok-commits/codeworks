import { describe, it, expect, beforeAll, afterAll, afterEach, onTestFinished, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import catchUpRoutes, { MAX_IDS } from '../src/routes/catchUp.js';
import { todoTracker } from '../src/services/todo.js';
import { FLOOR_SLACK_MS, STEP_IDS, catchUpRead, fillKept, floorId, forgetKept, homeLimits, keptRowsOf, rowsOf, scanned, SLACK_MS } from '../src/services/catchUp.js';
import { commitLines, commitsFrom, countsOf, errorsFrom, failedKind, filesFrom, relPath, type CatchRow, type CatchUp } from '../src/lib/catchUp.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The catch-up card: what CodeWorks saw a session do while the owner was away. Invented stand-ins only.

const row = (r: Partial<CatchRow>): CatchRow => ({
  ts: 0, agent: 'main', kind: 'post_tool_use', summary: '', tool: '', file: '', command: '', stdout: '', error: '', interrupt: false, ...r,
});

describe('files changed', () => {
  it("each file once, relative to the session's folder, with its number of edits and its last time", () => {
    const rows = [
      row({ ts: 1, tool: 'Edit', file: '/work/demo/src/a.ts' }),
      row({ ts: 2, tool: 'Write', file: '/work/demo/README.md', agent: 'Explore:abc' }), // a helper's edit counts too
      row({ ts: 3, tool: 'MultiEdit', file: '/work/demo/src/a.ts' }),
      row({ ts: 4, tool: 'NotebookEdit', file: '/elsewhere/n.ipynb' }),
    ];
    expect(filesFrom(rows, '/work/demo')).toEqual({
      files: [{ path: 'src/a.ts', edits: 2, at: 3 }, { path: 'README.md', edits: 1, at: 2 }, { path: '/elsewhere/n.ipynb', edits: 1, at: 4 }],
      count: 3,
    });
  });

  it('leaves out reads, failed edits and the step checklist itself', () => {
    const rows = [
      row({ tool: 'Read', file: '/work/demo/a.ts' }),
      row({ kind: 'tool_failure', tool: 'Edit', file: '/work/demo/b.ts' }),
      row({ tool: 'Edit', file: '/work/demo/.codeworks/task-1.md' }),
    ];
    expect(filesFrom(rows, '/work/demo', new Set(['/work/demo/.codeworks/task-1.md'])).count).toBe(0);
  });

  it('a path outside the folder, or with no folder, stays whole', () => {
    expect(relPath('/work/other/x.ts', '/work/demo')).toBe('/work/other/x.ts');
    expect(relPath('/work/demo/x.ts', '')).toBe('/work/demo/x.ts');
    expect(relPath('/work/demo', '/work/demo')).toBe('/work/demo');
  });
});

describe('commits', () => {
  it("from git's own commit line, each once, from any of the session's git commands", () => {
    const rows = [
      row({ ts: 5, tool: 'Bash', command: 'git add -A && git commit -m "Add the card"', stdout: '[night/catchup 1a2b3c4] Add the card\n 3 files changed' }),
      row({ ts: 6, tool: 'Bash', command: 'git commit --amend --no-edit', stdout: '[main (root-commit) 9f8e7d6c] First\n' }),
      row({ ts: 7, tool: 'Bash', command: 'cd x && git cherry-pick 1a2b3c4', stdout: '[night/catchup 1a2b3c4] Add the card' }), // the same hash again
      row({ ts: 8, tool: 'Bash', command: 'git commit -m x', stdout: '[detached HEAD 0abcdef] On a detached head', agent: 'general-purpose:a1' }),
    ];
    expect(commitsFrom(rows)).toEqual([
      { hash: '1a2b3c4', branch: 'night/catchup', message: 'Add the card', at: 5 },
      { hash: '9f8e7d6c', branch: 'main', message: 'First', at: 6 },
      { hash: '0abcdef', branch: 'detached HEAD', message: 'On a detached head', at: 8 },
    ]);
  });

  it("never from a command that isn't git, or one that failed", () => {
    expect(commitsFrom([
      row({ tool: 'Bash', command: 'cat log.txt', stdout: '[main 1a2b3c4] looks like a commit' }),
      row({ kind: 'tool_failure', tool: 'Bash', command: 'git commit -m x', stdout: '[main 1a2b3c4] x' }),
      row({ tool: 'Bash', command: 'legit run', stdout: '[main 1a2b3c4] x' }),
    ])).toEqual([]);
  });

  it('masks a secret in a commit message', () => {
    const [c] = commitsFrom([row({ tool: 'Bash', command: 'git commit -m x', stdout: '[main 1a2b3c4] Use token=supersecretvalue123 for the call' })]);
    expect(c.message).not.toContain('supersecretvalue123');
  });
});

describe('errors', () => {
  const fail = (ts: number, command: string, error: string, extra: Partial<CatchRow> = {}) => row({ ts, kind: 'tool_failure', tool: 'Bash', command, error, ...extra });

  it('a failed test or build counts, by the Error inbox rule', () => {
    expect(failedKind('npx vitest run', 'Exit code 1\nFAIL src/a.test.ts')).toBe('test');
    expect(failedKind('npx tsc --noEmit', 'Exit code 2\nsrc/a.ts(3,1): error TS2304: x')).toBe('build');
    expect(failedKind('grep -r foo .', 'Exit code 1')).toBeNull(); // not a test or build
    expect(failedKind('npx vitest run', 'Permission denied')).toBeNull(); // refused, not a failure of the code
    expect(failedKind('npx vitest run && git push', 'Exit code 1\n Tests  12 passed (12)\nfatal: no remote')).toBeNull(); // the tests passed
  });

  it('the same error again adds to its count; a later pass of the same kind marks it passed later; failing again clears that', () => {
    const rows = [
      fail(1, 'npx vitest run', 'Exit code 1\nFAIL src/a.test.ts > adds\nAssertionError: expected 1 to be 2'),
      fail(2, 'npx vitest run', 'Exit code 1\nFAIL src/a.test.ts > adds\nAssertionError: expected 1 to be 2'),
      row({ ts: 3, tool: 'Bash', command: 'npx vitest run' }),
      fail(4, 'npx tsc --noEmit', 'Exit code 2\nsrc/a.ts(3,1): error TS2304: Cannot find name x'),
    ];
    const e = errorsFrom(rows, '/work/demo');
    expect(e).toEqual([
      { kind: 'test', message: 'FAIL src/a.test.ts > adds', count: 2, at: 2, passedLater: true, otherPassedLater: false },
      { kind: 'build', message: 'src/a.ts(3,1): error TS2304: Cannot find name x', count: 1, at: 4, passedLater: false, otherPassedLater: false },
    ]);
    const again = errorsFrom([...rows, row({ ts: 5, tool: 'Bash', command: 'npx tsc --noEmit' }), fail(6, 'npx tsc --noEmit', 'Exit code 2\nsrc/a.ts(3,1): error TS2304: Cannot find name x')], '/work/demo');
    expect(again[1]).toMatchObject({ kind: 'build', count: 2, at: 6, passedLater: false });
  });

  it('only the same command passing again marks it passed later; another test run passing says so but leaves it open', () => {
    const e = errorsFrom([
      fail(1, 'npx vitest run test/a.test.ts', 'Exit code 1\nFAIL test/a.test.ts > adds'),
      row({ ts: 2, tool: 'Bash', command: 'npx vitest run test/b.test.ts' }), // a narrower, different run
    ], '/w');
    expect(e[0]).toMatchObject({ passedLater: false, otherPassedLater: true });
    expect(countsOf({ since: 0, until: 3, steps: [], files: [], fileCount: 0, commits: [], helpers: [], answers: [], errors: e }).errorsOpen).toBe(1);
    const again = errorsFrom([
      fail(1, 'npx vitest run test/a.test.ts', 'Exit code 1\nFAIL test/a.test.ts > adds'),
      row({ ts: 2, tool: 'Bash', command: 'npx  vitest run test/a.test.ts ' }), // the same command (spacing aside)
    ], '/w');
    expect(again[0]).toMatchObject({ passedLater: true });
  });

  it("Esc, a helper's run and other commands don't count; Claude stopping with an error or exiting does", () => {
    const e = errorsFrom([
      fail(1, 'npx vitest run', 'Exit code 1\nFAIL x', { interrupt: true }),
      fail(2, 'npx vitest run', 'Exit code 1\nFAIL x', { agent: 'general-purpose:a1' }),
      fail(3, 'ls nothing', 'Exit code 2\nNo such file'),
      row({ ts: 4, kind: 'stop_failure', summary: 'Stopped with an error: API Error: overloaded' }),
      row({ ts: 5, kind: 'cw_session_failed', summary: 'Claude exited unexpectedly' }),
    ], '/work/demo');
    expect(e).toEqual([
      { kind: 'claude', message: 'Stopped with an error: API Error: overloaded', count: 1, at: 4, passedLater: false, otherPassedLater: false },
      { kind: 'claude', message: 'Claude exited unexpectedly', count: 1, at: 5, passedLater: false, otherPassedLater: false },
    ]);
  });

  it('a failure with nothing but its exit code says the command', () => {
    expect(errorsFrom([fail(1, 'npm test', 'Exit code 1')], '/w')[0].message).toBe('$ npm test');
  });
});

/* ---------------- the routes, over real stored events ---------------- */

const MIN = 60_000;
const S = 'ca7c0001-0000-4000-8000-000000000001';
const Q = 'ca7c0002-0000-4000-8000-000000000002'; // a session with nothing in the window
let t: TestCtx;
let app: FastifyInstance;
let tmp: string;
let demo: string;
let taskFile: string;
/** Two hours ago, on the minute: every event of the test is at T + some minutes. */
const T = Math.floor(Date.now() / MIN) * MIN - 2 * 60 * MIN;
const at = (min: number) => T + min * MIN;
const ev = (id: string, min: number, kind: string, payload: Record<string, unknown> = {}, agent = 'main') =>
  t.ctx.sessions.ingest({ ts: at(min), session_id: id, project: 'demo', agent, kind, summary: kind === 'stop_failure' ? 'Stopped with an error: API Error: overloaded' : kind, payload });
const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });
/** How long ago minute `min` was, as the device sends it. */
const ago = (min: number) => Math.max(0, Date.now() - at(min));

beforeAll(async () => {
  t = makeCtx();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwcatch-')));
  demo = path.join(tmp, 'demo');
  fs.mkdirSync(path.join(demo, '.codeworks'), { recursive: true });
  taskFile = path.join(demo, '.codeworks', `task-${S.slice(0, 8)}.md`);
  t.ctx.snapshot.projects = [{ name: 'demo', path: demo, root: tmp }];
  todoTracker(t.ctx);
  app = await buildApp(t.ctx, [catchUpRoutes]);

  ev(S, 0, 'session_start', { cwd: demo, source: 'startup' });
  t.ctx.sessions.get(S)!.taskFile = taskFile;
  ev(Q, 0, 'session_start', { cwd: demo, source: 'startup' });
  ev(S, 1, 'prompt', { prompt: 'build it' });
  const write = (md: string, min: number) => { fs.writeFileSync(taskFile, md); fs.utimesSync(taskFile, new Date(at(min)), new Date(at(min))); };
  write('- [ ] Write the parser\n- [ ] Build the route\n- [ ] Test it\n', 2);
  ev(S, 2, 'post_tool_use', { tool_name: 'Write', tool_input: { file_path: taskFile } });
  // Before the owner left (minute 10): one edit and the first step ticked.
  ev(S, 5, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: path.join(demo, 'early.ts') } });
  ev(S, 3, 'subagent_start', { agent_id: 'h0', agent_type: 'Explore' }, 'Explore:h0'); // a helper that finished before he left
  ev(S, 4, 'subagent_stop', { agent_id: 'h0', agent_type: 'Explore' }, 'Explore:h0');
  write('- [x] Write the parser\n- [ ] Build the route\n- [ ] Test it\n', 6);
  ev(S, 6, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: taskFile } });
  // While he was away (minutes 10 to 60).
  ev(S, 15, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: path.join(demo, 'src', 'route.ts') } });
  ev(S, 16, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: path.join(demo, 'src', 'route.ts') } });
  ev(S, 17, 'pre_tool_use', { tool_name: 'Agent', tool_use_id: 'tu1', tool_input: { description: 'Write the route tests', subagent_type: 'general-purpose' } });
  ev(S, 17, 'subagent_start', { agent_id: 'h1', agent_type: 'general-purpose' }, 'general-purpose:h1');
  ev(S, 20, 'post_tool_use', { tool_name: 'Write', tool_input: { file_path: path.join(demo, 'test', 'route.test.ts') } }, 'general-purpose:h1');
  ev(S, 25, 'subagent_stop', { agent_id: 'h1', agent_type: 'general-purpose' }, 'general-purpose:h1');
  ev(S, 30, 'tool_failure', { tool_name: 'Bash', tool_input: { command: 'npx vitest run' }, error: 'Exit code 1\nFAIL test/route.test.ts > answers\nAssertionError: expected 404 to be 200' });
  ev(S, 32, 'post_tool_use', { tool_name: 'Bash', tool_input: { command: 'npx vitest run' }, tool_response: { stdout: ' Tests  3 passed (3)', stderr: '' } });
  write('- [x] Write the parser\n- [x] Build the route\n- [ ] Test it\n', 33);
  ev(S, 33, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: taskFile } });
  ev(S, 35, 'post_tool_use', { tool_name: 'Bash', tool_input: { command: 'git add -A && git commit -m "Build the route"' }, tool_response: { stdout: '[main 7c0ffee] Build the route\n 2 files changed', stderr: '' } });
  ev(S, 40, 'post_tool_use', { tool_name: 'Read', tool_input: { file_path: path.join(demo, 'src', 'other.ts') } });
  ev(S, 50, 'stop_failure', { error: 'API Error: overloaded' });
  // An Ask AI answer recorded while he was away, and one before.
  const ask = path.join(demo, '.codeworks', `ask-${S.slice(0, 8)}.json`);
  const q = (id: string, text: string, min: number) => ({
    id, text, askedAt: at(min - 1), status: 'answered', round: 1, want: 'ask', roundAt: at(min - 1),
    answers: [{ text: 'Because.', at: at(min), round: 1, question: text, helper: false }],
  });
  fs.writeFileSync(ask, JSON.stringify({ v: 1, next: 3, questions: [q('q1', 'Why port 7600?', 8), q('q2', 'Is the route   done?', 45)] }));
  // After he came back (minute 60): not part of the card.
  ev(S, 70, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: path.join(demo, 'late.ts') } });
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('GET /api/sessions/:id/catchup', () => {
  it('everything between when the owner last looked and when he came back, and nothing outside it', async () => {
    const r = await get(`/api/sessions/${S}/catchup?ago=${ago(10)}&upto=${ago(60)}`);
    expect(r.statusCode).toBe(200);
    const c = r.json().catchUp as CatchUp;
    expect(c.since).toBeGreaterThanOrEqual(at(10) - 5_000);
    expect(c.since).toBeLessThanOrEqual(at(10) + 5_000);
    expect(c.steps).toEqual([{ n: 2, text: 'Build the route', at: at(33) }]);
    expect(c.files).toEqual([
      { path: 'src/route.ts', edits: 2, at: at(16) },
      { path: 'test/route.test.ts', edits: 1, at: at(20) },
    ]);
    expect(c.fileCount).toBe(2);
    expect(c.commits).toEqual([{ hash: '7c0ffee', branch: 'main', message: 'Build the route', at: at(35) }]);
    expect(c.helpers).toEqual([{ type: 'general-purpose', description: 'Write the route tests', startedAt: at(17), stoppedAt: at(25) }]);
    expect(c.answers).toEqual([{ id: 'q2', question: 'Is the route done?', at: at(45) }]);
    expect(c.errors).toEqual([
      { kind: 'test', message: 'FAIL test/route.test.ts > answers', count: 1, at: at(30), passedLater: true, otherPassedLater: false },
      { kind: 'claude', message: 'Stopped with an error: API Error: overloaded', count: 1, at: at(50), passedLater: false, otherPassedLater: false },
    ]);
  });

  it('up to now when the device sends no upto', async () => {
    const c = (await get(`/api/sessions/${S}/catchup?ago=${ago(65)}`)).json().catchUp as CatchUp;
    expect(c.files.map((f) => f.path)).toEqual(['late.ts']);
    expect(c.steps).toEqual([]);
  });

  it('refuses a bad window and an unknown session', async () => {
    expect((await get(`/api/sessions/${S}/catchup`)).statusCode).toBe(400);
    expect((await get(`/api/sessions/${S}/catchup?ago=-5`)).statusCode).toBe(400);
    expect((await get(`/api/sessions/${S}/catchup?ago=1000&upto=2000`)).statusCode).toBe(400); // came back before he left
    expect((await get('/api/sessions/nope/catchup?ago=1000')).statusCode).toBe(404);
  });

  it('needs the sign-in', async () => {
    expect((await app.inject({ method: 'GET', url: `/api/sessions/${S}/catchup?ago=1000` })).statusCode).toBe(401);
  });
});

describe("GET /api/catchup (Home's lines)", () => {
  it('the counts for each session asked, from its own moment to now; an unknown session is left out', async () => {
    const r = await get(`/api/catchup?ids=${S},${Q},nope&ago=${ago(10)},${ago(10)},1000`);
    expect(r.statusCode).toBe(200);
    const items = r.json().items;
    expect(Object.keys(items).sort()).toEqual([S, Q].sort());
    expect(items[S]).toMatchObject({ steps: 1, files: 3, commits: 1, helpers: 1, answers: 1, errors: 2, errorsOpen: 1 });
    expect(items[Q]).toMatchObject({ steps: 0, files: 0, commits: 0, helpers: 0, answers: 0, errors: 0, errorsOpen: 0 });
  });

  it('refuses lists that differ in length, too many sessions, or a bad id', async () => {
    expect((await get(`/api/catchup?ids=${S}&ago=1,2`)).statusCode).toBe(400);
    expect((await get(`/api/catchup?ids=a%20b&ago=1`)).statusCode).toBe(400);
    const many = Array.from({ length: MAX_IDS + 1 }, (_, i) => `s${i}`);
    expect((await get(`/api/catchup?ids=${many.join(',')}&ago=${many.map(() => '1').join(',')}`)).statusCode).toBe(400);
    expect((await get('/api/catchup')).json()).toMatchObject({ items: {} });
  });
});

describe('a "last looked" older than 30 days', () => {
  // Events are kept 30 days. A device that last looked longer ago than that (the tablet left in a drawer) asks with an
  // ago over 30 days: it reads as 30 days, and never costs the other sessions their lines.
  const MONTH = 30 * 86_400_000;
  it("the card reads it as 30 days", async () => {
    const r = await get(`/api/sessions/${S}/catchup?ago=${31 * 86_400_000}&upto=${ago(60)}`);
    expect(r.statusCode).toBe(200);
    const c = r.json().catchUp as CatchUp;
    expect(r.json().now - c.since).toBe(MONTH);
    expect(c.files.map((f) => f.path)).toContain('src/route.ts');
  });

  it("Home's lines: that session reads as 30 days, and a bad time leaves out only its own session", async () => {
    forgetKept(t.ctx);
    const r = await get(`/api/catchup?ids=${S},${Q}&ago=${40 * 86_400_000},x`);
    expect(r.statusCode).toBe(200);
    const items = r.json().items;
    expect(Object.keys(items)).toEqual([S]);
    expect(r.json().now - items[S].since).toBe(MONTH);
    expect(items[S]).toMatchObject({ files: 4, commits: 1 });
  });
});

describe('a read never walks what came before the window, and never stalls the server', () => {
  const L = 'ca7c0004-0000-4000-8000-000000000004';
  const M = 'ca7c0005-0000-4000-8000-000000000005';
  const saved = { ...homeLimits };
  afterEach(() => { Object.assign(homeLimits, saved); vi.restoreAllMocks(); });
  /** Where each read of the card's query started (its "id >" bound). */
  const starts = (c: TestCtx) => {
    const seen: number[] = [];
    const prepare = c.ctx.db.prepare.bind(c.ctx.db);
    vi.spyOn(c.ctx.db, 'prepare').mockImplementation(((sql: string) => {
      const st = prepare(sql);
      if (!sql.includes('WHERE session_id = ? AND id > ? AND id <= ?')) return st;
      const all = st.all.bind(st);
      return Object.assign(Object.create(st), { all: (...a: unknown[]) => { seen.push(Number(a[1])); return all(...a); } });
    }) as typeof c.ctx.db.prepare);
    return seen;
  };

  it('starts at the first event stored in the window (less an hour), not at the first event the session ever had', async () => {
    // A session with a long history (its own store): a thousand events three days ago, then two in the last minutes.
    const c = makeCtx();
    onTestFinished(() => c.cleanup());
    const edit = (ts: number, f: string) => c.ctx.sessions.ingest({ ts, session_id: L, project: 'demo', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Edit', tool_input: { file_path: path.join(demo, f) } } });
    const old = Date.now() - 3 * 86_400_000;
    for (let i = 0; i < 1000; i++) edit(old + i, `old${i}.ts`);
    const lastOld = Number((c.ctx.db.prepare('SELECT max(id) AS id FROM events WHERE session_id = ?').get(L) as { id: number }).id);
    edit(Date.now() - 60_000, 'new1.ts');
    edit(Date.now() - 60_000, 'new2.ts');
    const since = Date.now() - 10 * 60_000;
    expect(floorId(c.ctx, since)).toBe(lastOld);
    expect(floorId(c.ctx, old + FLOOR_SLACK_MS)).toBeLessThan(lastOld - 990);
    expect(floorId(c.ctx, Date.now() + 2 * FLOOR_SLACK_MS)).toBe(lastOld + 2); // nothing after it: the newest id
    const seen = starts(c);
    expect(rowsOf(c.ctx, L, since, Date.now()).map((r) => path.basename(r.file))).toEqual(['new1.ts', 'new2.ts']);
    expect(keptRowsOf(c.ctx, L, since, Date.now()).map((r) => path.basename(r.file))).toEqual(['new1.ts', 'new2.ts']);
    expect(seen).toEqual([lastOld, lastOld]);
    // A window that reaches back to them still gets them all.
    expect(rowsOf(c.ctx, L, old - 1, Date.now())).toHaveLength(1002);
  });

  it("a box's event stored late with an old time never moves the start past what was stored before it", () => {
    // A box that couldn't be reached for hours catches up: its log copy hands in an event with its line's own (old) time,
    // stored after this box's edits from the last three hours.
    const c = makeCtx();
    onTestFinished(() => c.cleanup());
    const B = 'ca7c0006-0000-4000-8000-000000000006';
    const now = Date.now();
    const edit = (ts: number, f: string, id = L, host?: string) => c.ctx.sessions.ingest({ ts, session_id: id, project: 'demo', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Edit', tool_input: { file_path: path.join(demo, f) } }, ...(host ? { host } : {}) });
    edit(now - 5 * 3_600_000, 'before.ts'); // before the window and its hour of slack
    for (let i = 0; i < 10; i++) edit(now - 3 * 3_600_000 + i * 12 * 60_000, `e${i}.ts`); // 3 h ago to 1 h 12 min ago
    edit(now - 3.2 * 3_600_000, 'late.ts', B, 'box1');
    const since = now - 2.5 * 3_600_000;
    const want = ['e3.ts', 'e4.ts', 'e5.ts', 'e6.ts', 'e7.ts', 'e8.ts', 'e9.ts'];
    expect(rowsOf(c.ctx, L, since, now).map((r) => path.basename(r.file))).toEqual(want);
    expect(keptRowsOf(c.ctx, L, since, now, now).map((r) => path.basename(r.file))).toEqual(want);
    // The box's own session still gets its late event, and the start is this box's last event before the window.
    expect(rowsOf(c.ctx, B, now - 4 * 3_600_000, now).map((r) => path.basename(r.file))).toEqual(['late.ts']);
    const first = Number((c.ctx.db.prepare("SELECT min(id) AS id FROM events WHERE session_id = ?").get(L) as { id: number }).id);
    expect(floorId(c.ctx, since)).toBe(first);
    expect(floorId(c.ctx, now - 6 * 3_600_000 + FLOOR_SLACK_MS)).toBe(0); // nothing of this box's before it: from the start
  });

  it('a moment older than every event kept starts just before the oldest one, so Home reads it in one step', () => {
    // A tablet left off for 30 days: the old events are gone, and the ids carried on growing (as after the nightly prune).
    const c = makeCtx();
    onTestFinished(() => c.cleanup());
    c.ctx.db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('events', 20000000)").run();
    const now = Date.now();
    for (let i = 0; i < 20; i++) c.ctx.sessions.ingest({ ts: now - 3_600_000 + i, session_id: L, project: 'demo', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Edit', tool_input: { file_path: path.join(demo, `f${i}.ts`) } } });
    expect(Number((c.ctx.db.prepare('SELECT min(id) AS id FROM events').get() as { id: number }).id)).toBe(20_000_001);
    const since = now - 30 * 86_400_000;
    expect(floorId(c.ctx, since)).toBe(20_000_000);
    const seen = starts(c);
    expect(fillKept(c.ctx, L, since, now, STEP_IDS)).toBe(true); // all read in the first step
    expect(seen).toEqual([20_000_000]);
    expect(keptRowsOf(c.ctx, L, since, now, now)).toHaveLength(20);
  });

  it("with none of this box's own events before the moment, the start is just before the first one stored after it", () => {
    // Before the window: only a box's event. In it: this box's edits, then a box's event stored late with an older time
    // than all of them (the first in the window by time, the last by id).
    const c = makeCtx();
    onTestFinished(() => c.cleanup());
    const B = 'ca7c0006-0000-4000-8000-000000000006';
    const now = Date.now();
    const edit = (ts: number, f: string, id = L, host?: string) => c.ctx.sessions.ingest({ ts, session_id: id, project: 'demo', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Edit', tool_input: { file_path: path.join(demo, f) } }, ...(host ? { host } : {}) });
    const since = now - 3 * 3_600_000;
    edit(now - 10 * 3_600_000, 'old.ts', B, 'box1');
    const old = Number((c.ctx.db.prepare('SELECT max(id) AS id FROM events').get() as { id: number }).id);
    expect(floorId(c.ctx, since)).toBe(old); // nothing after the moment yet: the newest id
    for (let i = 0; i < 5; i++) edit(now - 2 * 3_600_000 + i * 60_000, `e${i}.ts`);
    edit(now - 2.5 * 3_600_000, 'late.ts', B, 'box1');
    expect(floorId(c.ctx, since)).toBe(old);
    expect(rowsOf(c.ctx, L, since, now).map((r) => path.basename(r.file))).toEqual(['e0.ts', 'e1.ts', 'e2.ts', 'e3.ts', 'e4.ts']);
    expect(keptRowsOf(c.ctx, L, since, now, now).map((r) => path.basename(r.file))).toEqual(['e0.ts', 'e1.ts', 'e2.ts', 'e3.ts', 'e4.ts']);
    expect(rowsOf(c.ctx, B, since, now).map((r) => path.basename(r.file))).toEqual(['late.ts']);
  });

  it("a box's clock up to an hour ahead: its event in the window is still read", () => {
    // The box's event was stored between this box's edits of 100 and 80 minutes ago, stamped 50 minutes ahead.
    const c = makeCtx();
    onTestFinished(() => c.cleanup());
    const B = 'ca7c0006-0000-4000-8000-000000000006';
    const now = Date.now();
    const edit = (ts: number, f: string, id = L, host?: string) => c.ctx.sessions.ingest({ ts, session_id: id, project: 'demo', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Edit', tool_input: { file_path: path.join(demo, f) } }, ...(host ? { host } : {}) });
    edit(now - 3 * 3_600_000, 'a.ts');
    edit(now - 100 * 60_000, 'b.ts');
    edit(now - 40 * 60_000, 'ahead.ts', B, 'box1');
    edit(now - 80 * 60_000, 'c.ts');
    const since = now - 45 * 60_000;
    expect(rowsOf(c.ctx, B, since, now).map((r) => path.basename(r.file))).toEqual(['ahead.ts']);
    expect(keptRowsOf(c.ctx, B, since, now, now).map((r) => path.basename(r.file))).toEqual(['ahead.ts']);
  });

  it("Home's read lets other work run between its steps, and gives what a read in one go gives", async () => {
    for (let i = 0; i < 40; i++) t.ctx.sessions.ingest({ ts: Date.now() - 5 * 60_000 + i, session_id: M, project: 'demo', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Edit', tool_input: { file_path: path.join(demo, `m${i}.ts`) } } });
    const v = t.ctx.sessions.get(M)!;
    const since = Date.now() - 10 * 60_000;
    forgetKept(t.ctx);
    homeLimits.stepIds = 5;
    let ticks = 0;
    let on = true;
    const tick = () => { if (on) { ticks++; setImmediate(tick); } };
    setImmediate(tick);
    const now = Date.now();
    const { cards, later } = await catchUpRead(t.ctx, [{ v, since }], now);
    on = false;
    expect(later).toEqual([]);
    expect(ticks).toBeGreaterThan(3);
    forgetKept(t.ctx);
    homeLimits.stepIds = saved.stepIds;
    const whole = await catchUpRead(t.ctx, [{ v, since }], now);
    expect(cards.get(M)).toEqual(whole.cards.get(M));
    expect(cards.get(M)!.fileCount).toBe(40);
  });

  it('a request out of time names the sessions it left for the next ask, which reads them first', async () => {
    const asks = [{ v: t.ctx.sessions.get(S)!, since: at(10) }, { v: t.ctx.sessions.get(Q)!, since: at(10) }];
    forgetKept(t.ctx);
    let clock = 0;
    homeLimits.budgetMs = 100;
    // Each look at the clock is 200 ms later: the first session uses the whole budget.
    const first = await catchUpRead(t.ctx, asks, Date.now(), () => (clock += 200));
    expect([...first.cards.keys()]).toEqual([S]);
    expect(first.later).toEqual([Q]);
    const second = await catchUpRead(t.ctx, asks, Date.now(), () => (clock += 200));
    expect([...second.cards.keys()]).toEqual([Q]);
    expect(second.later).toEqual([S]);
    // Over the route: what was left is named, and the web keeps its line meanwhile.
    homeLimits.budgetMs = 0;
    const r = (await get(`/api/catchup?ids=${S},${Q}&ago=${ago(10)},${ago(10)}`)).json();
    expect(Object.keys(r.items).length + r.later.length).toBe(2);
    expect(r.later).toHaveLength(1);
  });
});

describe("Home's asks read only what is new", () => {
  const R = 'ca7c0003-0000-4000-8000-000000000003';
  const evR = (min: number, kind: string, payload: Record<string, unknown>) => ev(R, min, kind, payload);
  const homeOf = async (agoMs: number) => {
    const before = scanned.rows;
    const r = await get(`/api/catchup?ids=${R}&ago=${agoMs}`);
    expect(r.statusCode).toBe(200);
    return { item: r.json().items[R], read: scanned.rows - before };
  };

  it('a second ask reads no stored event again and says the same; a third reads only the one stored since', async () => {
    forgetKept(t.ctx);
    evR(0, 'session_start', { cwd: demo, source: 'startup' });
    evR(12, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: path.join(demo, 'r1.ts') } });
    evR(13, 'pre_tool_use', { tool_name: 'Bash', tool_input: { command: 'npx vitest run' } });
    evR(14, 'tool_failure', { tool_name: 'Bash', tool_input: { command: 'npx vitest run' }, error: 'Exit code 1\nFAIL r.test.ts > x' });
    evR(15, 'post_tool_use', { tool_name: 'Bash', tool_input: { command: 'git commit -m r' }, tool_response: { stdout: '[main 1234abc] r\n 1 file changed' } });
    const first = await homeOf(ago(10));
    expect(first.read).toBe(3);
    expect(first.item).toMatchObject({ files: 1, commits: 1, errors: 1, errorsOpen: 1 });
    // A minute later the device asks again from the same moment (a few ms off, as its clock and the trip make it).
    const second = await homeOf(ago(10) + 3);
    expect(second.read).toBe(0);
    expect({ ...second.item, since: 0 }).toEqual({ ...first.item, since: 0 });
    // Something new: only that is read.
    evR(20, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: path.join(demo, 'r2.ts') } });
    evR(21, 'pre_tool_use', { tool_name: 'Read', tool_input: { file_path: path.join(demo, 'r2.ts') } });
    const third = await homeOf(ago(10));
    expect(third.read).toBe(1);
    expect(third.item).toMatchObject({ files: 2, commits: 1, errors: 1 });
  });

  it('gives what a fresh read gives, and reads afresh for a moment farther back than it kept', () => {
    forgetKept(t.ctx);
    const now = Date.now();
    const fresh = rowsOf(t.ctx, S, at(10), now);
    expect(keptRowsOf(t.ctx, S, at(10), now, now)).toEqual(fresh);
    expect(keptRowsOf(t.ctx, S, at(10) - SLACK_MS / 2, now, now)).toEqual(rowsOf(t.ctx, S, at(10) - SLACK_MS / 2, now)); // within the slack: kept
    const before = scanned.rows;
    expect(keptRowsOf(t.ctx, S, at(0), now, now)).toEqual(rowsOf(t.ctx, S, at(0), now));
    expect(scanned.rows - before).toBeGreaterThan(0);
    // A later end of the window is cut in memory, as the card's own read cuts it.
    expect(keptRowsOf(t.ctx, S, at(10), at(60), now)).toEqual(rowsOf(t.ctx, S, at(10), at(60)));
  });

  it('only commit lines are kept of what git printed', () => {
    expect(commitLines('Switched\n[main 1a2b3c4] Add it\n 3 files changed\n[main (root-commit) 9f8e7d6] First')).toBe('[main 1a2b3c4] Add it\n[main (root-commit) 9f8e7d6] First');
    expect(commitLines('nothing here')).toBe('');
  });

  it('a later read searches the session index from the last id, never the time index', () => {
    const plan = (t.ctx.db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM events WHERE session_id = ? AND id > ? AND id <= ? AND +ts > ? AND +ts <= ?`)
      .all(R, 1, 2, 0, 1) as Array<{ detail: string }>).map((r) => r.detail).join(' ');
    expect(plan).toContain('events_session (session_id=? AND id>? AND id<?)');
  });
});

describe('countsOf', () => {
  it('adds up the errors and counts those not passed later', () => {
    const c: CatchUp = {
      since: 0, until: 1, steps: [], files: [], fileCount: 7, commits: [], helpers: [], answers: [],
      errors: [{ kind: 'test', message: 'a', count: 3, at: 1, passedLater: true, otherPassedLater: false }, { kind: 'claude', message: 'b', count: 1, at: 1, passedLater: false, otherPassedLater: false }],
    };
    expect(countsOf(c)).toEqual({ steps: 0, files: 7, commits: 0, helpers: 0, answers: 0, errors: 4, errorsOpen: 1 });
  });
});
