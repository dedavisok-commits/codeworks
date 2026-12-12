import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import todoRoutes from '../src/routes/todo.js';
import modRoutes from '../src/routes/mod.js';
import { HOOK_TOKEN } from '../src/config.js';
import { todoTracker, TodoTracker, type TodoView } from '../src/services/todo.js';
import { MIN_TRACK, TRACK_OF, atTrack, readEntries, readReminders, trackEta, trackOf, withEntry, type TrackEntry } from '../src/lib/trackRecord.js';
import { makeCtx, type TestCtx } from './testctx.js';
import { TEST_FOLDER } from '../src/lib/testRuns.js';

// The feature "Track record for Claude's time estimates": every timed step with an ETA line is kept beside the work it
// really took, past the checklist it came from; the To-do & plan window shows how Claude's estimates usually hold, a
// second figure at that track record, and the reminders CodeWorks gave Claude about its checklist.

const MIN = 60_000;
const T = Math.floor(Date.now() / MIN) * MIN - 3 * 86_400_000;
const at = (min: number) => T + Math.round(min * MIN);

const A = 'a1110001-0000-4000-8000-000000000001'; // two checklists, one after the other
const B = 'b2220002-0000-4000-8000-000000000002'; // another session: reminders are each session's own
const C = 'c3330003-0000-4000-8000-000000000003'; // a CodeWorks test session: never in the record

let t: TestCtx;
let app: FastifyInstance;
let tmp: string;
let demo: string;
let fileA: string;

const ev = (id: string, min: number, kind: string, payload: Record<string, unknown> = {}) =>
  t.ctx.sessions.ingest({ ts: at(min), session_id: id, project: 'demo', agent: 'main', kind, summary: kind, payload });
const write = (file: string, md: string, min: number) => { fs.writeFileSync(file, md); fs.utimesSync(file, new Date(at(min)), new Date(at(min))); };
const save = (id: string, file: string, md: string, min: number) => { write(file, md, min); ev(id, min, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: file } }); };
const view = (id: string, min: number): TodoView => todoTracker(t.ctx).view(t.ctx.sessions.get(id)!, { planFile: null, projectRoot: demo, now: at(min) });
const step = (text: string, done: boolean, eta?: string, who?: string) => `- [${done ? 'x' : ' '}] ${text}\n${who ? `  - Who: ${who}\n` : ''}${eta ? `  - ETA: ${eta}\n` : ''}`;
const mod = (body: Record<string, unknown>, token = HOOK_TOKEN) => app.inject({ method: 'POST', url: '/api/mod/reminder', payload: body, headers: { authorization: `Bearer ${token}` }, remoteAddress: '127.0.0.1' });

