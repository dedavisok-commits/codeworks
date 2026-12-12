import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import { hasSandbox, setSandboxForTests } from '../../src/lib/commandRunner.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { GRADING_ASSUMPTIONS as A } from '../../src/features/autograding/assumptions.js';
import { matches, parseGrading, shellLine } from '../../src/features/autograding/file.js';
import { Grader, feedbackText, graderFor } from '../../src/features/autograding/grader.js';
import { scoreEntries } from '../../src/features/autograding/handin.js';
import { makeSnapshot, dropSnapshot } from '../../src/features/autograding/snapshot.js';
import { copiedSet, pinnedDigest } from '../../src/features/autograding/pinned.js';
import { depChanges } from '../../src/features/done-gate/deps.js';
import { makeScratch } from '../../src/lib/tmpSweep.js';
import { loadGrade, stores as gradeStores, updateGrade } from '../../src/features/autograding/store.js';
import { browserHeaders, setFeature, setGroup, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { timeOf } from '../helpers/timing.js';

// Autograding: the grading file, the approved copy, the runs, the score record, the copies, the CSV, the timer, the off state.
// cd server && NODE_ENV=test npx vitest run test/features/autograding.test.ts
let tmp: string;
let project: string;
let t: TestCtx;
let app: FastifyInstance;
let restoreEdition: (() => void) | null = null;
let wasVia: ((r: ViaReq) => boolean) | null = null;

const good = (extra: Record<string, unknown> = {}) => JSON.stringify({
  schema: 1, title: 'Sorting', tests: [
    { title: 'the program exists', command: ['sh', 'tests/exists.sh'], points: 2 },
    { title: 'sorts 3 2 1', kind: 'output', command: ['sh', '-c', 'echo 3 2 1'], expect: '1 2 3', match: 'exact', points: 3 },
    { title: 'says hello', kind: 'output', command: ['sh', '-c', 'echo hello world'], expect: 'hello', points: 5 },
  ], ...extra,
});
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: project, encoding: 'utf8' }).trim();
const write = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true }); fs.writeFileSync(path.join(project, rel), text); };
const q = () => encodeURIComponent(project);
const req = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: browserHeaders(t) });
const sessionReq = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
const status = async () => (await req('GET', `/api/autograding?project=${q()}`)).json();
const approve = async () => { const s = await status(); return req('POST', '/api/autograding/approve', { project, hash: s.file.hash, depsHash: s.deps.hash }); };
/** Starts a run as the person does and waits for it to end. */
const runNow = async () => {
  const r = await req('POST', '/api/autograding/run', { project });
  expect(r.statusCode, r.body).toBe(200);
  const run = graderFor(t.ctx).runs.current(project);
  if (run) await run.done;
  return (await status()).runs[0];
};

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwgrade-')));
  const root = path.join(tmp, 'roots'); fs.mkdirSync(root);
  project = path.join(root, 'sorting'); fs.mkdirSync(project);
  restoreEdition = setEditionForTests('home');
  t = makeCtx([root]);
  wasVia = setViaApacheForTests(viaTestHeader);
  const f = await loadFeatures(t.ctx);
  expect(f.problems.filter((p) => /autograding/.test(p))).toEqual([]);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
  await startFeatureServices(t.ctx);
  git('init', '-q', '-b', 'main');
  write('main.py', 'print("hi")\n');
  write('tests/exists.sh', 'test -f main.py\n');
  write('grading.json', good());
  git('add', '-A'); git('commit', '-q', '-m', 'start');
}, 60_000);
afterAll(async () => {
  setSandboxForTests(null); setCallingPane(null); setViaApacheForTests(wasVia);
  await stopFeatures(); restoreEdition?.(); await app?.close(); await t?.cleanup();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
}, 60_000);

