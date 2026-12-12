import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import newProjectRoutes from '../../src/routes/newProject.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import { resolveLevel, setAssignmentLevelSource, type AssignmentSource } from '../../src/features/learning-dial/assignment.js';
import { writeSetting } from '../../src/features/learning-dial/levels.js';
import { checkCourse, parseAssignment } from '../../src/features/course-kit/format.js';
import { courseLevelSource, startLevelSource } from '../../src/features/course-kit/levelSource.js';
import { readRecord, saveRecord } from '../../src/features/course-kit/record.js';
import { forgetAll } from '../../src/features/course-kit/prepared.js';
import { browserHeaders, setGroup, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// per-assignment level, through Course kit's record (docs: learning-dial/assignment.ts is the seam).
vi.setConfig({ testTimeout: 60_000 });
const MAIN = '# Main\n\n## HARD RULE: Off limits\n\nNever touch the thing.\n\n**This rule spreads to every folder.** Every folder Claude runs a session in must carry this section in its\nCLAUDE.md, word for word.\n';
const course = (a: Record<string, unknown>): Record<string, string> => ({
  'course.json': JSON.stringify({ schema: 1, name: 'Intro', version: '1', assignments: ['lab'] }),
  'lab/assignment.json': JSON.stringify({ title: 'Lab 2', ...a }),
  'lab/CLAUDE.md': '# Lab\n',
  'lab/starter/src/solution.py': 'x = 1\n',
});

let tmp: string; let t: TestCtx; let app: FastifyInstance; let root: string; let coach: string; let plain: string;
let restoreEdition: (() => void) | null = null;
let wasVia: ((r: ViaReq) => boolean) | null = null;
const prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const makeCourse = (name: string, a: Record<string, unknown>) => {
  const dir = path.join(tmp, name); fs.mkdirSync(dir); git(dir, 'init', '-q', '-b', 'main');
  for (const [r, x] of Object.entries(course(a))) { fs.mkdirSync(path.dirname(path.join(dir, r)), { recursive: true }); fs.writeFileSync(path.join(dir, r), x); }
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'v1');
  return dir;
};
const req = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: browserHeaders(t) });
async function get(source: string, name: string): Promise<string> {
  const p = (await req('POST', '/api/course-kit/preview', { source, assignment: 'lab' })).json();
  const r = await req('POST', '/api/projects/new', { root, name, session: {}, parts: { 'course-kit': { prepared: p.prepared, digest: p.assignment.digest } } });
  expect(r.statusCode, r.body).toBe(200);
  return fs.realpathSync(path.join(root, name));
}

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwclevel-')));
  root = path.join(tmp, 'roots'); fs.mkdirSync(root);
  const home = path.join(tmp, 'home'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), MAIN);
  process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
  restoreEdition = setEditionForTests('home');
  t = makeCtx([root]);
  // The project's first session is never a real Claude Code (unstubbed, these starts ran
  // claude on CodeWorks' live tmux socket and were never ended).
  vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-test-1', sessionId: '00000000-0000-4000-8000-000000000001' });
  const f = await loadFeatures(t.ctx);
  app = await buildApp(t.ctx, [newProjectRoutes, featureRoutes, f.routes]);
  wasVia = setViaApacheForTests(viaTestHeader);
  expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
  coach = await get(makeCourse('c-coach', { level: 'coach', levelFiles: ['src/solution.py'] }), 'p-coach');
  plain = await get(makeCourse('c-plain', {}), 'p-plain');
}, 120_000);
afterAll(async () => {
  forgetAll(); setViaApacheForTests(wasVia); await stopFeatures(); restoreEdition?.(); await app?.close(); await t?.cleanup();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
}, 60_000);

describe('the course names a level', () => {
  it('only one of the dial\'s five, with Coach\'s files checked like the dial checks them', () => {
    expect(parseAssignment('{"title":"T","level":"explain"}', 'a')).toMatchObject({ assignment: { level: 'explain', levelFiles: [] } });
    expect(parseAssignment('{"title":"T"}', 'a')).toMatchObject({ assignment: { level: null } });
    expect(parseAssignment('{"title":"T","level":"guided"}', 'a')).toMatchObject({ problem: expect.stringContaining('just-do-it, explain, pair, coach, off') });
    expect(parseAssignment('{"title":"T","level":"coach","levelFiles":["../x"]}', 'a')).toMatchObject({ problem: expect.stringContaining('..') });
    expect(parseAssignment('{"title":"T","level":"coach","levelFiles":"a.py"}', 'a')).toHaveProperty('problem');
    expect(parseAssignment('{"title":"T","level":"coach"}', 'a')).toMatchObject({ warnings: [expect.stringContaining('no "levelFiles"')] });
    expect(parseAssignment('{"title":"T","level":"pair","levelFiles":["a.py"]}', 'a')).toMatchObject({ warnings: [expect.stringContaining('only matters at level coach')] });
    expect(checkCourse(course({ level: 'nonsense' })).problems.join()).toMatch(/lab\/assignment\.json: "level" is one of/);
  });
});

