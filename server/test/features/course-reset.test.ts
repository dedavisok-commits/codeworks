import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import newProjectRoutes from '../../src/routes/newProject.js';
import restoreRoutes from '../../src/routes/restore.js';
import { setEditionForTests } from '../../src/profile/index.js';
import { loadFeatures, stopFeatures } from '../../src/features/loader.js';
import { setViaApacheForTests, type ViaReq } from '../../src/lib/viaApache.js';
import { restorePoints } from '../../src/services/restorePoints.js';
import { STARTER_FIXED, TEACHER_OFF_COURSE, resetPolicy } from '../../src/features/reset-starter/policy.js';
import { parseAssignment } from '../../src/features/course-kit/format.js';
import { forgetAll } from '../../src/features/course-kit/prepared.js';
import { browserHeaders, setGroup, viaTestHeader } from '../helpers/featureSwitch.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// teacher setting, with Course kit: Get assignment pins the starter; the course's allowReset decides; a session in the project can't flip it.
vi.setConfig({ testTimeout: 60_000 });
const MAIN = '# Main\n\n## HARD RULE: Off limits\n\nNever touch the thing.\n\n**This rule spreads to every folder.** Every folder Claude runs a session in must carry this section in its\nCLAUDE.md, word for word.\n';
const course = (allowReset?: boolean): Record<string, string> => ({
  'course.json': JSON.stringify({ schema: 1, name: 'Intro', version: '1', assignments: ['hello'] }),
  'hello/assignment.json': JSON.stringify({ title: 'Hello', ...(allowReset === undefined ? {} : { allowReset }) }),
  'hello/CLAUDE.md': '# Hello\n',
  'hello/starter/main.py': 'print("starter")\n',
});

let tmp: string; let t: TestCtx; let app: FastifyInstance; let root: string; let on: string; let off: string;
let restoreEdition: (() => void) | null = null;
let wasVia: ((r: ViaReq) => boolean) | null = null;
const prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
const makeCourse = (name: string, allowReset?: boolean) => {
  const dir = path.join(tmp, name); fs.mkdirSync(dir); git(dir, 'init', '-q', '-b', 'main');
  for (const [r, x] of Object.entries(course(allowReset))) { fs.mkdirSync(path.dirname(path.join(dir, r)), { recursive: true }); fs.writeFileSync(path.join(dir, r), x); }
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'v1');
  return dir;
};
const req = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: browserHeaders(t) });
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
async function get(source: string, name: string): Promise<string> {
  const p = (await req('POST', '/api/course-kit/preview', { source, assignment: 'hello' })).json();
  const r = await req('POST', '/api/projects/new', { root, name, session: {}, parts: { 'course-kit': { prepared: p.prepared, digest: p.assignment.digest } } });
  expect(r.statusCode, r.body).toBe(200);
  return fs.realpathSync(path.join(root, name));
}

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwcreset-')));
  root = path.join(tmp, 'roots'); fs.mkdirSync(root);
  const home = path.join(tmp, 'home'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), MAIN);
  process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
  restoreEdition = setEditionForTests('home');
  t = makeCtx([root]);
  // The project's first session is never a real Claude Code (unstubbed, these starts ran
  // claude on CodeWorks' live tmux socket and were never ended).
  vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-test-1', sessionId: '00000000-0000-4000-8000-000000000001' });
  restorePoints(t.ctx, { dir: path.join(tmp, 'store') });
  const f = await loadFeatures(t.ctx);
  app = await buildApp(t.ctx, [newProjectRoutes, featureRoutes, restoreRoutes, f.routes]);
  wasVia = setViaApacheForTests(viaTestHeader);
  expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
  on = await get(makeCourse('course-on'), 'proj-on');
  off = await get(makeCourse('course-off', false), 'proj-off');
}, 120_000);
afterAll(async () => {
  forgetAll(); setViaApacheForTests(wasVia); await stopFeatures(); await restorePoints(t.ctx).idle(); restoreEdition?.(); await app?.close(); await t?.cleanup();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
}, 60_000);