describe('the grading file', () => {
  it('reads a good file and refuses a shell line, odd kinds, duplicate titles and nested repeats, in the teacher\'s words', () => {
    expect(parseGrading(good())).toMatchObject({ file: { title: 'Sorting', tests: [{ points: 2, timeout: 30, kind: 'command' }, { match: 'exact' }, { match: 'included' }] } });
    const bad = (tests: unknown[]) => parseGrading(JSON.stringify({ schema: 1, title: 'x', tests }));
    expect(bad([{ title: 'a', command: 'make test | tee out' }])).toMatchObject({ problem: expect.stringMatching(/not a shell line/) });
    expect(bad([{ title: 'a', command: [] }])).toHaveProperty('problem');
    expect(bad([{ title: 'a', command: ['x\0y'] }])).toHaveProperty('problem');
    expect(bad([{ title: 'a', kind: 'weird', command: ['x'] }])).toHaveProperty('problem');
    expect(bad([{ title: 'a', command: ['x'] }, { title: 'a', command: ['y'] }])).toMatchObject({ problem: expect.stringMatching(/used twice/) });
    expect(bad([{ title: 'a', command: ['x'], timeout: 9999 }])).toHaveProperty('problem');
    expect(bad([{ title: 'a', command: ['x'], points: 1.5 }])).toHaveProperty('problem');
    expect(bad([{ title: 'a', kind: 'output', command: ['x'] }])).toHaveProperty('problem'); // no expect
    for (const re of ['(a+)+$', '(.*)*x', '(a|a)*b']) expect(bad([{ title: 'a', kind: 'output', command: ['x'], expect: re, match: 'regex' }]), re).toMatchObject({ problem: expect.stringMatching(/hang a run/) });
    expect(bad([{ title: 'a', kind: 'output', command: ['x'], expect: '(', match: 'regex' }])).toHaveProperty('problem');
    expect(bad([{ title: 'a', kind: 'output', command: ['x'], expect: '^ok \\d+$', match: 'regex' }])).toHaveProperty('file');
    expect(parseGrading('{')).toHaveProperty('problem');
    expect(parseGrading('[]')).toHaveProperty('problem');
    expect(parseGrading(JSON.stringify({ schema: 2, title: 'x', tests: [] }))).toHaveProperty('problem');
    expect(parseGrading(JSON.stringify({ schema: 1, title: 'x', tests: Array.from({ length: 41 }, (_, i) => ({ title: `t${i}`, command: ['x'] })) }))).toHaveProperty('problem');
    expect(parseGrading(JSON.stringify({ schema: 1, title: 'x', tests: Array.from({ length: 11 }, (_, i) => ({ title: `t${i}`, command: ['x'], timeout: 120 })) }))).toMatchObject({ problem: expect.stringMatching(/add up to/) }); // 1320 s over the 1200 s total
  });
  it('turns words into a line the shell reads as plain text', () => {
    expect(shellLine(['echo', "it's", '$(touch x)', 'a b', '; rm -rf /'])).toBe(`'echo' 'it'\\''s' '$(touch x)' 'a b' '; rm -rf /'`);
    expect(execFileSync('sh', ['-c', shellLine(['printf', '%s|', "it's", '$(echo pwned)', '`id`', '*'])], { encoding: 'utf8' })).toBe("it's|$(echo pwned)|`id`|*|");
  });
  it('compares output three ways, stops a pattern that never ends, and cuts long text first', async () => {
    expect(await matches({ match: 'exact', expect: '1 2 3' }, '1 2 3\r\n\n')).toEqual({ ok: true, why: '' });
    expect((await matches({ match: 'exact', expect: '1 2 3' }, '3 2 1\n')).ok).toBe(false);
    expect((await matches({ match: 'exact', expect: '1 2 3' }, '1 2 3\n', true)).ok).toBe(false); // output was cut: it can't be the exact text
    expect((await matches({ match: 'included', expect: 'ok' }, 'all ok here')).ok).toBe(true);
    expect((await matches({ match: 'regex', expect: '^ok \\d+$' }, 'x\nok 12\ny')).ok).toBe(true);
    const big = 'a'.repeat(1024 * 1024) + '!';
    const ms = await timeOf(() => matches({ match: 'regex', expect: '^(a|b)x$' }, big));
    // Patterns the early filter does not catch: a worker with a deadline stops them, and the test fails with a reason.
    for (const re of ['((a)+)+$', '(?:(a)+)+$', '((?:a)+)+$', '.*.*.*.*.*.*X']) {
      expect(parseGrading(JSON.stringify({ schema: 1, title: 'x', tests: [{ title: 'a', kind: 'output', command: ['x'], expect: re, match: 'regex' }] })), re).toHaveProperty('file');
      const t0 = Date.now();
      const r = await matches({ match: 'regex', expect: re }, `${'a'.repeat(40)}!${'a'.repeat(40)}`);
      expect(r, re).toEqual({ ok: false, why: 'the pattern took too long' });
      expect(Date.now() - t0, re).toBeLessThan(3000);
    }
    expect(ms).toBeLessThan(500);
    expect((await matches({ match: 'regex', expect: 'z' }, big)).ok).toBe(false);
  });
  it('finds a pattern in the summary at the end of a long output, as an included test does', async () => {
    const long = `${'progress line\n'.repeat(1500)}ALL PASSED\n`; // about 21,000 characters, the summary last
    expect((await matches({ match: 'included', expect: 'ALL PASSED' }, long)).ok).toBe(true);
    expect(await matches({ match: 'regex', expect: '^ALL PASSED$' }, long)).toEqual({ ok: true, why: '' });
    expect((await matches({ match: 'regex', expect: '^NOT HERE$' }, long)).ok).toBe(false);
  });
  it('never reads a line cut by the end window as a whole line', async () => {
    // The last 16,384 characters begin inside "NOT ALL PASSED": the piece "ALL PASSED" is not a line of the output.
    const tail = `ALL PASSED\n${'y\n'.repeat(8186)}z`;
    expect(tail.length).toBe(16_384);
    const long = `${'p\n'.repeat(9000)}NOT ${tail}`;
    expect((await matches({ match: 'regex', expect: '^ALL PASSED$' }, long)).ok).toBe(false);
    // A window that starts right after a line end keeps its first line.
    expect((await matches({ match: 'regex', expect: '^ALL PASSED$' }, `${'p\n'.repeat(9000)}${tail}`)).ok).toBe(true);
  });
  it('never reads a line cut by the start window as a whole line either', async () => {
    // The first 16,384 characters end inside the real line "Result: 10", right after "Result: 1".
    const long = `${'p\n'.repeat(8186)}ab\nResult: 10\n${'x\n'.repeat(100)}`;
    expect(long.slice(0, 16_384).endsWith('\nResult: 1')).toBe(true);
    expect((await matches({ match: 'regex', expect: '^Result: 1$' }, long)).ok).toBe(false);
    expect((await matches({ match: 'regex', expect: '^Result: 10$' }, long)).ok).toBe(true);
  });
  it('still finds a pattern without ^ or $ in one huge line, where no window holds a line end', async () => {
    const long = `start\n{"x":"${'a'.repeat(20_000)}","numFailedTests":0}`;
    expect(await matches({ match: 'regex', expect: '"numFailedTests":0' }, long)).toEqual({ ok: true, why: '' });
    expect(await matches({ match: 'regex', expect: '"x":"[^"]{3}' }, long)).toEqual({ ok: true, why: '' }); // ^ inside a class is no anchor
    expect((await matches({ match: 'regex', expect: '^start$' }, long)).ok).toBe(true); // a whole line in the start window
    // An anchored pattern can't pass from a window that is one cut piece of a line.
    expect((await matches({ match: 'regex', expect: '"numFailedTests":0}$' }, long)).ok).toBe(false);
  });
});