beforeAll(async () => {
  t = makeCtx();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwtrack-')));
  demo = path.join(tmp, 'demo');
  fs.mkdirSync(path.join(demo, '.codeworks'), { recursive: true });
  fileA = path.join(demo, '.codeworks', `task-${A.slice(0, 8)}.md`);
  t.ctx.snapshot.projects = [{ name: 'demo', path: demo, root: tmp }];
  todoTracker(t.ctx);
  app = await buildApp(t.ctx, [todoRoutes, modRoutes]);
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

describe('the track record, worked out (lib/trackRecord.ts)', () => {
  const entry = (n: number, est: number, work: number): TrackEntry => ({ id: `l|s${n}`, at: at(n), text: `step ${n}`, estimateMin: est, workMin: work, steps: 1, sessionId: A, project: 'demo' });

  it('the latest 20 timed steps: their work over their estimates (one decimal), and how many finished within them', () => {
    expect(trackOf([])).toEqual({ count: 0, ratio: null, within: 0 });
    expect(trackOf([entry(1, 10, 16), entry(2, 10, 10), entry(3, 5, 4)])).toEqual({ count: 3, ratio: 1.2, within: 2 });
    // 25 kept: only the latest 20 count (the 5 oldest, each far over, are left out), whatever order they are kept in.
    const many = [...Array.from({ length: 5 }, (_, i) => entry(i, 1, 60)), ...Array.from({ length: 20 }, (_, i) => entry(100 + i, 10, 15))].reverse();
    expect(trackOf(many)).toEqual({ count: TRACK_OF, ratio: 1.5, within: 0 });
    // Far under: never 0 times.
    expect(trackOf([entry(1, 60, 0)]).ratio).toBe(0.1);
  });

  it('a step ticked again replaces its own entry; the oldest go past the cap', () => {
    let e = withEntry([], entry(1, 10, 5));
    e = withEntry(e, { ...entry(1, 10, 9), at: at(50) });
    expect(e).toEqual([{ ...entry(1, 10, 9), at: at(50) }]);
    e = withEntry(e, entry(2, 5, 5), 1);
    expect(e.map((x) => x.id)).toEqual(['l|s1']); // the latest (at 50) stays
  });

  it('the second figure: each open step that is Claude\'s, its estimate × the ratio, less the running step\'s work', () => {
    const s = (estimateMin: number | null, o: Partial<{ done: boolean; current: boolean; workMin: number; waitsOnOwner: boolean }> = {}) =>
      ({ done: false, current: false, workMin: null as number | null, waitsOnOwner: false, estimateMin, ...o });
    expect(atTrack(10, 1.6)).toBe(16);
    expect(atTrack(1, 0.1)).toBe(1);
    expect(trackEta([s(10, { done: true }), s(20, { current: true, workMin: 5 }), s(10), s(null, { waitsOnOwner: true })], 1.5)).toBe(25 + 15);
    expect(trackEta([s(10, { current: true, workMin: 40 }), s(null)], 1.5)).toBeNull(); // a step left has no estimate
    expect(trackEta([s(10, { current: true, workMin: 40 })], 1.5)).toBe(1); // past even that: never 0 while steps are left
    expect(trackEta([s(10, { done: true })], 1.5)).toBeNull();
  });

  it('reads back only well-formed entries and reminders', () => {
    expect(readEntries(null)).toEqual([]);
    expect(readEntries([entry(1, 10, 5), { id: 'x', at: 1, estimateMin: 0, workMin: 1 }, { id: '', at: 1, estimateMin: 5, workMin: 1 }, 'junk'])).toEqual([entry(1, 10, 5)]);
    expect(readReminders([{ at: 1, sessionId: A, project: 'demo', kind: 'mid-turn', reasons: ['a', 3] }, { at: 2, kind: 'other' }])).toEqual([{ at: 1, sessionId: A, project: 'demo', kind: 'mid-turn', reasons: ['a'] }]);
  });
});

describe('the To-do & plan view keeps the record as steps are ticked', () => {
  const L1 = [['Read the hooks', '10 min'], ['Add the route', '5 min'], ['Write the tests', '10 min'], ['Wire the window', '4 min'], ['Tidy up', '6 min'], ['Check the help', ''], ['Pair the phone', '5 min']] as const;
  const list1 = (ticked: number, together = false) => L1.map(([text, eta], i) => step(text, i < ticked || (together && (i === 3 || i === 4) && ticked >= 3), eta || undefined, text === 'Pair the phone' ? 'the owner' : undefined)).join('');

  it('each timed step with an ETA line, as it is ticked; steps ticked together count as one; no ETA or waits on the owner are left out', () => {
    ev(A, 0, 'session_start', { cwd: demo, source: 'startup' });
    t.ctx.sessions.get(A)!.taskFile = fileA;
    ev(A, 1, 'prompt', { prompt: 'build the route and its window' });
    save(A, fileA, list1(0), 2);
    let r = view(A, 3);
    expect(r.track).toMatchObject({ count: 0, ratio: null, within: 0, enough: false, etaMin: null, steps: [], reminders: [] });
    save(A, fileA, list1(1), 12); // 10 min on a 10 min estimate: within
    save(A, fileA, list1(2), 20); // 8 min on 5: over
    save(A, fileA, list1(3), 26); // 6 min on 10: within
    save(A, fileA, list1(3, true), 40); // steps 4 and 5 ticked together: 14 min on 4 + 6
    save(A, fileA, list1(6), 45); // no ETA line: left out
    save(A, fileA, list1(7), 50); // waits on the owner: his time, not Claude's
    r = view(A, 51);
    expect(r.track.steps.map((e) => [e.text, e.estimateMin, e.workMin, e.steps])).toEqual([
      ['Wire the window', 10, 14, 2], ['Write the tests', 10, 6, 1], ['Add the route', 5, 8, 1], ['Read the hooks', 10, 10, 1],
    ]);
    expect(r.track.steps[0]).toMatchObject({ at: at(40), sessionId: A, project: 'demo' });
    // 38 min of work on 35 min of estimates; under 5 timed steps, so no second figure yet.
    expect(r.track).toMatchObject({ count: 4, ratio: 1.1, within: 2, enough: false, etaMin: null });
    expect(4).toBeLessThan(MIN_TRACK);
  });

  it('the record outlives the checklist: the next task adds to it, and from 5 timed steps the second figure appears', () => {
    const list2 = (a: boolean) => step('Plan the screen', a, '10 min') + step('Build the screen', false, '20 min') + step('Test the screen', false, '10 min') + step('Show the owner', false, '5 min', 'the owner');
    ev(A, 60, 'prompt', { prompt: 'next: the screen' });
    save(A, fileA, list2(false), 61);
    save(A, fileA, list2(true), 71); // 10 min on 10
    const r = view(A, 76);
    expect(r.track).toMatchObject({ count: 5, ratio: 1.1, within: 3, enough: true }); // 48 on 45
    expect(r.track.steps.map((e) => e.text)).toEqual(['Plan the screen', 'Wire the window', 'Write the tests', 'Add the route', 'Read the hooks']);
    // Claude's own figures stay as they are; beside them, at its track record: 20 × 1.1 = 22 for the running step, less
    // the 5 min it has had, and 10 × 1.1 = 11 for the next; the step that waits on the owner isn't counted.
    expect(r.task!.eta).toMatchObject({ minutes: 25 });
    expect(r.steps.map((s) => s.trackMin)).toEqual([null, 22, 11, null]);
    expect(r.track.etaMin).toBe(17 + 11);
  });

  it('a step unticked again leaves the record; ticked again, it comes back with its new time', () => {
    const list2 = (b: boolean) => step('Plan the screen', true, '10 min') + step('Build the screen', b, '20 min') + step('Test the screen', false, '10 min') + step('Show the owner', false, '5 min', 'the owner');
    save(A, fileA, list2(true), 77); // 6 min on 20
    expect(view(A, 77).track).toMatchObject({ count: 6, within: 4 });
    save(A, fileA, list2(false), 79);
    expect(view(A, 79).track.steps.map((e) => e.text)).not.toContain('Build the screen');
    expect(view(A, 79).track.count).toBe(5);
    save(A, fileA, list2(true), 80);
    const r = view(A, 80);
    expect(r.track.count).toBe(6);
    expect(r.track.steps[0]).toMatchObject({ text: 'Build the screen', at: at(80), workMin: 9, estimateMin: 20 });
    // 57 min of work on 65 min of estimates.
    expect(r.track).toMatchObject({ ratio: 0.9, within: 4, enough: true });
    expect(r.steps.map((s) => s.trackMin)).toEqual([null, null, 9, null]);
  });

  it("is kept in the store: a restarted CodeWorks has the same record; CodeWorks' own test sessions never join it", () => {
    const again = new TodoTracker(t.ctx.kv, t.ctx.sessions, () => t.ctx.snapshot.projects as Array<{ name: string; path: string }>);
    expect(again.view(t.ctx.sessions.get(A)!, { planFile: null, projectRoot: demo, now: at(81) }).track.steps).toEqual(view(A, 81).track.steps);
    const file = path.join(tmp, 'test-task.md');
    ev(C, 80, 'session_start', { cwd: `${TEST_FOLDER}/demo` });
    t.ctx.sessions.get(C)!.taskFile = file;
    ev(C, 81, 'prompt', { prompt: 'go' });
    save(C, file, step('a', false, '5 min') + step('b', false, '5 min'), 82);
    save(C, file, step('a', true, '5 min') + step('b', false, '5 min'), 90);
    const r = todoTracker(t.ctx).view(t.ctx.sessions.get(C)!, { planFile: null, now: at(91) });
    expect(r.steps[0]).toMatchObject({ state: 'done', workMin: 8 }); // timed as ever in its own window
    expect(r.track.steps.map((e) => e.sessionId)).not.toContain(C);
    expect(r.track.count).toBe(6);
  });
});

describe('reminders CodeWorks gave Claude about its checklist (POST /api/mod/reminder)', () => {
  it('needs the hook key, a known session and a known kind', async () => {
    expect((await mod({ sessionId: A, kind: 'mid-turn' }, 'wrong')).statusCode).toBe(401);
    expect((await mod({ sessionId: 'nope', kind: 'mid-turn' })).statusCode).toBe(400);
    expect((await mod({ sessionId: A, kind: 'whenever' })).statusCode).toBe(400);
    expect(view(A, 100).track.reminders).toEqual([]);
  });

  it("each is kept with its reasons and shown in its own session's window, newest first", async () => {
    ev(B, 0, 'session_start', { cwd: demo });
    expect((await mod({ sessionId: A, kind: 'mid-turn', reasons: ["The checklist hadn't changed for 12 min of work (1 of 3 steps ticked)", 7, 'x'.repeat(400)] })).json()).toEqual({ ok: true });
    expect((await mod({ sessionId: A, kind: 'end-of-turn', reasons: ["The turn changed files but didn't update the checklist"] })).statusCode).toBe(200);
    expect((await mod({ sessionId: B, kind: 'mid-turn' })).statusCode).toBe(200);
    const r = view(A, 100).track.reminders;
    expect(r.map((x) => x.kind)).toEqual(['end-of-turn', 'mid-turn']);
    expect(r[1]).toMatchObject({ sessionId: A, project: 'demo', reasons: ["The checklist hadn't changed for 12 min of work (1 of 3 steps ticked)", 'x'.repeat(300)] });
    expect(r[0].at).toBeGreaterThanOrEqual(r[1].at);
    expect(view(B, 100).track.reminders).toEqual([expect.objectContaining({ sessionId: B, kind: 'mid-turn', reasons: [] })]);
    // Kept in the store too.
    expect(new TodoTracker(t.ctx.kv, t.ctx.sessions).view(t.ctx.sessions.get(A)!, { planFile: null, now: at(100) }).track.reminders).toHaveLength(2);
  });

  it('GET /api/sessions/:id/todo carries the record', async () => {
    const b = (await app.inject({ method: 'GET', url: `/api/sessions/${A}/todo`, headers: { cookie: t.cookie } })).json();
    expect(Object.keys(b.track).sort()).toEqual(['count', 'enough', 'etaMin', 'ratio', 'reminders', 'steps', 'within']);
    expect(b.track).toMatchObject({ count: 6, enough: true, ratio: 0.9 });
    expect(b.steps[2].trackMin).toBe(9);
  });
});
