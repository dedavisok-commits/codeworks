import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import featureRoutes from '../../src/routes/features.js';
import { browserHeaders, setFeature, viaTestHeader } from '../helpers/featureSwitch.js';
import { setCallingPane } from '../../src/services/callerProcess.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import type { CatchRow } from '../../src/lib/catchUp.js';
import { debtOf, effective, joinTurn, makesCard, notVerified, parkDate, turnFacts } from '../../src/features/finished-work/rules.js';
import { profile } from '../../src/profile/index.js';
import { counts, foldStop } from '../../src/features/finished-work/service.js';
import { allCards, CARDS } from '../../src/features/finished-work/store.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { expectFast } from '../helpers/timing.js';

// The Finished-work queue. Invented stand-ins only.

const row = (r: Partial<CatchRow>): CatchRow => ({ ts: 0, agent: 'main', kind: 'post_tool_use', summary: '', tool: '', file: '', command: '', stdout: '', error: '', interrupt: false, ...r });
const edit = (ts: number, file = '/w/demo/a.ts') => row({ ts, tool: 'Edit', file });
const nothing = { openErrors: 0, openSteps: 0, uncommitted: 0 };

describe('the job rules', () => {
  it('a turn makes a card only when it changed a file or made a commit', () => {
    expect(makesCard(turnFacts([row({ ts: 1, tool: 'Read', file: '/w/demo/a.ts' })], '/w/demo'))).toBe(false);
    expect(makesCard(turnFacts([edit(1)], '/w/demo'))).toBe(true);
    const commit = row({ ts: 2, tool: 'Bash', command: 'git commit -m x', stdout: '[main 1a2b3c4] x' });
    expect(makesCard(turnFacts([commit], '/w/demo'))).toBe(true);
  });

  it('later turns join the job: files by name, commits by hash, turns counted, the latest reply kept', () => {
    const t1 = turnFacts([edit(10), edit(11, '/w/demo/b.ts')], '/w/demo');
    const t2 = turnFacts([edit(20), row({ ts: 21, tool: 'Bash', command: 'git commit -m y', stdout: '[main 1a2b3c4] y' })], '/w/demo');
    const j = joinTurn(joinTurn(null, t1, { asked: 'Make it', reply: 'one' }), t2, { asked: 'ignored', reply: 'two' });
    expect(j.turns).toBe(2);
    expect(j.asked).toBe('Make it');
    expect(j.reply).toBe('two');
    expect(j.files.map((f) => [f.path, f.edits])).toEqual([['a.ts', 2], ['b.ts', 1]]);
    expect(j.fileCount).toBe(2);
    expect(j.commits.map((c) => c.hash)).toEqual(['1a2b3c4']);
    expect(j.lastEditAt).toBe(20);
  });

  it('not verified: edit with no check, check before the last edit, a failed run, open errors, open steps, uncommitted files', () => {
    const fresh = joinTurn(null, turnFacts([edit(10)], '/w/demo'), { asked: '', reply: '' });
    expect(notVerified(fresh, nothing)).toEqual(['No test or build ran in this job.']);
    const early = turnFacts([row({ ts: 5, tool: 'Bash', command: 'npm test', kind: 'post_tool_use' }), edit(10)], '/w/demo');
    expect(notVerified(joinTurn(null, early, { asked: '', reply: '' }), nothing)).toEqual(['No test or build ran after the last edit.']);
    const checked = turnFacts([edit(10), row({ ts: 12, tool: 'Bash', command: 'npm test', kind: 'post_tool_use' })], '/w/demo');
    const ok = joinTurn(null, checked, { asked: '', reply: '' });
    expect(notVerified(ok, nothing)).toEqual([]);
    const lines = notVerified(ok, { openErrors: 2, openSteps: 1, uncommitted: 3 });
    expect(lines).toEqual(['2 open rows in the Error inbox for this project.', '1 checklist step is still open.', '3 changed files are not committed yet.']);
    const failed = turnFacts([edit(10), row({ ts: 12, tool: 'Bash', command: 'npm test', kind: 'tool_failure', error: 'Exit code 1\nFAIL a.test.ts' })], '/w/demo');
    const f = joinTurn(null, failed, { asked: '', reply: '' });
    expect(f.failedChecks.length).toBe(1);
    expect(notVerified(f, nothing)[0]).toMatch(/^The last test or build run reported:/);
    // A later turn whose checks passed clears it; a turn with no check leaves it.
    const pass = turnFacts([row({ ts: 30, tool: 'Bash', command: 'npm test', kind: 'post_tool_use' })], '/w/demo');
    expect(joinTurn(f, pass, { asked: '', reply: '' }).failedChecks).toEqual([]);
    expect(joinTurn(f, turnFacts([edit(40)], '/w/demo'), { asked: '', reply: '' }).failedChecks.length).toBe(1);
  });

  it('debt: open cards only, not parked ones until their date, oldest first', () => {
    const c = (id: number, firstAt: number, status: 'open' | 'parked' | 'reviewed' | 'sent_back', parkedUntil: number | null = null) => ({ id, firstAt, status, parkedUntil });
    const cards = [c(1, 30, 'open'), c(2, 10, 'open'), c(3, 5, 'parked', 1000), c(4, 6, 'parked', 50), c(5, 1, 'reviewed'), c(6, 2, 'sent_back')];
    expect(debtOf(cards, 100).map((x) => x.id)).toEqual([4, 2, 1]);
    expect(effective(cards[2], 100)).toBe('parked');
    expect(effective(cards[3], 100)).toBe('open');
  });

  it('a park date must be in the future and within a year', () => {
    expect(parkDate(1000, 2000)).toBeNull();
    expect(parkDate('x', 2000)).toBeNull();
    expect(parkDate(5000, 2000)).toBe(5000);
    expect(parkDate(2000 + 400 * 86_400_000, 2000)).toBeNull();
  });

  it('a 1 MB turn is quick to read', () => {
    const rows = Array.from({ length: 4000 }, (_, i) => edit(i, `/w/demo/${'x'.repeat(250)}${i}.ts`));
    expectFast('4000 edits', () => turnFacts(rows, '/w/demo'), 1000);
  });
});