describe('the course\'s allowReset', () => {
  it('is read from assignment.json: true or false, default true', () => {
    expect(parseAssignment('{"title":"T"}', 'a')).toMatchObject({ assignment: { allowReset: true } });
    expect(parseAssignment('{"title":"T","allowReset":false}', 'a')).toMatchObject({ assignment: { allowReset: false } });
    expect(parseAssignment('{"title":"T","allowReset":"no"}', 'a')).toHaveProperty('problem');
  });
});

describe('Get assignment pins the starter', () => {
  it('marks the files as the assignment began as the starter, and says it is the teacher\'s', async () => {
    const info = (await req('GET', `/api/reset-starter?${q({ folder: on })}`)).json();
    expect(info).toMatchObject({ enabled: true, starter: { text: 'The starter of "Hello"', changed: 0 }, allowed: true, starterFixed: true });
  });
  it('can be reset to, with the earlier work kept aside', async () => {
    fs.writeFileSync(path.join(on, 'main.py'), 'print("my own work")\n');
    const info = (await req('GET', `/api/reset-starter?${q({ folder: on })}`)).json();
    const changes = (await req('GET', `/api/restore/changes?${q({ folder: on, id: info.starter.id })}`)).json() as { changes: Array<{ path: string; status: string }> };
    const r = await req('POST', '/api/reset-starter/reset', { folder: on, id: info.starter.id, paths: changes.changes.map((c) => ({ path: c.path, status: c.status })) });
    expect(r.statusCode, r.body).toBe(200);
    expect(fs.readFileSync(path.join(on, 'main.py'), 'utf8')).toBe('print("starter")\n');
    const aside = r.json().aside as string;
    expect(fs.readFileSync(path.join(on, aside, 'main.py'), 'utf8')).toBe('print("my own work")\n');
  });
  it('can\'t be replaced or removed: it is the teacher\'s starting point', async () => {
    const info = (await req('GET', `/api/reset-starter?${q({ folder: on })}`)).json();
    for (const [url, payload] of [['/api/reset-starter/mark', { folder: on, replace: true }], ['/api/reset-starter/remove', { folder: on, id: info.starter.id }]] as const) {
      const r = await req('POST', url, payload);
      expect(r.statusCode, url).toBe(403);
      expect(r.json()).toEqual({ error: STARTER_FIXED });
    }
    expect((await req('GET', `/api/reset-starter?${q({ folder: on })}`)).json().starter.id).toBe(info.starter.id);
  });
  it('if Get could not mark the starter (a full store, say), the project can still get one, once', async () => {
    const spy = vi.spyOn(restorePoints(t.ctx), 'markStarter').mockRejectedValueOnce(new Error('No starter was marked. The store is full.'));
    let dir: string;
    try {
      const p = (await req('POST', '/api/course-kit/preview', { source: makeCourse('course-nostarter'), assignment: 'hello' })).json();
      const r = await req('POST', '/api/projects/new', { root, name: 'proj-nostarter', session: {}, parts: { 'course-kit': { prepared: p.prepared, digest: p.assignment.digest } } });
      expect(r.statusCode, r.body).toBe(200);
      dir = fs.realpathSync(path.join(root, 'proj-nostarter'));
    } finally { spy.mockRestore(); }
    const before = (await req('GET', `/api/reset-starter?${q({ folder: dir })}`)).json();
    expect(before).toMatchObject({ starter: null, allowed: true, starterFixed: false });
    const m = await req('POST', '/api/reset-starter/mark', { folder: dir, replace: false });
    expect(m.statusCode, m.body).toBe(200);
    const after = (await req('GET', `/api/reset-starter?${q({ folder: dir })}`)).json();
    expect(after).toMatchObject({ starterFixed: true, starter: { changed: 0 } });
    // Once marked it is fixed, as a starter Get marked itself.
    const again = await req('POST', '/api/reset-starter/mark', { folder: dir, replace: true });
    expect(again.statusCode).toBe(403);
    expect(again.json()).toEqual({ error: STARTER_FIXED });
  });
  it('a second Get under the same name replaces a starter left from the earlier attempt', async () => {
    const first = await get(makeCourse('course-again'), 'proj-again');
    // The earlier attempt's starter differs from the course's (as if it was pinned from other files).
    fs.writeFileSync(path.join(first, 'main.py'), 'print("old attempt")\n');
    await restorePoints(t.ctx).markStarter(first, { replace: true, text: 'old' });
    fs.rmSync(first, { recursive: true, force: true });
    // Its Claude Code folder goes too (otherwise New project refuses the name), as when that is cleared as well.
    fs.rmSync(path.join(process.env.CODEWORKS_TEST_CLAUDE_HOME!, '.claude', 'projects', first.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true, force: true });
    const again = await get(makeCourse('course-again2'), 'proj-again');
    const info = (await req('GET', `/api/reset-starter?${q({ folder: again })}`)).json();
    expect(info).toMatchObject({ starter: { text: 'The starter of "Hello"', changed: 0 }, starterFixed: true });
  });
});