describe('who may do what', () => {
  it('lets a signed-in session read the status, but approve, run, timer, name and CSV are the person\'s alone', async () => {
    expect((await sessionReq('GET', `/api/autograding?project=${q()}`)).statusCode).toBe(200);
    for (const [url, body] of [['/api/autograding/approve', {}], ['/api/autograding/run', {}], ['/api/autograding/stop', {}], ['/api/autograding/timer', { on: true }], ['/api/autograding/name', { name: 'x' }]] as const) {
      const r = await sessionReq('POST', url, { project, ...body });
      expect(r.statusCode, url).toBe(403);
      expect(r.json().error).toMatch(/Only you can/);
    }
    expect((await sessionReq('GET', `/api/autograding/csv?project=${q()}`)).statusCode).toBe(403);
    setCallingPane(async () => ({ tmux: 'cw-demo-1', id: 'S' }));
    try {
      expect((await req('POST', '/api/autograding/run', { project })).statusCode).toBe(403); // from a Claude session's own program
      expect((await req('POST', '/api/autograding/approve', { project })).statusCode).toBe(403);
    } finally { setCallingPane(null); }
  });
  it('has no route that takes a score, and runs nothing before the person approves', async () => {
    const routes = app.printRoutes({ commonPrefix: false });
    expect(routes).not.toMatch(/autograding\/(score|result|grade|set)/);
    for (const url of ['/api/autograding/score', '/api/autograding/result', '/api/autograding/grade']) expect((await req('POST', url, { project, score: 100 })).statusCode).toBe(404);
    const r = await req('POST', '/api/autograding/run', { project });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/Approve grading.json first/);
    expect(fs.existsSync(path.join(project, '.codeworks/grade'))).toBe(false);
  });
  it('shows the exact file and the points, and refuses an approval of a file that changed after it was shown', async () => {
    const s = await status();
    expect(s.file).toMatchObject({ exists: true, outOf: 10, problem: null });
    expect(s.file.tests.map((x: { title: string }) => x.title)).toEqual(['the program exists', 'sorts 3 2 1', 'says hello']);
    expect(s.deps.files).toContain('tests/exists.sh');
    if (!hasSandbox()) return;
    const stale = await req('POST', '/api/autograding/approve', { project, hash: 'f'.repeat(64), depsHash: s.deps.hash });
    expect(stale.statusCode).toBe(409);
    expect((await req('POST', '/api/autograding/approve', { project, hash: s.file.hash, depsHash: 'f'.repeat(64) })).statusCode).toBe(409);
    expect((await req('POST', '/api/autograding/approve', { project })).statusCode).toBe(400);
  });
  it('approves and runs nothing at all without a sandbox', async () => {
    setSandboxForTests(false);
    try {
      const s = await status();
      expect(s.sandbox).toBe(false);
      expect(s.warnings.join(' ')).toMatch(/no sandbox/);
      const r = await req('POST', '/api/autograding/approve', { project, hash: s.file.hash, depsHash: s.deps.hash });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/no sandbox/);
    } finally { setSandboxForTests(null); }
  });
});

