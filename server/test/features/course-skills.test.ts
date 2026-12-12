import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { loadFeatures, setFeatureOnForTests, stopFeatures } from '../../src/features/loader.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import { evalLockHolder, takeEvalLock, EVAL_HELD_WHY, setEvalHeldForTests } from '../../src/lib/evalHold.js';
import { argsProblem, type EvalRun } from '../../src/lib/evalRunner.js';
import { checkCourse } from '../../src/features/course-kit/format.js';
import { SCORE } from '../../src/features/course-kit/assumptions.js';
import { makeRun, scoreIdle, setScoreDepsForTests, skillsPlugin } from '../../src/features/course-kit/scoring.js';
import { browserHeaders, setGroup, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// Git-heavy tests are slow on a busy box.
vi.setConfig({ testTimeout: 60_000 });

// Course skills with evals. No real claude is run: a stand-in writes what `claude plugin eval` would.
const SKILL = '---\nname: spec-style\ndescription: How this course writes a spec\n---\nWrite the spec as a short list.\n';
const CASES = [{ id: 'spec-case', prompt: 'Write a spec for a todo list.', graders: [{ type: 'regex', pattern: 'spec' }, { type: 'tool_used', tool: 'Skill' }] }];
const COURSE: Record<string, string> = {
  'course.json': JSON.stringify({ schema: 1, name: 'Intro', version: '1', assignments: ['hello'] }),
  'hello/assignment.json': JSON.stringify({ title: 'Hello' }),
  'hello/CLAUDE.md': '# Hello\n',
  'hello/starter/main.py': 'print("hi")\n',
  'hello/skills/spec-style/SKILL.md': SKILL,
  'hello/evals/cases.json': JSON.stringify(CASES),
};
const DETAILS = (n: string) => `2.1.321 (Claude Code)\ncourse-skills\n\nComponent inventory\n  Skills (1)\n  Agents (0)\n  Hooks (0)\n  MCP servers (0)\n  LSP servers (0)\n\nProjected token cost\n  Always-on: ~${n} tok\n`;
const result = (score: number) => JSON.stringify({ schemaVersion: 1, partial: false, claudeVersion: '2.1.321', costUsd: 0.5, durationSeconds: 60, aggregates: { overallScore: score, meanDelta: 0.5, casesPassed: 1, casesTotal: 1 }, cases: [{ name: 'spec-case', aggregates: { score, delta: 0.5 } }] });

let tmp: string; let t: TestCtx; let app: FastifyInstance; let course: string;
let restoreEdition: (() => void) | null = null;
let wasVia: ((r: ViaReq) => boolean) | null = null;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const write = (dir: string, files: Record<string, string>) => { for (const [r, x] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, r)), { recursive: true }); fs.writeFileSync(path.join(dir, r), x); } };

// What the stand-in sees and answers.
let nextScore: number | 'fail' = 1;
let seen: { args: string[]; files: string[] } | null = null;
let detailsText = DETAILS('120');
let hold: Promise<void> | null = null;
const run: EvalRun = async (args) => {
  const target = args[2]!;
  seen = { args, files: fs.readdirSync(target, { recursive: true }).map(String).sort() };
  if (hold) await hold;
  if (nextScore === 'fail') return { code: 1, stdout: '', stderr: 'boom' };
  fs.writeFileSync(args[args.indexOf('--json') + 1]!, result(nextScore));
  return { code: 0, stdout: '', stderr: '' };
};

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwskills-')));
  restoreEdition = setEditionForTests('home');
  course = path.join(tmp, 'course'); fs.mkdirSync(course);
  git(course, 'init', '-q', '-b', 'main'); write(course, COURSE); git(course, 'add', '-A'); git(course, 'commit', '-q', '-m', 'v1');
  t = makeCtx([path.join(tmp, 'roots')]);
  const f = await loadFeatures(t.ctx);
  app = await buildApp(t.ctx, [featureRoutes, f.routes]);
  wasVia = setViaApacheForTests(viaTestHeader);
  expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
  setScoreDepsForTests({
    run, home: tmp, now: () => Date.now(), env: async () => ({ HOME: tmp, PATH: '/usr/bin:/bin' }),
    details: async (dir) => { expect(fs.existsSync(path.join(dir, 'skills/spec-style/SKILL.md'))).toBe(true); return detailsText === 'fail' ? { code: 1, stdout: '', stderr: 'no such plugin' } : { code: 0, stdout: detailsText, stderr: '' }; },
  });
}, 60_000);
afterAll(async () => {
  setEvalHeldForTests(null); setScoreDepsForTests({}); await scoreIdle(); setViaApacheForTests(wasVia); await stopFeatures(); restoreEdition?.(); await app?.close(); await t?.cleanup();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
}, 60_000);
beforeEach(() => { setEvalHeldForTests(false); nextScore = 1; seen = null; detailsText = DETAILS('120'); hold = null; });