describe('the queue through its routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  const proj = (n: string) => path.join(root, n);
  const owner = (url: string, payload: unknown = {}) => app.inject({ method: 'POST', url, headers: browserHeaders(t), payload: payload as object });
  const last = (id: number) => allCards(t.ctx.db).find((c) => c.id === id)!.lastEvent;
  const get = (url: string, headers: Record<string, string> = browserHeaders(t)) => app.inject({ method: 'GET', url, headers });
  let clock = 1_000_000;
  function session(project: string, over: Record<string, unknown> = {}): string {
    const id = crypto.randomUUID();
    fs.mkdirSync(path.join(proj(project), '.codeworks'), { recursive: true });
    t.ctx.sessions.ingest({ ts: clock++, session_id: id, project, agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj(project) } });
    Object.assign(t.ctx.sessions.get(id)!, { status: 'idle', ...over });
    return id;
  }
  const ev = (sid: string, project: string, kind: string, payload: unknown, ts = clock++) => t.ctx.events.add({ ts, session_id: sid, project, agent: 'main', kind, summary: '', payload });
  /** A turn: a prompt, an edit, optionally a test, then the stop. */
  function turn(sid: string, project: string, o: { edit?: boolean; test?: boolean; prompt?: string; reply?: string } = {}) {
    ev(sid, project, 'prompt', { prompt: o.prompt ?? 'Please change a.ts' });
    if (o.edit !== false) ev(sid, project, 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: path.join(proj(project), 'a.ts') } });
    if (o.test) ev(sid, project, 'post_tool_use', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: 'ok' } });
    const stop = ev(sid, project, 'stop', { last_assistant_message: o.reply ?? 'Done.' });
    return foldStop(t.ctx, stop);
  }

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwfin-')));
    for (const p of ['alpha', 'beta']) fs.mkdirSync(proj(p), { recursive: true });
    t = makeCtx([root]);
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems.filter((p) => /finished-work/.test(p))).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  });
  afterAll(async () => { setCallingPane(null); setViaApacheForTests(null); await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  beforeEach(() => { t.ctx.db.exec(`DELETE FROM ${CARDS}`); setCallingPane(null); });

  it('a turn with a change makes a card; a question makes none; the next turn joins the same card', async () => {
    const sid = session('alpha');
    expect(turn(sid, 'alpha', { edit: false })).toBeNull();
    const id = turn(sid, 'alpha', { prompt: 'Change a.ts', reply: 'Changed it.' });
    expect(id).not.toBeNull();
    expect(turn(sid, 'alpha', { test: true, reply: 'Tested.' })).toBe(id);
    const cards = allCards(t.ctx.db);
    expect(cards).toHaveLength(1);
    expect(cards[0].facts.turns).toBe(2);
    expect(cards[0].facts.asked).toBe('Change a.ts');
    expect(cards[0].facts.reply).toBe('Tested.');
    const list = (await get('/api/finished-work')).json();
    expect(list.debt).toBe(1);
    expect(list.cards[0]).toMatchObject({ id, project: 'alpha', status: 'open' });
    expect(list.cards[0].notVerified).not.toContain('No test or build ran in this job.');
  });

  it('a repeated stop is not folded twice', () => {
    const sid = session('alpha');
    ev(sid, 'alpha', 'post_tool_use', { tool_name: 'Edit', tool_input: { file_path: path.join(proj('alpha'), 'a.ts') } });
    const stop = ev(sid, 'alpha', 'stop', {});
    foldStop(t.ctx, stop);
    foldStop(t.ctx, stop);
    expect(allCards(t.ctx.db)[0].facts.turns).toBe(1);
  });

  it('leaves out test sessions and hidden ones', async () => {
    const base = { id: 'x', project: 'alpha', cwd: proj('alpha'), status: 'idle' } as never;
    expect(counts({ ...(base as object), test: true } as never)).toBe(false);
    const prefix = profile().automaticSessionPrefix;
    if (prefix) expect(counts({ ...(base as object), tmux: `${prefix}desk` } as never)).toBe(false);
    expect(counts(base)).toBe(true);
    const hid = session('alpha');
    t.ctx.sessions.setHidden(hid, true);
    turn(hid, 'alpha');
    expect(allCards(t.ctx.db)).toHaveLength(0);
  });

  it('the list is for the person: a Claude session\'s own call is refused', async () => {
    turn(session('alpha'), 'alpha');
    setCallingPane(async () => ({ sessionId: 'x' } as never));
    expect((await get('/api/finished-work')).statusCode).toBe(403);
    expect((await get('/api/finished-work/count')).statusCode).toBe(403);
  });

  it('Land, Send back and Park are the person\'s only', async () => {
    const id = turn(session('alpha'), 'alpha')!;
    for (const [url, body] of [['land', {}], ['send-back', { note: 'x' }], ['park', { until: Date.now() + 1e6 }], ['unpark', {}]] as const) {
      const r = await app.inject({ method: 'POST', url: `/api/finished-work/${url}`, payload: { id, ...body } });
      expect([401, 403]).toContain(r.statusCode);
    }
    expect(allCards(t.ctx.db)[0].status).toBe('open');
  });

  it('Land marks it reviewed, and the debt drops; a new change after that is a new card', async () => {
    const sid = session('alpha');
    const id = turn(sid, 'alpha')!;
    // Nothing but the project folder, which is no git repository: uncommitted is not known, so Land goes straight through.
    const r = await owner('/api/finished-work/land', { id, lastEvent: last(id) });
    expect(r.json()).toMatchObject({ landed: true });
    expect((await get('/api/finished-work/count')).json().count).toBe(0);
    const again = turn(sid, 'alpha')!;
    expect(again).not.toBe(id);
  });

  it('Send back queues the note in the session\'s Up next and the card waits as sent back; its next change reopens it', async () => {
    const sid = session('alpha', { tmux: `cw-fin-test-${process.pid}`, taskFile: path.join(proj('alpha'), '.codeworks', 'task-fin.md') });
    const id = turn(sid, 'alpha')!;
    expect((await owner('/api/finished-work/send-back', { id, lastEvent: last(id), note: ' ' })).statusCode).toBe(400);
    const r = await owner('/api/finished-work/send-back', { id, lastEvent: last(id), note: 'Also rename the helper.' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ sent: true });
    expect(allCards(t.ctx.db)[0]).toMatchObject({ status: 'sent_back', note: 'Also rename the helper.' });
    expect((await get('/api/finished-work/count')).json().count).toBe(0);
    turn(sid, 'alpha');
    expect(allCards(t.ctx.db)[0].status).toBe('open');
  });

  it('Park hides the card from the debt until its date', async () => {
    const id = turn(session('alpha'), 'alpha')!;
    expect((await owner('/api/finished-work/park', { id, lastEvent: last(id), until: 5 })).statusCode).toBe(400);
    expect((await owner('/api/finished-work/park', { id, lastEvent: last(id), until: Date.now() + 3_600_000 })).statusCode).toBe(200);
    expect((await get('/api/finished-work/count')).json().count).toBe(0);
    t.ctx.db.prepare(`UPDATE ${CARDS} SET parked_until = ?`).run(Date.now() - 1);
    expect((await get('/api/finished-work/count')).json().count).toBe(1);
    expect((await owner('/api/finished-work/unpark', { id })).statusCode).toBe(200);
  });

  it('a press on a card that grew since it was shown is refused (409), and nothing changes', async () => {
    const sid = session('alpha');
    const id = turn(sid, 'alpha')!;
    const seen = last(id);
    turn(sid, 'alpha');
    expect(last(id)).not.toBe(seen);
    for (const [verb, extra] of [['land', {}], ['send-back', { note: 'x' }], ['park', { until: Date.now() + 1e7 }]] as const) {
      const r = await owner(`/api/finished-work/${verb}`, { id, lastEvent: seen, ...extra });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/changed since you looked/);
    }
    expect((await owner('/api/finished-work/land', { id })).statusCode).toBe(409);
    expect(allCards(t.ctx.db)[0].status).toBe('open');
  });

  it('a project holds at most 50 cards that are not dealt with', () => {
    for (let i = 0; i < 50; i++) expect(turn(session('beta'), 'beta')).not.toBeNull();
    expect(turn(session('beta'), 'beta')).toBeNull();
    expect(turn(session('alpha'), 'alpha')).not.toBeNull();
  });

  it('a sent-back card counts again after a day', async () => {
    const id = turn(session('alpha', { tmux: `cw-fin-test2-${process.pid}`, taskFile: path.join(proj('alpha'), '.codeworks', 'task-fin2.md') }), 'alpha')!;
    expect((await owner('/api/finished-work/send-back', { id, lastEvent: last(id), note: 'More.' })).statusCode).toBe(200);
    expect((await get('/api/finished-work/count')).json().count).toBe(0);
    t.ctx.db.prepare(`UPDATE ${CARDS} SET parked_until = ?`).run(Date.now() - 1);
    expect((await get('/api/finished-work/count')).json().count).toBe(1);
  });

  it('the count route also gives the oldest open jobs as one line each', async () => {
    turn(session('alpha'), 'alpha');
    const r = (await get('/api/finished-work/count')).json();
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ label: expect.any(String), project: 'alpha', line: '1 file changed' });
  });

  it('off: the marked 404, and nothing is made', async () => {
    expect((await setFeature(app, t, 'finished-work', false)).statusCode).toBe(200);
    const r = await get('/api/finished-work');
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('finished-work');
    expect((await setFeature(app, t, 'finished-work', true)).statusCode).toBe(200);
  });
});