describe.runIf(hasSandbox())('a run', () => {
  it('runs the approved tests, scores them from the exit codes, and tells the student which failed and why', async () => {
    expect((await approve()).statusCode).toBe(200);
    const run = await runNow();
    expect(run).toMatchObject({ state: 'complete', score: 7, outOf: 10, source: 'manual', sandboxed: true, dirty: false });
    expect(run.commit).toBe(git('rev-parse', 'HEAD'));
    expect(run.tests.map((x: { state: string }) => x.state)).toEqual(['passed', 'failed', 'passed']);
    expect(run.tests[1].reason).toMatch(/not exactly the expected text; expected "1 2 3", got "3 2 1"/);
    expect(run.gradingHash).toMatch(/^[0-9a-f]{64}$/);
    expect(run.testsHash).toMatch(/^[0-9a-f]{64}$/);
    const fb = fs.readFileSync(path.join(project, '.codeworks/grade/feedback.md'), 'utf8');
    expect(fb).toMatch(/2 of 3 tests pass \(7 of 10 points\)/);
    expect(fb).toMatch(/Failed: sorts 3 2 1: .*expected "1 2 3", got "3 2 1"/);
    expect(fb).toContain(A.words);
    expect(fb).toMatch(/Changing it changes nothing/);
    const res = JSON.parse(fs.readFileSync(path.join(project, '.codeworks/grade/result.json'), 'utf8'));
    expect(res).toMatchObject({ notAGrade: true, words: A.words, run: { score: 7, outOf: 10 }, resultHash: run.resultHash });
    expect((await req('GET', `/api/autograding/verify?project=${q()}`)).json().copy).toBe('matches');
  });

  it('builds the CSV from CodeWorks\' record, with the typed name guarded for a spreadsheet', async () => {
    expect((await req('POST', '/api/autograding/name', { project, name: '=HYPERLINK("http://x.invalid")' })).statusCode).toBe(200);
    const r = await req('GET', `/api/autograding/csv?project=${q()}`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    const lines = r.body.split('\r\n');
    expect(lines[0]).toBe('name,assignment,score,out of,commit,tests hash,date,as run on');
    expect(lines[1]).toContain(`"'=HYPERLINK(""http://x.invalid"")"`);
    expect(lines[1]).toContain(',7,10,');
    expect(lines[1]).toContain(git('rev-parse', 'HEAD'));
    expect(lines[1].endsWith(`,${A.asRunOn}`)).toBe(true);
    expect(lines).toHaveLength(3); // header, one row, closing line end
    expect((await req('POST', '/api/autograding/name', { project, name: 'a\nb' })).statusCode).toBe(400);
  });

  it('cannot be forged by writing the files: an edited copy changes no score, and the check says so', async () => {
    const f = path.join(project, '.codeworks/grade/result.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.run.score = 10; j.run.tests.forEach((x: { state: string; earned: number; points: number }) => { x.state = 'passed'; x.earned = x.points; });
    fs.writeFileSync(f, JSON.stringify(j));
    fs.writeFileSync(path.join(project, '.codeworks/grade/feedback.md'), '10 of 10 tests pass');
    const v = (await req('GET', `/api/autograding/verify?project=${q()}`)).json();
    expect(v.copy).toBe('changed');
    expect((await status()).runs[0].score).toBe(7);
    expect((await req('GET', `/api/autograding/csv?project=${q()}`)).body.split('\r\n')[1]).toContain(',7,10,');
    expect(scoreEntries(t.ctx, project, git('rev-parse', 'HEAD'))!.find((e) => e.name === 'score.json')!.data.toString()).toContain('"score": 7');
    fs.rmSync(f);
    expect((await req('GET', `/api/autograding/verify?project=${q()}`)).json().copy).toBe('missing');
  });

  it('runs the approved copy when grading.json is edited, and flags it', async () => {
    write('grading.json', JSON.stringify({ schema: 1, title: 'Sorting', tests: [{ title: 'always', command: ['true'], points: 100 }] }));
    const s = await status();
    expect(s.differs).toBe(true);
    expect(s.warnings.join(' ')).toMatch(/changed after you approved it/);
    const run = await runNow();
    expect(run).toMatchObject({ score: 7, outOf: 10 }); // the approved tests, not the edit
    expect(run.warnings.join(' ')).toMatch(/differs from the approved copy/);
    write('grading.json', good());
  });

  it('does not run when a file a command runs was edited, gives no score, and offers no CSV', async () => {
    write('tests/exists.sh', 'exit 0\n'); // the student (or Claude) softened the test script
    const s = await status();
    expect(s.deps.changed.join(' ')).toMatch(/tests\/exists\.sh changed since you approved/);
    const run = await runNow();
    expect(run.state).toBe('incomplete');
    expect(run.tests.every((x: { state: string }) => x.state === 'not-run')).toBe(true);
    expect(run.score).toBe(0);
    expect(run.warnings.join(' ')).toMatch(/Approve again/);
    expect((await req('GET', `/api/autograding/csv?project=${q()}`)).statusCode).toBe(409);
    expect(fs.readFileSync(path.join(project, '.codeworks/grade/feedback.md'), 'utf8')).toMatch(/did not finish, so there is no score/);
    write('tests/exists.sh', 'test -f main.py\n');
    expect((await approve()).statusCode).toBe(200); // the person can approve what they see now
    expect((await runNow()).state).toBe('complete');
  });

  it('stops a test at its time limit and marks it failed, and stops the whole run on request', async () => {
    write('grading.json', JSON.stringify({ schema: 1, title: 'T', tests: [{ title: 'loops', command: ['sh', '-c', 'while true; do :; done'], timeout: 1, points: 4 }, { title: 'ok', command: ['true'], points: 1 }] }));
    expect((await approve()).statusCode).toBe(200);
    const run = await runNow();
    expect(run.state).toBe('complete');
    expect(run.tests[0]).toMatchObject({ state: 'failed', earned: 0, reason: expect.stringMatching(/longer than 1 seconds/) });
    expect(run.score).toBe(1);
    write('grading.json', JSON.stringify({ schema: 1, title: 'T', tests: [{ title: 'sleeps', command: ['sleep', '30'], timeout: 60, points: 1 }] }));
    await approve();
    const started = await req('POST', '/api/autograding/run', { project });
    expect(started.statusCode).toBe(200);
    expect(started.json().joined).toBe(false);
    expect((await req('POST', '/api/autograding/run', { project })).json().joined).toBe(true); // one run at a time per project
    await new Promise((r) => setTimeout(r, 400));
    expect((await req('POST', '/api/autograding/stop', { project })).json().stopped).toBe(true);
    await graderFor(t.ctx).runs.current(project)?.done;
    const last = (await status()).runs[0];
    expect(last.state).toBe('incomplete');
    expect(last.tests[0].state).toBe('not-run');
  }, 30_000);

  it('a CodeWorks stop waits for the run it cancels, so the run\'s copy of the project is removed', async () => {
    write('grading.json', JSON.stringify({ schema: 1, title: 'T', tests: [{ title: 'sleeps', command: ['sleep', '30'], timeout: 60, points: 1 }] }));
    await approve();
    const copies = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('cw-grade-'));
    expect(copies()).toEqual([]);
    expect((await req('POST', '/api/autograding/run', { project })).statusCode).toBe(200);
    for (let i = 0; i < 100 && !copies().length; i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300));
    expect(copies()).toHaveLength(1);
    expect((await setGroup(app, t, 'edu', false)).statusCode).toBe(200); // stops the service, as a shutdown does
    try {
      expect(graderFor(t.ctx).runs.size).toBe(0);
      expect(copies()).toEqual([]);
      // A copy left by an earlier CodeWorks that stopped mid-run (hours old) goes when the service starts again.
      const left = makeScratch('cw-grade-'); // made as a run makes its copy
      const long = new Date(Date.now() - 7 * 3600_000); fs.utimesSync(left, long, long);
    } finally { expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200); }
    expect(copies()).toEqual([]);
  }, 30_000);

  it('does not let a test reach the network, other projects, CodeWorks\' own folders or its environment', async () => {
    write('secret.txt', 'x');
    write('grading.json', JSON.stringify({ schema: 1, title: 'T', tests: [
      { title: 'write', command: ['sh', '-c', 'echo hi > new.txt'], points: 1 },
      { title: 'env', kind: 'output', command: ['sh', '-c', 'env'], expect: 'CODEWORKS|ANTHROPIC', match: 'regex', points: 1 },
      { title: 'net', command: ['sh', '-c', 'exec 3<>/dev/tcp/127.0.0.1/7600'], points: 1 },
    ] }));
    await approve();
    const run = await runNow();
    expect(run.tests.map((x: { state: string }) => x.state)).toEqual(['failed', 'failed', 'failed']); // read-only project, scrubbed environment, no network
    expect(fs.existsSync(path.join(project, 'new.txt'))).toBe(false);
  });
});