const req = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: browserHeaders(t) });
const sessionReq = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
const body = (extra: Record<string, unknown> = {}) => ({ source: course, assignment: 'hello', ...extra });
const est = async (extra: Record<string, unknown> = {}) => (await req('POST', '/api/course-kit/skills/estimate', body(extra))).json();
const score = async (extra: Record<string, unknown> = {}) => {
  const e = await est();
  const r = await req('POST', '/api/course-kit/skills/score', body({ confirmRuns: e.plan.agentRuns, iWroteThese: true, ...extra }));
  if (r.statusCode === 200) await scoreIdle();
  return r;
};
const status = async () => (await req('GET', `/api/course-kit/skills/status?source=${encodeURIComponent(course)}&assignment=hello`)).json();
/** Makes the temp folder whose name starts with `prefix` fail as a full disk would (ENOSPC); every other one is made as usual. */
const failTemp = (prefix: string) => {
  const real = fs.mkdtempSync;
  return vi.spyOn(fs, 'mkdtempSync').mockImplementation(((p: string, o?: unknown) => {
    if (path.basename(String(p)).startsWith(prefix)) throw Object.assign(new Error('ENOSPC: no space left on device, mkdtemp'), { code: 'ENOSPC' });
    return real(p, o as never);
  }) as typeof fs.mkdtempSync);
};

describe('the cases in a course', () => {
  it('are checked with the course, kept out of the student\'s project and out of its fingerprint', () => {
    const c = checkCourse(COURSE);
    expect(c.problems).toEqual([]);
    expect(c.plans[0].evalCases).toHaveLength(1);
    expect(c.plans[0].casesDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(c.plans[0].tree)).toEqual(['main.py']);
    const other = checkCourse({ ...COURSE, 'hello/evals/cases.json': JSON.stringify([{ ...CASES[0], prompt: 'Write another spec.' }]) });
    expect(other.plans[0].digest).toBe(c.plans[0].digest);
    expect(other.plans[0].casesDigest).not.toBe(c.plans[0].casesDigest);
  });
  it('are refused when they are not plain cases, or name a forbidden place', () => {
    const bad = (cases: unknown, forbidden: string[] = []) => checkCourse({ ...COURSE, 'hello/evals/cases.json': typeof cases === 'string' ? cases : JSON.stringify(cases) }, undefined, { forbidden }).problems.join(' | ');
    expect(bad('{')).toMatch(/evals\/cases\.json: not valid JSON/);
    expect(bad([])).toMatch(/at least one case/);
    expect(bad([{ ...CASES[0], graders: [{ type: 'llm', criteria: 'x' }] }])).toMatch(/not offered/);
    expect(bad([{ ...CASES[0], prompt: 'Read /etc/zzsecret now' }], ['/etc/zzsecret'])).toMatch(/off limits or a secret/);
  });
  it('warn when skills and cases do not go together', () => {
    const noCases = { ...COURSE }; delete noCases['hello/evals/cases.json'];
    expect(checkCourse(noCases).warnings.join()).toMatch(/Score has nothing to run/);
    const noSkills = { ...COURSE }; delete noSkills['hello/skills/spec-style/SKILL.md'];
    expect(checkCourse(noSkills).warnings.join()).toMatch(/nothing to score/);
  });
  it('make a small plugin of the skills', () => {
    const files = skillsPlugin(checkCourse(COURSE).plans[0]);
    expect(Object.keys(files).sort()).toEqual(['.claude-plugin/plugin.json', 'skills/spec-style/SKILL.md']);
    expect(JSON.parse(files['.claude-plugin/plugin.json']!)).toMatchObject({ name: 'course-skills' });
  });
});

