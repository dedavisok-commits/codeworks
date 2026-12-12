import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import tempSpaceRoutes from '../src/routes/tempSpace.js';
import upNextRoutes from '../src/routes/upNext.js';
import { moveUpNext } from '../src/routes/handoffs.js';
import type { SessionView } from '../src/lib/state.js';
import { TEST_FOLDER } from '../src/lib/testRuns.js';
import { profile } from '../src/profile/index.js';
import { TEMP_CLEANUP_START, buildTempList, likelyProject, sendTempCleanup, tempCleanupVeto, tempList, type TempListDeps } from '../src/services/tempList.js';
import { ENDED_DAYS, handsOffOf, slugOf, tempSpace, type RawMeasure, type TempSession } from '../src/services/tempSpace.js';
import { UpNext, hold, parseUpNextFile, upNext, type GateInput, type UpNextJob } from '../src/services/upNext.js';
import type { Typist } from '../src/services/submit.js';
import { hearing } from '../src/services/hearing.js';
import { TempSpace } from '../src/services/tempSpace.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The Temp space list: built from made-up measurements and sessions. Nothing here ever reaches a real session: requests
// land in a throwaway Up next folder, and no test starts the queue that would type them.

const GB = 1024 ** 3;
const NOW = Date.UTC(2026, 9, 31, 15, 0);
const DAY = 86_400_000;
const OLD = NOW - (ENDED_DAYS + 1) * DAY;

const folder = (o: Partial<TempSession> & { id: string }): TempSession => ({ slug: '-p', project: '/p', bytes: GB, files: 1, newest: NOW, ...o });
const view = (o: Partial<SessionView> & { id: string }): SessionView => ({
  project: 'p', cwd: '/p', status: 'idle', since: 0, activity: '', subagents: [], tasks: [], startedAt: 0, lastEventAt: 1, source: 'codeworks', tmux: `cw-${o.id}`, taskFile: `/p/.codeworks/task-${o.id}.md`, ...o,
} as SessionView);
const state = (sessions: TempSession[], patterns: string[] = []) => ({
  sessions, base: '/tmp/claude-1000', loose: { bytes: 0, count: patterns.length, more: 0, patterns: patterns.map((pattern) => ({ pattern, count: 1, dirs: 0, bytes: 1, files: 1, newest: NOW })) },
});
function deps(views: SessionView[], o: Partial<TempListDeps> = {}): TempListDeps {
  const known = new Map(views.map((v) => [v.id, v]));
  return {
    now: NOW, views, view: (id) => known.get(id),
    projectOf: (v) => { const m = /^\/(p|q|r)(\/|$)/.exec(v.cwd); return m ? `/${m[1]}` : null; },
    projects: [{ name: 'p', path: '/p' }, { name: 'q', path: '/q' }, { name: 'r', path: '/r' }],
    ended: (x) => known.get(x.id)?.status === 'done' || (!known.has(x.id) && x.slug !== '-live'),
    hasList: (v) => !!v.taskFile, nameOf: () => undefined, requestOf: () => undefined, crashed: () => false, ...o,
  };
}
const rowOf = (l: ReturnType<typeof buildTempList>, id: string) => l.rows.find((r) => r.id === id)!;