describe.runIf(hasSandbox())('the timer', () => {
  it('starts a run only when approved, files changed, the gap passed and nothing else runs', async () => {
    write('grading.json', good());
    expect((await req('POST', '/api/autograding/timer', { project, on: true, minutes: 2 })).statusCode).toBe(400); // under the minimum gap
    await approve();
    const on = await req('POST', '/api/autograding/timer', { project, on: true, minutes: A.timerMinMinutes });
    expect(on.json().timer).toMatchObject({ on: true, minutes: A.timerMinMinutes });
    const g = graderFor(t.ctx);
    const base = Date.now() + 10 * 60_000;
    updateGrade(project, (s) => { s.lastRunAt = Date.now() - 1000; });
    expect(await g.tick(Date.now() + 1000)).toEqual([]); // the gap has not passed
    write('main.py', 'print("hello")\n'); // a change
    expect(await g.tick(base)).toEqual([project]);
    await g.runs.current(project)?.done;
    expect((await status()).runs[0]).toMatchObject({ source: 'timer', state: 'complete', dirty: true });
    expect(await g.tick(base + 20 * 60_000)).toEqual([]); // nothing changed since that run began
    write('main.py', 'print("changed again")\n');
    expect(await g.tick(base + 30 * 60_000)).toEqual([project]);
    await g.runs.current(project)?.done;
    await req('POST', '/api/autograding/timer', { project, on: false });
    write('main.py', 'print("third")\n');
    expect(await g.tick(base + 60 * 60_000)).toEqual([]); // off
    expect(loadGrade(project).timer.on).toBe(false);
  });
  it('starts no run after the service was stopped, even from a timer pass already going', async () => {
    write('grading.json', good());
    await approve();
    await req('POST', '/api/autograding/timer', { project, on: true, minutes: A.timerMinMinutes });
    write('main.py', 'print("after stop")\n');
    updateGrade(project, (s) => { s.lastRunAt = 0; });
    const other = new Grader(t.ctx); // its own timer and runs, as the service's would be
    const stop = other.start(3600_000);
    const pass = other.tick(Date.now() + 60 * 60_000); // reading the fingerprint when the stop lands
    await stop();
    expect(await pass).toEqual([]);
    expect(other.runs.size).toBe(0);
    await req('POST', '/api/autograding/timer', { project, on: false });
  });
});