describe('the estimate', () => {
  it('counts the runs, reads the always-on figure and flags a fat skills folder; a session call is refused', async () => {
    const e = await est();
    expect(e).toMatchObject({ assignment: 'hello', skillFiles: 1, cases: 1, fat: false, maxCostUsd: SCORE.maxCostUsd, plan: { runs: 3, agentRuns: 6, judgeCalls: 0 } });
    expect(e.cost).toMatchObject({ parsed: true, alwaysOn: 120 });
    detailsText = DETAILS('2,400');
    expect((await est()).fat).toBe(true);
    detailsText = 'fail';
    const n = await est();
    expect(n.cost).toMatchObject({ parsed: false });
    expect(n.rough).toBeGreaterThan(0);
    expect((await sessionReq('POST', '/api/course-kit/skills/estimate', body())).statusCode).toBe(403);
  });
  it('says plainly when there is nothing to score', async () => {
    const dir = path.join(tmp, 'bare'); fs.mkdirSync(dir); git(dir, 'init', '-q', '-b', 'main');
    const files = { ...COURSE }; delete files['hello/evals/cases.json']; write(dir, files); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'x');
    const r = await req('POST', '/api/course-kit/skills/estimate', { source: dir, assignment: 'hello' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/evals\/cases\.json/);
  });
});

describe('the hold on real behaviour tests', () => {
  it('Score answers 409 with the shared reason before anything is fetched, packed or run; the rest still works', async () => {
    setEvalHeldForTests(null); // the real answer: held
    const e = await est();
    expect(e.held).toBe(EVAL_HELD_WHY);
    const r = await req('POST', '/api/course-kit/skills/score', body({ confirmRuns: e.plan.agentRuns, iWroteThese: true }));
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe(EVAL_HELD_WHY);
    expect((await req('POST', '/api/course-kit/skills/score', { source: '/nonexistent', assignment: 'x' })).json().error).toBe(EVAL_HELD_WHY); // even for a bad request: nothing is read first
    expect(seen).toBeNull();
    expect((await status()).held).toBe(EVAL_HELD_WHY);
    // no score can exist yet, so a freeze needs the author's say-so
    expect((await req('POST', '/api/course-kit/skills/freeze', body())).statusCode).toBe(409);
    expect((await req('POST', '/api/course-kit/skills/freeze', body({ override: true }))).json()).toMatchObject({ frozen: true, overridden: true });
  });
});

describe('Score', () => {
  it('needs the author\'s say-so, the count that was shown, and the author\'s own browser', async () => {
    const e = await est();
    expect((await req('POST', '/api/course-kit/skills/score', body({ confirmRuns: e.plan.agentRuns }))).statusCode).toBe(400);
    expect((await req('POST', '/api/course-kit/skills/score', body({ confirmRuns: 1, iWroteThese: true }))).statusCode).toBe(409);
    expect((await sessionReq('POST', '/api/course-kit/skills/score', body({ confirmRuns: e.plan.agentRuns, iWroteThese: true }))).statusCode).toBe(403);
    expect(seen).toBeNull();
  });

  it('runs the one fixed command over a plugin of the skills and keeps a short summary', async () => {
    nextScore = 0.9;
    const r = await score();
    expect(r.statusCode, r.body).toBe(200);
    expect(argsProblem(seen!.args)).toBeNull();
    expect(seen!.args).toContain('--no-publish');
    expect(seen!.args).toContain('--trust-plugin');
    expect(seen!.args.join(' ')).toContain(`--max-cost-usd ${SCORE.maxCostUsd}`);
    expect(seen!.files).toEqual(expect.arrayContaining(['.claude-plugin/plugin.json', 'skills/spec-style/SKILL.md', 'cw-evals/spec-case/prompt.md']));
    const s = await status();
    expect(s.running).toBeNull();
    expect(s.last).toMatchObject({ commit: r.json().commit, runs: 3, outcome: { ok: true, summary: { overallScore: 0.9, meanDelta: 0.5, claudeVersion: '2.1.321' } } });
    expect(JSON.stringify(s)).not.toContain('Write a spec for a todo list'); // the prompts are not in the kept summary
  });

  it('keeps a failed run as a failure, never a made-up number', async () => {
    nextScore = 'fail';
    expect((await score()).statusCode).toBe(200);
    const s = await status();
    expect(s.last.outcome).toMatchObject({ ok: false, why: expect.stringMatching(/exit 1/) });
  });

  it('runs one at a time, and Stop ends it', async () => {
    let release!: () => void;
    hold = new Promise<void>((r) => { release = r; });
    const e = await est();
    const first = await req('POST', '/api/course-kit/skills/score', body({ confirmRuns: e.plan.agentRuns, iWroteThese: true }));
    expect(first.statusCode).toBe(200);
    expect((await status()).running).toMatchObject({ plan: { agentRuns: 6 } });
    const second = await req('POST', '/api/course-kit/skills/score', body({ confirmRuns: e.plan.agentRuns, iWroteThese: true }));
    expect(second.statusCode).toBe(409);
    release();
    await scoreIdle();
    expect((await status()).running).toBeNull();
  });

  it('keeps a temp folder that cannot be made as a failed run, and gives the lock back', async () => {
    const spy = failTemp('cw-skillscore-');
    try { expect((await score()).statusCode).toBe(200); } finally { spy.mockRestore(); }
    expect(seen).toBeNull();
    const s = await status();
    expect(s.running).toBeNull();
    expect(s.last.outcome).toMatchObject({ ok: false, why: expect.stringMatching(/no space left/) });
    expect(evalLockHolder()).toBeNull();
  });
});