describe('every session, across all projects', () => {
  it('lists them all, keeps the biggest first, and names the project', () => {
    const l = buildTempList(state([folder({ id: 'a', project: '/q', slug: '-q', bytes: 3 * GB }), folder({ id: 'b', bytes: 2 * GB }), folder({ id: 'c', project: null, slug: '-nowhere', bytes: GB })]),
      deps([view({ id: 'a', cwd: '/q' }), view({ id: 'b' })]));
    expect(l.rows.map((r) => [r.id, r.projectName, r.bytes])).toEqual([['a', 'q', 3 * GB], ['b', 'p', 2 * GB], ['c', null, GB]]);
    expect(rowOf(l, 'a').folder).toBe('/tmp/claude-1000/-q/a');
  });
  it('says whether each is running, idle or ended, and what a busy one is at', () => {
    const l = buildTempList(state([folder({ id: 'w' }), folder({ id: 'q' }), folder({ id: 'i' }), folder({ id: 'f' }), folder({ id: 'd' }), folder({ id: 'gone' }), folder({ id: 'maybe', slug: '-live' })]), deps([
      view({ id: 'w', status: 'working' }), view({ id: 'q', status: 'needs_input' }), view({ id: 'i', status: 'idle' }), view({ id: 'f', status: 'failed' }), view({ id: 'd', status: 'done' }),
    ]));
    expect(l.rows.map((r) => [r.id, r.state, r.doing])).toEqual([
      ['w', 'running', 'working'], ['q', 'running', 'asking'], ['i', 'idle', undefined], ['f', 'idle', 'failed'], ['d', 'ended', undefined], ['gone', 'ended', undefined], ['maybe', 'unsure', undefined],
    ]);
  });
  it("a session CodeWorks doesn't know, with a Claude Code in its folder, is never called ended and gets no button", () => {
    const r = rowOf(buildTempList(state([folder({ id: 'maybe', slug: '-live' })]), deps([view({ id: 'live' })])), 'maybe');
    expect([r.can, r.instead]).toEqual([false, undefined]);
    expect(r.why).toMatch(/can't tell whether it has ended/);
  });
  it('counts the sessions on other boxes, which are not measured', () => {
    expect(buildTempList(state([]), deps([view({ id: 'x', host: 'lab', cwd: '/p' }), view({ id: 'y', host: 'lab', status: 'done' })])).boxes).toBe(1);
  });
});

describe('who can be asked', () => {
  it('a running or idle session in a project takes the request itself', () => {
    const l = buildTempList(state([folder({ id: 'a' }), folder({ id: 'b' })]), deps([view({ id: 'a', status: 'working' }), view({ id: 'b' })]));
    expect(l.rows.map((r) => r.can)).toEqual([true, true]);
  });
  it('an ended session offers its project\'s running session, the most recently active', () => {
    const l = buildTempList(state([folder({ id: 'old', newest: OLD })]), deps([view({ id: 'x', lastEventAt: 5 }), view({ id: 'y', lastEventAt: 9, name: 'Login fix' }), view({ id: 'old', status: 'done' })]));
    expect(rowOf(l, 'old')).toMatchObject({ can: false, instead: { id: 'y', name: 'Login fix', removable: true } });
  });
  it("says when the stand-in may remove the folder: only once it has been left alone long enough", () => {
    const r = rowOf(buildTempList(state([folder({ id: 'old', newest: NOW - DAY })]), deps([view({ id: 'x' }), view({ id: 'old', status: 'done' })])), 'old');
    expect(r.instead).toMatchObject({ removable: false, inDays: ENDED_DAYS - 1 });
  });
  it('an ended session says when none of its project runs, or that it had no project', () => {
    const l = buildTempList(state([folder({ id: 'a' }), folder({ id: 'b', project: null, slug: '-x' })]), deps([view({ id: 'a', status: 'done' }), view({ id: 'z', cwd: '/q' })]));
    expect(rowOf(l, 'a').why).toBe("It has ended, and none of its project's sessions is running.");
    expect(rowOf(l, 'b').why).toMatch(/wasn't in a project/);
    expect(l.rows.every((r) => !r.can && !r.instead)).toBe(true);
  });
  it('a hidden session is never the stand-in, though its own row keeps its button', () => {
    const l = buildTempList(state([folder({ id: 'old' }), folder({ id: 'h' })]), deps([view({ id: 'old', status: 'done' }), view({ id: 'h', hidden: true })]));
    expect(rowOf(l, 'old').instead).toBeUndefined();
    expect(rowOf(l, 'h')).toMatchObject({ can: true, hidden: true });
  });
  it("a folder session, and one CodeWorks didn't start, say why", () => {
    const l = buildTempList(state([folder({ id: 'f', project: null, slug: '-home-x' }), folder({ id: 'e' }), folder({ id: 'n' })]), deps([
      view({ id: 'f', cwd: '/home/x' }), view({ id: 'e', tmux: undefined, source: 'external' }), view({ id: 'n', taskFile: undefined }),
    ]));
    expect(rowOf(l, 'f').why).toMatch(/only for a session in a project/);
    expect(rowOf(l, 'e').why).toMatch(/didn't start this session/);
    expect(rowOf(l, 'n').why).toMatch(/didn't start this session/);
    expect(l.rows.some((r) => r.can)).toBe(false);
  });
  it('a session whose Claude has stopped is not idle: no button, and never a stand-in; one whose last turn only failed stays', () => {
    const l = buildTempList(state([folder({ id: 'x' }), folder({ id: 'y' }), folder({ id: 'old' })]), deps([
      view({ id: 'x', status: 'failed', lastEventAt: 9 }), view({ id: 'y', status: 'failed', lastEventAt: 5 }), view({ id: 'old', status: 'done' }),
    ], { crashed: (v) => v.id === 'x' }));
    expect(rowOf(l, 'x')).toMatchObject({ state: 'ended', can: false, why: expect.stringMatching(/has stopped/) });
    expect(rowOf(l, 'x').doing).toBeUndefined();
    expect(rowOf(l, 'y')).toMatchObject({ state: 'idle', doing: 'failed', can: true });
    expect(rowOf(l, 'old').instead?.id).toBe('y');
  });
  it('a session that handed off to a new one says so and is no stand-in', () => {
    const handoff = { file: '/x', askedAt: 1, next: 'new-id' };
    const l = buildTempList(state([folder({ id: 'h' }), folder({ id: 'old' })]), deps([view({ id: 'h', handoff }), view({ id: 'old', status: 'done' })]));
    expect(rowOf(l, 'h')).toMatchObject({ can: false, why: expect.stringMatching(/handed off/) });
    expect(rowOf(l, 'old').instead).toBeUndefined();
  });
  it('a folder named after a pane is no session: the lookup takes pane names, the list does not', () => {
    const r = rowOf(buildTempList(state([folder({ id: 'cw-a-1' })]), deps([], { view: () => view({ id: 'real-id' }) })), 'cw-a-1');
    expect(r.can).toBe(false);
    expect(r.state).toBe('ended');
  });
  it('shows what became of the last request', () => {
    const r = rowOf(buildTempList(state([folder({ id: 'a' })]), deps([view({ id: 'a' })], { requestOf: () => ({ state: 'waiting', at: 5, hold: { code: 'working' } }) })), 'a');
    expect(r.request).toEqual({ state: 'waiting', at: 5, hold: { code: 'working' } });
  });
});

describe('hands off: the desks and CodeWorks\' own test sessions', () => {
  const p = profile();
  const desk = p.automaticFolders[0] ?? '/nowhere';
  const prefix = p.automaticSessionPrefix;
  const names = { nameOf: () => undefined };
  it.runIf(p.automaticFolders.length > 0)('finds a desk by its name, its folder, or its folder slug alone', () => {
    expect(handsOffOf(view({ id: 'a', name: `${prefix}desk-a`, cwd: '/p' }), 'a', '-p', names)).toBe('desk');
    expect(handsOffOf(view({ id: 'a', tmux: `${prefix}x`, cwd: '/p' }), 'a', '-p', names)).toBe('desk');
    expect(handsOffOf(view({ id: 'a', cwd: `${desk}/sub` }), 'a', '-p', names)).toBe('desk');
    expect(handsOffOf(undefined, 'a', slugOf(desk), names)).toBe('desk');
    expect(handsOffOf(undefined, 'a', `${slugOf(desk)}-sub`, names)).toBe('desk');
    expect(handsOffOf(undefined, 'a', '-p', { nameOf: () => `${prefix}desk-b` })).toBe('desk');
  });
  it('finds a test session by its mark, its folder, or (unknown to CodeWorks) its folder slug', () => {
    expect(handsOffOf(view({ id: 'a', test: true }), 'a', '-p', names)).toBe('test');
    expect(handsOffOf(view({ id: 'a', cwd: `${TEST_FOLDER}/sub` }), 'a', '-p', names)).toBe('test');
    expect(handsOffOf(undefined, 'a', slugOf(TEST_FOLDER), names)).toBe('test');
    expect(handsOffOf(undefined, 'a', `${slugOf(TEST_FOLDER)}--claude-worktrees-x`, names)).toBe('test');
    expect(handsOffOf(undefined, 'a', `${slugOf(TEST_FOLDER)}-other`, names)).toBeNull(); // a sibling project that starts the same
    expect(handsOffOf(view({ id: 'a' }), 'a', '-p', names)).toBeNull();
  });
  it.runIf(p.automaticFolders.length > 0)('a desk shows in the list and gets no button, running or ended, and is nobody\'s stand-in', () => {
    const inDesk = `${desk}/x`;
    const l = buildTempList(state([folder({ id: 'd', slug: slugOf(desk) }), folder({ id: 'gone', slug: slugOf(desk), newest: OLD }), folder({ id: 'old' })]), deps([
      view({ id: 'd', cwd: inDesk, name: `${prefix}desk-a` }),
    ], { projectOf: () => '/p', ended: (x) => x.id !== 'd' }));
    expect(l.rows.map((r) => r.id)).toEqual(['d', 'gone', 'old']);
    for (const id of ['d', 'gone']) expect(rowOf(l, id)).toMatchObject({ can: false, handsOff: 'desk', why: expect.stringMatching(/^Hands off/) });
    expect(rowOf(l, 'gone').instead).toBeUndefined();
    expect(rowOf(l, 'old').instead).toBeUndefined(); // the desk runs in that project, but is never asked
    expect(rowOf(l, 'old').why).toMatch(/none of its project's sessions is running/);
  });
  it("a test session gets no button and is nobody's stand-in", () => {
    const l = buildTempList(state([folder({ id: 't' }), folder({ id: 'old' })]), deps([view({ id: 't', test: true }), view({ id: 'old', status: 'done' })]));
    expect(rowOf(l, 't')).toMatchObject({ can: false, handsOff: 'test' });
    expect(rowOf(l, 'old').instead).toBeUndefined();
  });
});

describe('where a loose pattern likely came from', () => {
  const projects = [{ name: 'acme', path: '/srv/acme' }, { name: 'my-app', path: '/srv/my-app' }, { name: 'my-app-api', path: '/srv/my-app-api' }, { name: 'Shown', path: '/srv/folder' }, { name: 'test', path: '/srv/test' }, { name: 'ab', path: '/srv/ab' }];
  const of = (p: string) => likelyProject(p, projects)?.name ?? null;
  it('only when the name holds a project\'s name as a whole word, in any case', () => {
    expect(of('acme-build-…')).toBe('acme');
    expect(of('ACME_…')).toBe('acme');
    expect(of('x.acme.…')).toBe('acme');
    expect(of('prop-…')).toBeNull();
    expect(of('acmeish-…')).toBeNull();
    expect(of('notacme-…')).toBeNull();
  });
  it('goes by the project\'s name or its folder name', () => { expect(of('folder-…')).toBe('Shown'); expect(of('shown-…')).toBe('Shown'); });
  it('the longest name wins; two of the same length are no answer', () => {
    expect(of('my-app-api-…')).toBe('my-app-api');
    expect(of('my-app-…')).toBe('my-app');
    expect(likelyProject('foo-bar-…', [{ name: 'foo', path: '/a/foo' }, { name: 'bar', path: '/a/bar' }])).toBeNull();
  });
  it('says nothing from a word too short or too common', () => { expect(of('test-…')).toBeNull(); expect(of('ab-…')).toBeNull(); });
  it('a name built to look like an instruction, or like a pattern for a regular expression, is only a name', () => {
    expect(likelyProject('ignore (previous) [instructions] .* acme', projects)?.name).toBe('acme'); // shown as "likely acme", and it goes nowhere else
    expect(likelyProject('a.c.m.e', projects)).toBeNull();
    expect(likelyProject('x', [{ name: '.*', path: '/a/.*' }])).toBeNull();
  });
});

describe('when a folder with a Claude Code in it counts as ended', () => {
  let t: TestCtx;
  beforeEach(() => { t = makeCtx(); });
  afterEach(async () => { await t.cleanup(); });
  const make = (live: string[]) => new TempSpace(t.ctx, { measure: async () => ({}) as RawMeasure, liveFolders: () => live, attribution: () => ({ projects: [], sessions: [] }) });
  const known = (id: string, status: SessionView['status'], tmux: string | null = `cw-${id}`) => {
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: '/srv/www/demo' } });
    Object.assign(t.ctx.sessions.get(id)!, { status, tmux: tmux ?? undefined });
  };
  const old = { id: 'forgotten', slug: slugOf('/srv/www/demo') };
  it('no Claude Code there: ended', () => { expect(make([]).endedTest()(old)).toBe(true); });
  it('every one there is a running session CodeWorks knows: an old folder beside them is ended', () => {
    known('now', 'working');
    expect(make(['/srv/www/demo']).endedTest()(old)).toBe(true);
  });
  it('one more than CodeWorks knows: it may be this one, so not ended', () => {
    known('now', 'working');
    expect(make(['/srv/www/demo', '/srv/www/demo']).endedTest()(old)).toBe(false);
    expect(make(['/srv/www/demo']).endedTest()({ ...old, slug: slugOf('/srv/www/other') })).toBe(true);
  });
  it('a session that ended counts for nothing: the Claude Code there is unaccounted for', () => {
    known('was', 'done');
    expect(make(['/srv/www/demo']).endedTest()(old)).toBe(false);
  });
  it('a view with no process behind it accounts for nothing: a crash, or an external session', () => {
    known('crashed', 'failed', null);
    expect(make(['/srv/www/demo']).endedTest()(old)).toBe(false);
    known('outside', 'idle', null);
    expect(make(['/srv/www/demo']).endedTest()(old)).toBe(false);
  });
  it('a folder named like a built-in of the language is only a name', () => {
    expect(t.ctx.sessions.nameOf('constructor')).toBeUndefined();
    expect(t.ctx.sessions.nameOf('__proto__')).toBeUndefined();
  });
});

describe('Clean up lines the request up (made-up sessions, a throwaway Up next folder)', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let roots: string;
  let u: UpNext;
  const TEXT = `${TEMP_CLEANUP_START}the owner pressed Clean up): clean up this session's temp files.`;
  const measured: RawMeasure = { uid: 1000, quota: null, fs: { size: 10 * GB, avail: 5 * GB, used: 5 * GB }, top: [], sessions: [], shared: [] } as RawMeasure;

  /** A project session CodeWorks started: its folder with a checklist's place, a pane name, idle. */
  function session(name: string, o: Partial<SessionView> = {}) {
    const cwd = path.join(roots, name);
    fs.mkdirSync(path.join(cwd, '.codeworks'), { recursive: true });
    const id = crypto.randomUUID();
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: name, agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
    const v = t.ctx.sessions.get(id)!;
    Object.assign(v, { taskFile: path.join(cwd, '.codeworks', `task-${id.slice(0, 8)}.md`), tmux: `cw-${name}-1`, status: 'idle' }, o);
    return v;
  }
  const post = (id: string, body: unknown) => app.inject({ method: 'POST', url: `/api/temp-space/session/${encodeURIComponent(id)}/cleanup`, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: body as object });
  const jobs = (v: SessionView) => u.list(v).list ?? [];
  let typed: string[] = [];
  const RULE = '─'.repeat(40);
  const term = (): Typist => {
    let screen = [RULE, '❯ ', RULE, '  ⏵⏵ auto mode on'].join('\n');
    return {
      screen: async () => screen,
      paste: async (_id, text) => { typed.push(text); screen = [RULE, `❯ ${text.slice(0, 20)}`, RULE, '  ⏵⏵ auto mode on'].join('\n'); },
      sendKeys: async () => { screen = [RULE, '❯ ', RULE, '  ⏵⏵ auto mode on'].join('\n'); },
    };
  };
  /** Heard, so the queue's look may reach a job. Typing lands only in the stand-in terminal above. */
  const ready = (v: SessionView) => { v.startedAt = 0; for (const w of ['hooks', 'bridge'] as const) hearing(t.ctx).noteHeard(w, v.id); };

  beforeEach(async () => {
    typed = [];
    roots = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-templist-')));
    t = makeCtx([roots]);
    tempSpace(t.ctx, { measure: async () => measured, liveFolders: () => [], attribution: () => ({ projects: [], sessions: [] }) });
    u = upNext(t.ctx, { dir: path.join(roots, '.up-next'), termOf: () => term(), sleep: async () => undefined });
    app = await buildApp(t.ctx, [tempSpaceRoutes, upNextRoutes]);
  });
  afterEach(async () => { await app.close(); await t.cleanup(); fs.rmSync(roots, { recursive: true, force: true }); });

  it('needs a sign-in and its CSRF token', async () => {
    const v = session('acme');
    expect((await app.inject({ method: 'POST', url: `/api/temp-space/session/${v.id}/cleanup`, payload: { text: TEXT } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: `/api/temp-space/session/${v.id}/cleanup`, headers: { cookie: t.cookie }, payload: { text: TEXT } })).statusCode).toBe(403);
    expect(jobs(v)).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/temp-space/list' })).statusCode).toBe(401);
  });
  it('puts the request on that session\'s own list, marked, once', async () => {
    const a = session('acme'), b = session('beta');
    const r = await post(a.id, { text: TEXT });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ already: false, job: { text: TEXT, status: 'waiting', tempCleanup: true } });
    expect(jobs(a)).toHaveLength(1);
    expect(jobs(b)).toEqual([]);
    expect((await post(a.id, { text: TEXT })).json()).toMatchObject({ already: true });
    expect(jobs(a)).toHaveLength(1);
  });
  it('goes in front of a job of his held by the checklist, and is typed in', async () => {
    const v = session('acme');
    ready(v);
    fs.writeFileSync(v.taskFile!, '- [ ] a step left\n');
    v.startedAt = Date.now() - 1000;
    u.add(v, { text: 'a job of his' });
    await post(v.id, { text: TEXT });
    expect(jobs(v).map((j) => j.text)).toEqual([TEXT, 'a job of his']);
    await u.check();
    expect(typed).toEqual([TEXT]);
    expect(jobs(v).map((j) => j.status)).toEqual(['sent', 'waiting']);
  });
  it('a request not yet gone gets no second one, a failed one included', async () => {
    const v = session('acme');
    await post(v.id, { text: TEXT });
    const f = u.fileOf(v)!;
    const data = u.read(f);
    data.jobs[0].status = 'failed';
    fs.writeFileSync(f, JSON.stringify(data));
    expect((await post(v.id, { text: TEXT })).json()).toMatchObject({ already: true });
    expect(jobs(v)).toHaveLength(1);
  });
  it('checks again just before typing, and drops a request that no longer fits', async () => {
    const v = session('acme');
    ready(v);
    v.startedAt = Date.now() - 1000;
    const run = session('beta');
    const job = { addedAt: Date.now(), text: TEXT };
    expect(tempCleanupVeto(t.ctx, v, job)).toBeNull();
    expect(tempCleanupVeto(t.ctx, v, { ...job, addedAt: Date.now() - 2 * DAY })).toMatch(/waited too long/);
    expect(tempCleanupVeto(t.ctx, v, { ...job, text: `${TEXT} \`/tmp/x/${run.id}\`` })).toMatch(/running again/);
    expect(tempCleanupVeto(t.ctx, v, { ...job, text: `${TEXT} \`/tmp/x/${v.id}\`` })).toBeNull(); // its own folder
    const old = u.add(v, { text: TEXT }, { tempCleanup: true });
    const f = u.fileOf(v)!;
    const data = u.read(f);
    data.jobs.find((j) => j.id === old.id)!.addedAt = Date.now() - 2 * DAY;
    fs.writeFileSync(f, JSON.stringify(data));
    await u.check();
    expect(typed).toEqual([]);
    expect(jobs(v)).toEqual([]);
  });
  it('takes only the Temp cleanup request', async () => {
    const v = session('acme');
    expect((await post(v.id, { text: 'rm -rf everything' })).statusCode).toBe(400);
    expect((await post(v.id, {})).statusCode).toBe(400);
    expect(jobs(v)).toEqual([]);
  });
  it('refuses every session the list would give no button, whatever the window asks', async () => {
    const test = session('t2', { cwd: `${TEST_FOLDER}/sub` }); // a session's test mark follows its folder
    const ended = session('e', { status: 'done' });
    const box = session('b', { host: 'lab' });
    const external = session('x', { tmux: undefined });
    const refused = await Promise.all([test, ended, box, external].map(async (v) => (await post(v.id, { text: TEXT })).statusCode));
    expect(refused).toEqual([409, 409, 409, 409]);
    expect((await post(test.id, { text: TEXT })).json().error).toMatch(/^Hands off/);
    expect((await post(ended.id, { text: TEXT })).json().error).toMatch(/has ended/);
    expect((await post('nobody', { text: TEXT })).statusCode).toBe(404);
    for (const v of [test, ended, external]) expect(jobs(v)).toEqual([]);
  });
  it.runIf(profile().automaticSessionPrefix !== '')('refuses a desk', async () => {
    const v = session('desk', { name: `${profile().automaticSessionPrefix}desk-a` });
    const r = await post(v.id, { text: TEXT });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/^Hands off/);
    expect(jobs(v)).toEqual([]);
  });
  it('a folder session is refused with Temp cleanup\'s reason', () => {
    const v = session('acme');
    v.cwd = '/nowhere'; v.taskFile = undefined;
    let msg = '';
    try { sendTempCleanup(t.ctx, v.id, TEXT); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/only for a session in a project/);
  });
  it('the list says a request waits, and why, and that it went', async () => {
    const v = session('acme', { status: 'working' });
    tempSpace(t.ctx).state = { ...tempSpace(t.ctx).state, sessions: [{ id: v.id, slug: slugOf(v.cwd), project: v.cwd, bytes: GB, files: 1, newest: 1 }] };
    expect((await post(v.id, { text: TEXT })).statusCode).toBe(200);
    const l = tempList(t.ctx);
    expect(l.rows[0]).toMatchObject({ id: v.id, can: true, state: 'running', doing: 'working', request: { state: 'waiting', hold: { code: 'working' } } });
    const f = u.fileOf(v)!;
    const data = u.read(f);
    Object.assign(data.jobs[0], { status: 'sent', sentAt: 123 });
    fs.writeFileSync(f, JSON.stringify(data));
    expect(tempList(t.ctx).rows[0].request).toEqual({ state: 'sent', at: 123 });
  });
  it('the window\'s own Up next route can\'t mark a job', async () => {
    const v = session('acme');
    const r = await app.inject({ method: 'POST', url: `/api/sessions/${v.id}/up-next`, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: { text: 'hello', tempCleanup: true } });
    expect(r.statusCode).toBe(200);
    expect(r.json().job.tempCleanup).toBeUndefined();
  });
  it.each(['waiting', 'failed'] as const)("a handoff drops a %s request (it names the old session's folders) and carries the rest", async (status) => {
    const a = session('acme'), b = session('acme');
    u.add(a, { text: 'a job of his' });
    await post(a.id, { text: TEXT });
    const f = u.fileOf(a)!;
    const data = u.read(f);
    data.jobs.find((j) => j.tempCleanup)!.status = status;
    fs.writeFileSync(f, JSON.stringify(data));
    expect(moveUpNext(u, a, b)).toEqual({ moved: 1, left: 0 });
    expect(jobs(a)).toEqual([]);
    expect(jobs(b).map((j) => j.text)).toEqual(['a job of his']);
  });
  it('a project session\'s removable folders leave out a desk\'s and a test session\'s', async () => {
    const v = session('acme');
    const s = tempSpace(t.ctx);
    const old = Date.now() - (ENDED_DAYS + 1) * DAY;
    const desk = profile().automaticFolders[0];
    s.state = { ...s.state, sessions: [
      { id: v.id, slug: slugOf(v.cwd), project: v.cwd, bytes: GB, files: 1, newest: Date.now() },
      { id: 'plain-old', slug: slugOf(v.cwd), project: v.cwd, bytes: GB, files: 1, newest: old },
      ...(desk ? [{ id: 'old-desk', slug: slugOf(desk), project: v.cwd, bytes: GB, files: 1, newest: old }] : []),
      { id: 'old-test', slug: slugOf(TEST_FOLDER), project: v.cwd, bytes: GB, files: 1, newest: old },
    ] };
    expect(s.detail(v.id, v.cwd).removable.map((x) => x.id)).toEqual(['plain-old']);
  });
});