describe.runIf(hasSandbox())('what the approval covers, and what ran', () => {
  const listed = (extra: Record<string, unknown> = {}) => JSON.stringify({ schema: 1, title: 'Listed', files: ['tests/'], tests: [{ title: 'script', command: ['sh', 'tests/exists.sh'], points: 2 }, { title: 'work', command: ['sh', '-c', 'grep -q print main.py'], points: 3 }], ...extra });
  it('covers exactly the teacher\'s listed folder, whole: the student\'s own edits never stop grading', async () => {
    write('grading.json', listed());
    write('main.py', 'print("hi")\n');
    const s = await status();
    expect(s.deps.explicit).toBe(true);
    expect(Object.keys(s.deps.hashes)).toContain('tests/exists.sh');
    expect(Object.keys(s.deps.hashes)).not.toContain('main.py');
    expect(s.warnings.join(' ')).not.toMatch(/no "files" list/);
    expect((await approve()).statusCode).toBe(200);
    write('main.py', 'print("hi there")\n# edited after the approval\n');
    const run = await runNow();
    expect(run).toMatchObject({ state: 'complete', score: 5, outOf: 5 });
    write('tests/extra.sh', 'exit 0\n'); // a new file in the covered folder
    expect((await status()).deps.changed.join(' ')).toMatch(/tests\/extra\.sh is new since you approved/);
    const blocked = await runNow();
    expect(blocked.state).toBe('incomplete');
    fs.rmSync(path.join(project, 'tests/extra.sh'));
    expect((await runNow()).state).toBe('complete');
  });
  it('hashes the approval from the files a run copies: ignored files and empty folders never block a run', async () => {
    write('.gitignore', '__pycache__/\n');
    write('grading.json', listed());
    write('tests/__pycache__/x.pyc', 'junk');
    fs.mkdirSync(path.join(project, 'tests/sub'), { recursive: true });
    git('add', '-A'); git('commit', '-q', '-m', 'ignore');
    const s = await status();
    expect(Object.keys(s.deps.hashes).join(' ')).not.toMatch(/__pycache__|tests\/sub/);
    expect((await approve()).statusCode).toBe(200);
    write('tests/__pycache__/y.pyc', 'more junk'); // made after the approval, as pytest would
    expect((await runNow()).state).toBe('complete');
  });
  it('a listed entry a run never copies (ignored by git, or empty) is the same at approval and at run time: it never blocks a run', async () => {
    write('.gitignore', '__pycache__/\ndata/\nnotes.txt\n');
    write('data/big.csv', '1,2,3\n');
    write('notes.txt', 'the teacher\'s notes, ignored\n');
    fs.mkdirSync(path.join(project, 'blank'), { recursive: true });
    write('grading.json', listed({ files: ['tests/', 'data/', 'notes.txt', 'blank'] }));
    git('add', '-A'); git('commit', '-q', '-m', 'ignored entries');
    expect((await approve()).statusCode).toBe(200);
    const run = await runNow();
    expect(run.warnings.join(' ')).not.toMatch(/new since you approved/);
    expect(run).toMatchObject({ state: 'complete', score: 5 });
    write('grading.json', listed());
    fs.rmSync(path.join(project, 'blank'), { recursive: true, force: true });
    git('add', '-A'); git('commit', '-q', '-m', 'back');
  });
  it('warns, with no list, that the files the commands name are covered; refuses a link in the list', async () => {
    write('grading.json', good());
    expect((await status()).warnings.join(' ')).toMatch(/no "files" list/);
    write('grading.json', listed());
    fs.symlinkSync('/etc/hostname', path.join(project, 'tests/link.txt'));
    const s = await status();
    expect(s.deps.problems.join(' ')).toMatch(/link/);
    const r = await req('POST', '/api/autograding/approve', { project, hash: s.file.hash, depsHash: s.deps.hash });
    expect(r.statusCode).toBe(400);
    fs.rmSync(path.join(project, 'tests/link.txt'));
    expect((await approve()).statusCode).toBe(200);
  });
  it('shows a covered file on request, and only a covered one', async () => {
    const ok = await req('GET', `/api/autograding/view?project=${q()}&path=tests/exists.sh`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().text).toContain('main.py');
    expect((await req('GET', `/api/autograding/view?project=${q()}&path=main.py`)).statusCode).toBe(404);
    expect((await req('GET', `/api/autograding/view?project=${q()}&path=..%2Fx`)).statusCode).toBe(404);
  });
  it('runs on a copy: a file swapped while the tests run changes nothing about what is recorded', async () => {
    write('main.py', 'SNAPV1\n');
    write('grading.json', listed({ tests: [{ title: 'reads', kind: 'output', command: ['sh', '-c', 'sleep 1; cat main.py'], expect: 'SNAPV1', points: 4 }] }));
    expect((await approve()).statusCode).toBe(200);
    const before = await makeSnapshot(project); dropSnapshot(before.dir);
    expect((await req('POST', '/api/autograding/run', { project })).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    write('main.py', 'SNAPV2\n'); // swapped while the test sleeps
    await graderFor(t.ctx).runs.current(project)?.done;
    const run = (await status()).runs[0];
    expect(run).toMatchObject({ state: 'complete', score: 4 }); // the test read what was copied
    expect(run.snapshotHash).toBe(before.hash);
    const after = await makeSnapshot(project); dropSnapshot(after.dir);
    expect(after.hash).not.toBe(run.snapshotHash);
    expect(fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('cw-grade-'))).toEqual([]); // the copy is taken away
  });
  it('refuses to copy a project that is too big, with the reason, and runs nothing', async () => {
    write('big.bin', 'x'.repeat(1024));
    const L = (await import('../../src/features/autograding/assumptions.js')).GRADING_LIMITS as { snapshotBytes: number };
    const was = L.snapshotBytes;
    (L as { snapshotBytes: number }).snapshotBytes = 100;
    try {
      const run = await runNow();
      expect(run.state).toBe('incomplete');
      expect(run.warnings.join(' ')).toMatch(/too big to copy/);
    } finally { (L as { snapshotBytes: number }).snapshotBytes = was; fs.rmSync(path.join(project, 'big.bin')); }
  });
  it('keeps a blocked timer pass out of the runs, and shows it in the status', async () => {
    write('grading.json', listed());
    write('main.py', 'print("t")\n');
    await approve();
    await req('POST', '/api/autograding/timer', { project, on: true, minutes: A.timerMinMinutes });
    const g = graderFor(t.ctx);
    const n = (await status()).runs.length;
    write('tests/exists.sh', 'exit 0\n'); // the teacher's script changed
    write('main.py', 'print("t2")\n');
    updateGrade(project, (s) => { s.lastRunAt = 0; });
    expect(await g.tick(Date.now() + 60 * 60_000)).toEqual([project]);
    await g.runs.current(project)?.done;
    const s = await status();
    expect(s.runs.length).toBe(n);
    expect(s.timerBlocked?.changes.join(' ')).toMatch(/tests\/exists\.sh changed since you approved/);
    write('tests/exists.sh', 'test -f main.py\n');
    await req('POST', '/api/autograding/timer', { project, on: false });
  });
  it('is quiet while the group is off: no timer run, no score in a hand-in', async () => {
    await approve();
    await req('POST', '/api/autograding/timer', { project, on: true, minutes: A.timerMinMinutes });
    await runNow();
    write('main.py', 'print("off")\n');
    updateGrade(project, (s) => { s.lastRunAt = 0; });
    const g = graderFor(t.ctx);
    expect(scoreEntries(t.ctx, project, null)).not.toBeNull();
    expect((await setGroup(app, t, 'edu', false)).statusCode).toBe(200);
    try {
      expect(await g.tick(Date.now() + 60 * 60_000)).toEqual([]);
      expect(scoreEntries(t.ctx, project, null)).toBeNull();
    } finally { expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200); }
    await req('POST', '/api/autograding/timer', { project, on: false });
  });
  it('erasing the project stops a run that is going, so the run never writes its record back', async () => {
    write('grading.json', JSON.stringify({ schema: 1, title: 'T', tests: [{ title: 'sleeps', command: ['sleep', '30'], timeout: 60, points: 1 }] }));
    expect((await approve()).statusCode).toBe(200);
    expect((await req('POST', '/api/autograding/run', { project })).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 400));
    const g = graderFor(t.ctx);
    await gradeStores[0].eraseProject(t.ctx, project);
    g.cancel(project); // without the fix the run is still going: stop it so it ends (and writes) now
    await g.runs.current(project)?.done;
    const s = loadGrade(project);
    expect(s.approved).toBeNull();
    expect(s.runs).toEqual([]);
    write('grading.json', good());
    await approve();
    expect((await runNow()).state).toBe('complete'); // the hand-in tests below read a finished run
  }, 30_000);
});