describe('the teacher turns resetting off', () => {
  it('refuses the reset, says whose word it is, and still keeps the starter', async () => {
    const info = (await req('GET', `/api/reset-starter?${q({ folder: off })}`)).json();
    expect(info).toMatchObject({ allowed: false, allowedWhy: TEACHER_OFF_COURSE, starterFixed: true, starter: { text: 'The starter of "Hello"' } });
    fs.writeFileSync(path.join(off, 'main.py'), 'changed\n');
    const r = await req('POST', '/api/reset-starter/reset', { folder: off, id: info.starter.id, paths: [{ path: 'main.py', status: 'changed' }] });
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ error: TEACHER_OFF_COURSE });
    expect(fs.readFileSync(path.join(off, 'main.py'), 'utf8')).toBe('changed\n');
  });
  it('a session in the project can\'t turn it back on by editing the project\'s copy of the assignment file', async () => {
    const copy = path.join(off, '.codeworks/assignment.json');
    expect(JSON.parse(fs.readFileSync(copy, 'utf8'))).toMatchObject({ allowReset: false }); // the copy says what the course said
    fs.writeFileSync(copy, JSON.stringify({ allowReset: true }));
    expect(resetPolicy(off, t.ctx)).toMatchObject({ allowed: false, from: 'course' });
    const info = (await req('GET', `/api/reset-starter?${q({ folder: off })}`)).json();
    const r = await req('POST', '/api/reset-starter/reset', { folder: off, id: info.starter.id, paths: [{ path: 'main.py', status: 'changed' }] });
    expect(r.statusCode).toBe(403);
    fs.rmSync(copy);
    expect(resetPolicy(off, t.ctx)).toMatchObject({ allowed: false, from: 'course' });
  });
  it('and the other way: a session can\'t turn it off for a course that allows it', () => {
    fs.writeFileSync(path.join(on, '.codeworks/assignment.json'), JSON.stringify({ allowReset: false }));
    expect(resetPolicy(on, t.ctx)).toMatchObject({ allowed: true, from: 'course' });
  });
  it('a project not made from a course still uses the project\'s own file, as before', () => {
    const plain = path.join(root, 'plain'); fs.mkdirSync(path.join(plain, '.codeworks'), { recursive: true });
    fs.writeFileSync(path.join(plain, '.codeworks/assignment.json'), JSON.stringify({ allowReset: false }));
    expect(resetPolicy(plain, t.ctx)).toMatchObject({ allowed: false, from: 'assignment' });
    expect(resetPolicy(plain)).toMatchObject({ allowed: false, from: 'assignment' });
  });
});