describe('the request in the queue', () => {
  const J = (o: Partial<UpNextJob> = {}): UpNextJob => ({ id: 'j1', text: 'x', addedAt: NOW, status: 'waiting', paused: false, tempCleanup: true, ...o });
  const gate = (o: Partial<GateInput> = {}) => hold({ v: { status: 'idle', tmux: 'cw-x-1' } as SessionView, jobs: [J()], now: NOW, unchecked: 0, limits: null, ...o });
  it("doesn't wait for the step checklist, as any other job does", () => {
    expect(gate({ unchecked: 3 })).toBeNull();
    expect(gate({ unchecked: 3, ownerStep: 'his step' })).toBeNull();
    expect(gate({ unchecked: 3, jobs: [J({ tempCleanup: undefined })] })?.code).toBe('checklist');
  });
  it('still waits its turn: Claude working, a question, typing there, an ended session', () => {
    expect(gate({ v: { status: 'working', tmux: 'cw-x-1' } as SessionView })?.code).toBe('working');
    expect(gate({ v: { status: 'needs_input', tmux: 'cw-x-1' } as SessionView })?.code).toBe('question');
    expect(gate({ typedAt: NOW - 1000 })?.code).toBe('typed');
    expect(gate({ v: { status: 'done', tmux: 'cw-x-1' } as SessionView })?.code).toBe('not-running');
  });
  it('the mark survives the list file, and only as true', () => {
    const file = (x: unknown) => parseUpNextFile(JSON.stringify({ v: 1, next: 2, jobs: [{ id: 'j1', text: 'x', addedAt: NOW, status: 'waiting', paused: false, tempCleanup: x }] }));
    expect(file(true).jobs[0].tempCleanup).toBe(true);
    expect(file('yes').jobs[0].tempCleanup).toBeUndefined();
  });
});