describe('the dial follows the assignment', () => {
  it('Get assignment makes the assignment\'s level the project\'s, with its files and its name', async () => {
    expect(resolveLevel(t.ctx, coach)).toEqual({ level: 'coach', files: ['src/solution.py'], source: 'assignment', from: 'Lab 2' });
    const v = (await req('GET', `/api/learning-dial/level?project=${encodeURIComponent(coach)}`)).json();
    expect(v).toMatchObject({ level: 'coach', source: 'assignment', from: 'Lab 2', files: ['src/solution.py'] });
    expect(resolveLevel(t.ctx, plain)).toMatchObject({ source: 'default' });
  });
  it('can\'t be changed from the dial', async () => {
    const r = await req('PUT', '/api/learning-dial/level', { project: coach, level: 'just-do-it' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/set by its assignment \(Lab 2\)/);
    expect(resolveLevel(t.ctx, coach).level).toBe('coach');
  });
  it('a project of a course that names no level keeps its own dial', async () => {
    expect((await req('PUT', '/api/learning-dial/level', { project: plain, level: 'explain' })).statusCode).toBe(200);
    expect(resolveLevel(t.ctx, plain)).toMatchObject({ level: 'explain', source: 'project' });
  });
  it('is not read from the project\'s copy of the assignment file, in either direction', () => {
    const copy = path.join(coach, '.codeworks/assignment.json');
    expect(JSON.parse(fs.readFileSync(copy, 'utf8'))).toMatchObject({ level: 'coach' });
    fs.writeFileSync(copy, JSON.stringify({ level: 'just-do-it', levelFiles: [] }));
    expect(resolveLevel(t.ctx, coach)).toMatchObject({ level: 'coach', files: ['src/solution.py'] });
    fs.rmSync(copy);
    expect(resolveLevel(t.ctx, coach)).toMatchObject({ level: 'coach' });
    const copyPlain = path.join(plain, '.codeworks/assignment.json');
    fs.writeFileSync(copyPlain, JSON.stringify({ level: 'off' }));
    expect(resolveLevel(t.ctx, plain)).toMatchObject({ level: 'explain', source: 'project' });
  });
  it('a path that reaches the project through a link finds the same record', () => {
    const link = path.join(tmp, 'alias'); fs.symlinkSync(coach, link);
    expect(resolveLevel(t.ctx, link)).toMatchObject({ level: 'coach', source: 'assignment' });
  });
  it('the project\'s own level is kept underneath and comes back when Course kit goes', async () => {
    writeSetting(t.ctx.db, coach, 'pair', [], Date.now());
    expect(resolveLevel(t.ctx, coach)).toMatchObject({ level: 'coach', source: 'assignment' });
    expect((await setGroup(app, t, 'edu', false)).statusCode).toBe(200);
    // Course kit's service stopped: the seam is empty, and the project's own level is what is left
    expect(resolveLevel(t.ctx, coach)).toMatchObject({ level: 'pair', source: 'project' });
    expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
    expect(resolveLevel(t.ctx, coach)).toMatchObject({ level: 'coach', source: 'assignment' });
  });
  it('a record that names something else is no assignment level (fail closed to the project\'s own)', () => {
    const rec = readRecord(t.ctx, plain)!;
    saveRecord(t.ctx, plain, { ...rec, assignment: { ...rec.assignment, level: 'guided' as never } });
    expect(courseLevelSource(t.ctx, plain)).toBeNull();
    expect(resolveLevel(t.ctx, plain)).toMatchObject({ level: 'explain', source: 'project' });
    saveRecord(t.ctx, plain, { ...rec, assignment: { ...rec.assignment, level: 'pair', levelFiles: ['a.py'] } });
    expect(courseLevelSource(t.ctx, plain)).toEqual({ level: 'pair', files: ['a.py'], from: 'Lab 2' });
    saveRecord(t.ctx, plain, { ...rec, assignment: { ...rec.assignment, level: 'pair', levelFiles: ['a', 3 as never] } });
    expect(courseLevelSource(t.ctx, plain)).toBeNull();
  });
});

describe('the reader seam on stop', () => {
  it('puts back what was there, but never wipes out a reader another feature set after Course kit', () => {
    const before = setAssignmentLevelSource(null);
    try {
      const stop = startLevelSource();
      stop();
      expect(setAssignmentLevelSource(null)).toBeNull();
      const other: AssignmentSource = () => null;
      const stop2 = startLevelSource();
      setAssignmentLevelSource(other);
      stop2();
      expect(setAssignmentLevelSource(null)).toBe(other);
    } finally { setAssignmentLevelSource(before); }
  });
});