describe('turning Course kit off while a Score starts', () => {
  it('a Score whose course was still being read when the switch went off never runs, and gives the lock back', async () => {
    const e = await est();
    // The switch goes off while the course is being fetched (after the route let the call in, before the run is set up).
    const real = fs.mkdtempSync;
    let was: ReturnType<typeof setFeatureOnForTests> | undefined;
    const spy = vi.spyOn(fs, 'mkdtempSync').mockImplementation(((p: string, o?: unknown) => {
      if (path.basename(String(p)).startsWith('cw-course-') && was === undefined) was = setFeatureOnForTests((id) => (id === 'course-kit' ? false : undefined));
      return real(p, o as never);
    }) as typeof fs.mkdtempSync);
    let r;
    try {
      r = await req('POST', '/api/course-kit/skills/score', body({ confirmRuns: e.plan.agentRuns, iWroteThese: true }));
    } finally { spy.mockRestore(); if (was !== undefined) setFeatureOnForTests(was); }
    expect(was).not.toBeUndefined();
    expect(r.statusCode).toBe(409);
    await scoreIdle();
    expect(seen).toBeNull();
    expect(evalLockHolder()).toBeNull();
    expect((await status()).running).toBeNull();
  });
});

describe('which login the run is given', () => {
  it('is the preferred account\'s, never the server\'s own: the file mounted is the one in the environment the run gets', async () => {
    const home = path.join(tmp, 'h'); const other = path.join(tmp, 'claude2');
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true }); fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', '.credentials.json'), '{}'); fs.writeFileSync(path.join(other, '.credentials.json'), '{}');
    const got: Array<string | null | undefined> = [];
    const claude = async (_a: string[], o?: { sandbox?: { credentials: string | null } }) => { got.push(o?.sandbox?.credentials); return { code: 0, stdout: '', stderr: '' }; };
    const o = { cwd: tmp, timeoutMs: 1000, sandbox: { work: tmp } };
    await makeRun(home, claude as never)([], { ...o, env: { CLAUDE_CONFIG_DIR: other } });
    await makeRun(home, claude as never)([], { ...o, env: {} });
    expect(got).toEqual([path.join(other, '.credentials.json'), path.join(home, '.claude', '.credentials.json')]);
    // the whole Score hands the run the env built for the preferred account
    got.length = 0;
    setScoreDepsForTests({ claude: (async (args: string[], oo?: { sandbox?: { credentials: string | null } }) => { got.push(oo?.sandbox?.credentials); fs.writeFileSync(args[args.indexOf('--json') + 1]!, result(1)); return { code: 0, stdout: '', stderr: '' }; }) as never, home, env: async () => ({ HOME: home, PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: other }), details: async () => ({ code: 0, stdout: DETAILS('1'), stderr: '' }) });
    try { expect((await score()).statusCode).toBe(200); } finally { setScoreDepsForTests({ run, home: tmp, now: () => Date.now(), env: async () => ({ HOME: tmp, PATH: '/usr/bin:/bin' }), details: async () => ({ code: 0, stdout: detailsText, stderr: '' }) }); }
    expect(got).toEqual([path.join(other, '.credentials.json')]);
  });
});