describe('the approval digest and the copy agree', () => {
  it('outside git: a listed folder holding only node_modules, an empty one and a missing one read the same live and in the copy', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwgrade-nogit-')));
    try {
      fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'tests/a.sh'), 'exit 0\n');
      fs.mkdirSync(path.join(dir, 'lib/node_modules/x'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'lib/node_modules/x/index.js'), '1\n');
      fs.mkdirSync(path.join(dir, 'blank'));
      const parsed = parseGrading(JSON.stringify({ schema: 1, title: 'T', files: ['tests', 'lib', 'blank', 'gone'], tests: [{ title: 'a', command: ['sh', 'tests/a.sh'], points: 1 }] }));
      if (!('file' in parsed)) throw new Error(parsed.problem);
      const listing = copiedSet(dir);
      expect(listing).toBeInstanceOf(Promise); // git runs off the main thread: the status poll never stalls the server
      const live = pinnedDigest(dir, parsed.file, await listing);
      const snap = await makeSnapshot(dir);
      try {
        const copy = pinnedDigest(snap.dir, parsed.file);
        expect(live.problems).toEqual([]);
        expect(depChanges(live.digest, copy.digest)).toEqual([]);
        expect(copy.digest).toEqual(live.digest);
      } finally { dropSnapshot(snap.dir); }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('words and the hand-in', () => {
  it('writes feedback in words and keeps only a few recent runs', () => {
    const run = loadGrade(project).runs[0];
    expect(run).toBeTruthy();
    expect(loadGrade(project).runs.length).toBeLessThanOrEqual(5);
    const fb = feedbackText({ ...run, state: 'complete', score: 1, outOf: 2, tests: [{ title: 'sort', points: 1, earned: 0, state: 'failed', reason: 'expected 1 2 3, got 3 2 1', detail: '', durationMs: 1 }, { title: 'ok', points: 1, earned: 1, state: 'passed', reason: '', detail: '', durationMs: 1 }], warnings: [] }, 'Sorting');
    expect(fb).toMatch(/1 of 2 tests pass \(1 of 2 points\)/);
    expect(fb).toMatch(/Failed: sort: expected 1 2 3, got 3 2 1/);
  });
  it('adds the recorded score to a hand-in and says whether it was of the work handed in', () => {
    const entries = scoreEntries(t.ctx, project, 'a'.repeat(40));
    expect(entries).not.toBeNull();
    const j = JSON.parse(entries!.find((e) => e.name === 'score.json')!.data.toString());
    expect(j).toMatchObject({ notAGrade: true, cleanRunNeeded: true, ranOnTheWorkHandedIn: false });
    expect(entries!.find((e) => e.name === 'score.csv')!.data.toString().split('\r\n')[0]).toMatch(/^name,assignment,score/);
  });
});

describe('the switch', () => {
  it('answers the marked 404 while off and keeps nothing running', async () => {
    expect((await setFeature(app, t, 'autograding', false)).statusCode).toBe(400); // an Education feature has no switch of its own
    expect((await setGroup(app, t, 'edu', false)).statusCode).toBe(200);
    const r = await req('GET', `/api/autograding?project=${q()}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('autograding');
    expect(graderFor(t.ctx).runs.size).toBe(0);
    expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
  });
});