describe('one real test at a time, and one spelling of a course', () => {
  it('Score is refused while another real test holds the lock, and gives the lock back when it ends', async () => {
    const e = await est();
    const release = takeEvalLock('mods')!;
    const r = await req('POST', '/api/course-kit/skills/score', body({ confirmRuns: e.plan.agentRuns, iWroteThese: true }));
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/already running/);
    expect(seen).toBeNull();
    release();
    expect((await score()).statusCode).toBe(200);
    expect(evalLockHolder()).toBeNull();
    // a refused count gives the lock back too
    expect((await req('POST', '/api/course-kit/skills/score', body({ confirmRuns: 1, iWroteThese: true }))).statusCode).toBe(409);
    expect(evalLockHolder()).toBeNull();
  });
  it('the same course typed with a trailing slash is the same course', async () => {
    nextScore = 0.77;
    expect((await score()).statusCode).toBe(200);
    const s = (await req('GET', `/api/course-kit/skills/status?source=${encodeURIComponent(`${course}/`)}&assignment=hello`)).json();
    expect(s.last.outcome.summary.overallScore).toBe(0.77);
  });
});

describe('Freeze', () => {
  const freeze = (extra: Record<string, unknown> = {}) => req('POST', '/api/course-kit/skills/freeze', body(extra));
  it('pins a scored version, refuses a dropped score without the author\'s say-so, and records an override', async () => {
    const unscoredCommit = git(course, 'rev-parse', 'HEAD');
    // a new version nobody scored
    write(course, { 'hello/starter/extra.py': 'x = 1\n' }); git(course, 'add', '-A'); git(course, 'commit', '-q', '-m', 'v2');
    const v2 = git(course, 'rev-parse', 'HEAD');
    const no = await freeze({ commit: v2 });
    expect(no.statusCode).toBe(409);
    expect(no.json().error).toMatch(/has not been scored/);
    expect(unscoredCommit).not.toBe(v2);

    nextScore = 0.9; await score({ commit: v2 });
    const ok = await freeze({ commit: v2 });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ frozen: true, commit: v2, score: 0.9, overridden: false });

    // v3: a small drop is noise, a big one needs the author
    write(course, { 'hello/starter/extra.py': 'x = 2\n' }); git(course, 'add', '-A'); git(course, 'commit', '-q', '-m', 'v3');
    const v3 = git(course, 'rev-parse', 'HEAD');
    nextScore = 0.87; await score({ commit: v3 });
    expect((await freeze({ commit: v3 })).statusCode).toBe(200);

    write(course, { 'hello/starter/extra.py': 'x = 3\n' }); git(course, 'add', '-A'); git(course, 'commit', '-q', '-m', 'v4');
    const v4 = git(course, 'rev-parse', 'HEAD');
    nextScore = 0.5; await score({ commit: v4 });
    const drop = await freeze({ commit: v4 });
    expect(drop.statusCode).toBe(409);
    expect(drop.json().error).toMatch(/fell from 87% to 50%/);
    expect((await freeze({ commit: v4, override: 'yes' })).statusCode).toBe(409); // only a real true counts
    const forced = await freeze({ commit: v4, override: true });
    expect(forced.json()).toMatchObject({ frozen: true, commit: v4, overridden: true, why: expect.stringMatching(/fell/) });
    expect((await status()).freezes[0]).toMatchObject({ commit: v4, overridden: true });
    expect((await sessionReq('POST', '/api/course-kit/skills/freeze', body({ commit: v4, override: true }))).statusCode).toBe(403);
  });

  it('refuses a score that did not finish, and one made on other cases', async () => {
    write(course, { 'hello/starter/extra.py': 'x = 9\n' }); git(course, 'add', '-A'); git(course, 'commit', '-q', '-m', 'v5');
    const v5 = git(course, 'rev-parse', 'HEAD');
    nextScore = 'fail'; await score({ commit: v5 });
    expect((await freeze({ commit: v5 })).json().error).toMatch(/did not finish/);
    nextScore = 0.95; await score({ commit: v5 });
    // the cases change in the next commit: a score of v5's cases is not a score of v6's
    write(course, { 'hello/evals/cases.json': JSON.stringify([{ ...CASES[0], prompt: 'Write a different spec.' }]) }); git(course, 'add', '-A'); git(course, 'commit', '-q', '-m', 'v6');
    const v6 = git(course, 'rev-parse', 'HEAD');
    nextScore = 0.95; await score({ commit: v6 });
    expect((await freeze({ commit: v6 })).statusCode).toBe(200); // scored on its own cases
  });
});

describe('the switch', () => {
  it('answers the marked 404 while the Education group is off', async () => {
    expect((await setGroup(app, t, 'edu', false)).statusCode).toBe(200);
    const r = await req('POST', '/api/course-kit/skills/estimate', body());
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('course-kit');
    expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
  });
});
