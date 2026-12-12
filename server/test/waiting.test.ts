import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import waitingRoutes from '../src/routes/waiting.js';
import askClaudeRoutes from '../src/routes/askClaude.js';
import { askClaude, askFileFor, parseAskFile } from '../src/services/askClaude.js';
import { errorInbox, GRACE_MS } from '../src/services/errorInbox.js';
import { CLEARED_KEEP, FIRST_SEEN_GRACE, MAX_CLEARED, waiting, type WaitingItem } from '../src/services/waiting.js';
import type { SessionView } from '../src/lib/state.js';
import { owner } from '../src/lib/owner.js';
import { makeCtx, type TestCtx } from './testctx.js';

// Home's Needs you, widened (the feature "One list of everything waiting on you"): unseen Ask AI answers, checklist
// steps and PLAN.md items whose Who line names the owner, and errors that came back, from every project. It only reads.

// After SEEN_MARKS_FROM (services/askClaude.ts): an answer from before it, with no seen mark, reads as seen.
const T0 = Date.UTC(2026, 9, 17, 15, 0);
const H = 3600_000;
const PLAN = `# Plan

## Phase 1
- [x] Set up
  - Who: the owner
- [ ] Check the tablet keyboard
  - Who: the owner
- [ ] Build the list
  - Who: Claude
- [ ] Pair the phone together
  - Who: the owner, with Claude
- [ ] First real phone pairing
  - **Who:** the owner (in person)
`;

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let now = T0;

const write = (f: string, text: string, mtime?: number) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  if (mtime !== undefined) fs.utimesSync(f, mtime / 1000, mtime / 1000);
};

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwwait-')));
  t = makeCtx([root]);
  app = await buildApp(t.ctx, [waitingRoutes, askClaudeRoutes]);
  waiting(t.ctx).clock = () => now;
  askClaude(t.ctx).clock = () => now;
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  now = T0;
  for (const e of fs.readdirSync(root)) fs.rmSync(path.join(root, e), { recursive: true, force: true });
  t.ctx.db.prepare('DELETE FROM errors').run();
  t.ctx.kv.set('waiting:firstSeen', {});
  t.ctx.kv.set('waiting:cleared', {});
});

/** A running CodeWorks session in <root>/<project>, with its checklist file named (not written). */
function session(project: string, extra: Partial<SessionView> = {}): SessionView {
  const id = crypto.randomUUID();
  const cwd = path.join(root, project);
  fs.mkdirSync(cwd, { recursive: true });
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project, agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  const v = t.ctx.sessions.get(id)!;
  v.taskFile = path.join(cwd, '.codeworks', `task-${id.slice(0, 8)}.md`);
  v.tmux = `cw-${project}-1`;
  Object.assign(v, extra);
  return v;
}
/** An Ask AI list with q1 answered at `at` (and q2 still open, q3 accepted). */
function answered(v: SessionView, at: number, text = 'Why is the build slow?') {
  const file = askFileFor(v.taskFile)!;
  const ans = (a: number) => ({ text: 'Because of X.', at: a, round: 1, question: text, helper: false });
  write(file, JSON.stringify({ v: 1, next: 4, questions: [
    { id: 'q1', text, askedAt: at - H, status: 'answered', round: 1, want: 'ask', roundAt: at - H, answers: [ans(at)] },
    { id: 'q2', text: 'Still open?', askedAt: at - H, status: 'open', round: 1, want: 'ask', roundAt: at - H, answers: [] },
    { id: 'q3', text: 'Done with?', askedAt: at - H, status: 'accepted', round: 1, want: 'ask', roundAt: at - H, answers: [ans(at)], acceptedAt: at },
  ] }));
  return file;
}
const list = () => waiting(t.ctx).list(now).items;
const kinds = (items: WaitingItem[]) => items.map((i) => `${i.kind}:${i.text}`);

describe('what is listed', () => {
  it('PLAN.md items whose Who line names the owner (and not Claude), open ones only, from every project', () => {
    write(path.join(root, 'alpha', 'PLAN.md'), PLAN, T0 - 2 * H);
    write(path.join(root, 'beta', 'docs', 'PLAN.md'), '- [ ] Pick the colours\n  - Who: the owner\n', T0 - H);
    const items = list();
    expect(kinds(items)).toEqual(['plan:Check the tablet keyboard', 'plan:First real phone pairing', 'plan:Pick the colours']);
    expect(items[0]).toMatchObject({ project: 'alpha', file: path.join(root, 'alpha', 'PLAN.md'), projectPath: path.join(root, 'alpha'), n: 2, basis: 'file', since: T0 - 2 * H, firstSeenAt: T0 });
    expect(items[2]).toMatchObject({ project: 'beta', file: path.join(root, 'beta', 'docs', 'PLAN.md'), n: 1 });
  });

  it('PLAN.md first, as the project list reads it: docs/PLAN.md is not read when PLAN.md exists', () => {
    write(path.join(root, 'alpha', 'PLAN.md'), '- [ ] One\n  - Who: the owner\n');
    write(path.join(root, 'alpha', 'docs', 'PLAN.md'), '- [ ] Two\n  - Who: the owner\n');
    expect(kinds(list())).toEqual(['plan:One']);
  });

  it("a running session's checklist steps that wait on the owner; an ended session, a box session and a link are left out", () => {
    const v = session('alpha');
    write(v.taskFile!, '- [x] Write it\n  - Who: Claude\n- [ ] Try it on the tablet\n  - Who: the owner\n', T0 - 30 * 60_000);
    const ended = session('alpha');
    write(ended.taskFile!, '- [ ] Ended one\n  - Who: the owner\n');
    ended.status = 'done';
    const box = session('alpha', { host: 'lamp2' });
    write(box.taskFile!, '- [ ] On a box\n  - Who: the owner\n');
    const linked = session('alpha');
    fs.mkdirSync(path.dirname(linked.taskFile!), { recursive: true });
    fs.symlinkSync(v.taskFile!, linked.taskFile!);
    const items = list();
    expect(kinds(items)).toEqual(['step:Try it on the tablet']);
    expect(items[0]).toMatchObject({ sessionId: v.id, project: 'alpha', file: v.taskFile, n: 2, since: T0 - 30 * 60_000, basis: 'file' });
  });

  it("Ask AI answers not seen yet: answered (not open, not accepted), since the answer's time", () => {
    const v = session('alpha');
    answered(v, T0 - 5 * 60_000);
    const items = list();
    expect(kinds(items)).toEqual(['answer:Why is the build slow?']);
    expect(items[0]).toMatchObject({ sessionId: v.id, qid: 'q1', project: 'alpha', since: T0 - 5 * 60_000, basis: 'answered' });
  });

  it('errors that came back (open again), since the time they came back; others are not listed', () => {
    const inbox = errorInbox(t.ctx);
    const back = inbox.record({ source: 'build', project: 'alpha', level: 'error', message: 'error TS2322: nope', sample: '' }, T0 - 3 * H);
    inbox.setStatus(back.id, 'fixed');
    const fixedAt = (t.ctx.db.prepare('SELECT status_at FROM errors WHERE id = ?').get(back.id) as { status_at: number }).status_at;
    inbox.record({ source: 'build', project: 'alpha', level: 'error', message: 'error TS2322: nope', sample: '' }, fixedAt + GRACE_MS + 1);
    inbox.record({ source: 'build', project: 'alpha', level: 'error', message: 'just open, never fixed', sample: '' }, T0);
    const items = list();
    expect(kinds(items)).toEqual(['error:error TS2322: nope']);
    expect(items[0]).toMatchObject({ errorId: back.id, project: 'alpha', since: fixedAt + GRACE_MS + 1, basis: 'came-back' });
  });

  it('one list, longest waiting first', () => {
    write(path.join(root, 'alpha', 'PLAN.md'), '- [ ] Old item\n  - Who: the owner\n', T0 - 10 * H);
    answered(session('beta'), T0 - H);
    expect(kinds(list())).toEqual(['plan:Old item', 'answer:Why is the build slow?']);
  });
});

describe('how long it has waited', () => {
  it("a file's item keeps the time CodeWorks first saw it, across edits to the file and restarts; gone a day, it is forgotten", () => {
    const f = path.join(root, 'alpha', 'PLAN.md');
    write(f, '- [ ] Keep me\n  - Who: the owner\n', T0 - H);
    expect(list()[0]).toMatchObject({ since: T0 - H, firstSeenAt: T0 });
    now = T0 + 2 * H;
    write(f, '- [ ] Keep me\n  - Who: the owner\n- [ ] New one\n  - Who: the owner\n', T0 + H);
    waiting(t.ctx).clock = () => now;
    const items = list();
    expect(items.find((i) => i.text === 'Keep me')).toMatchObject({ since: T0 - H, firstSeenAt: T0 });
    expect(items.find((i) => i.text === 'New one')).toMatchObject({ since: T0 + H, firstSeenAt: T0 + 2 * H });
    // Ticked: no longer listed; the record keeps it a day after it went, then drops it.
    write(f, '- [x] Keep me\n  - Who: the owner\n- [ ] New one\n  - Who: the owner\n');
    expect(kinds(list())).toEqual(['plan:New one']);
    expect(Object.keys(t.ctx.kv.get<Record<string, unknown>>('waiting:firstSeen', {}))).toHaveLength(2);
    now = T0 + 2 * H + FIRST_SEEN_GRACE - 1;
    expect(kinds(list())).toEqual(['plan:New one']);
    expect(Object.keys(t.ctx.kv.get<Record<string, unknown>>('waiting:firstSeen', {}))).toHaveLength(2);
    now = T0 + 2 * H + FIRST_SEEN_GRACE;
    expect(kinds(list())).toEqual(['plan:New one']);
    expect(Object.keys(t.ctx.kv.get<Record<string, unknown>>('waiting:firstSeen', {}))).toHaveLength(1);
  });

  it("a step that drops out of the list (its session ended) and comes back within a day keeps its time; after a day away it counts afresh", () => {
    const v = session('alpha');
    write(v.taskFile!, '- [ ] Pair the phone\n  - Who: the owner\n', T0 - H);
    expect(list()[0]).toMatchObject({ kind: 'step', since: T0 - H, firstSeenAt: T0 });
    v.status = 'done';
    now = T0 + 3 * H;
    expect(list()).toEqual([]);
    // Resumed, and its file touched meanwhile: still the time CodeWorks first saw it.
    v.status = 'idle';
    write(v.taskFile!, '- [ ] Pair the phone\n  - Who: the owner\n', T0 + 2 * H);
    now = T0 + 4 * H;
    expect(list()[0]).toMatchObject({ since: T0 - H, firstSeenAt: T0 });
    v.status = 'done';
    now = T0 + 5 * H;
    expect(list()).toEqual([]);
    now = T0 + 5 * H + FIRST_SEEN_GRACE;
    expect(list()).toEqual([]);
    v.status = 'idle';
    expect(list()[0]).toMatchObject({ since: T0 + 2 * H, firstSeenAt: T0 + 5 * H + FIRST_SEEN_GRACE });
  });

  it('never later than now, even when the file says it changed in the future', () => {
    write(path.join(root, 'alpha', 'PLAN.md'), '- [ ] Clock skew\n  - Who: the owner\n', T0 + 5 * H);
    expect(list()[0].since).toBe(T0);
  });
});

describe('linked files', () => {
  it("a project's plan or a session's checklist reached through a linked folder or a hard link is never listed", () => {
    const H2 = T0 - 2 * H;
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwwait-out-')));
    try {
      const who = `  - Who: ${owner()}\n`;
      write(path.join(outside, 'docs', 'PLAN.md'), `- [ ] Linked docs item\n${who}`, H2);
      write(path.join(outside, 'PLAN.md'), `- [ ] Linked item\n${who}`, H2);
      write(path.join(outside, 'task-linked.md'), `- [ ] Linked step\n${who}`, H2);
      // alpha: its docs folder is a link to a folder outside it (O_NOFOLLOW alone only refuses a link as the last part).
      fs.mkdirSync(path.join(root, 'alpha'), { recursive: true });
      fs.symlinkSync(path.join(outside, 'docs'), path.join(root, 'alpha', 'docs'));
      // beta: its PLAN.md is a hard link of a file elsewhere (no real path shows it).
      fs.mkdirSync(path.join(root, 'beta'), { recursive: true });
      fs.linkSync(path.join(outside, 'PLAN.md'), path.join(root, 'beta', 'PLAN.md'));
      // gamma: its docs folder is a link into another project: that plan is delta's, listed once, under delta.
      write(path.join(root, 'delta', 'docs', 'PLAN.md'), '- [ ] Delta item\n  - Who: the owner\n', T0 - H);
      fs.mkdirSync(path.join(root, 'gamma'), { recursive: true });
      fs.symlinkSync(path.join(root, 'delta', 'docs'), path.join(root, 'gamma', 'docs'));
      // A session elsewhere whose checklist is a hard link of a file elsewhere.
      const v = session('epsilon');
      fs.mkdirSync(path.dirname(v.taskFile!), { recursive: true });
      fs.linkSync(path.join(outside, 'task-linked.md'), v.taskFile!);
      write(path.join(root, 'epsilon', 'PLAN.md'), '- [ ] Fine item\n  - Who: the owner\n', T0 - 30 * 60_000);
      const items = list();
      expect(kinds(items)).toEqual(['plan:Delta item', 'plan:Fine item']);
      expect(items[0]).toMatchObject({ project: 'delta' });
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });
});

describe('it only reads', () => {
  it('listing changes no file: nothing is ticked, accepted or marked seen', () => {
    const v = session('alpha');
    const ask = answered(v, T0 - H);
    write(v.taskFile!, '- [ ] Try it\n  - Who: the owner\n');
    const plan = path.join(root, 'alpha', 'PLAN.md');
    write(plan, PLAN);
    const before = [ask, v.taskFile!, plan].map((f) => fs.readFileSync(f, 'utf8'));
    list(); list();
    expect([ask, v.taskFile!, plan].map((f) => fs.readFileSync(f, 'utf8'))).toEqual(before);
  });
});

describe('the seen mark (the Ask AI window)', () => {
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = { cookie: t.cookie, 'x-csrf-token': t.csrf }) =>
    app.inject({ method, url, payload: payload as object, headers });

  it('marks only answered questions; the answer leaves the list until a newer answer comes', async () => {
    const v = session('alpha');
    const file = answered(v, T0 - H);
    now = T0 + 60_000;
    const r = await call('POST', `/api/sessions/${v.id}/ask-claude/seen`, { ids: ['q1', 'q2', 'q3', 'nope', 7] });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ marked: 1 });
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(saved.questions.map((q: { id: string; status: string; seenAt?: number }) => [q.id, q.status, q.seenAt])).toEqual([['q1', 'answered', T0 + 60_000], ['q2', 'open', undefined], ['q3', 'accepted', undefined]]);
    expect(kinds(list())).toEqual([]);
    // Kept in the file, so it holds after a restart (read afresh, not from memory).
    expect(parseAskFile(fs.readFileSync(file, 'utf8')).questions.find((q) => q.id === 'q1')?.seenAt).toBe(T0 + 60_000);
    // Again: nothing more to mark, nothing written.
    const mtime = fs.statSync(file).mtimeMs;
    expect((await call('POST', `/api/sessions/${v.id}/ask-claude/seen`, { ids: ['q1'] })).json()).toEqual({ marked: 0 });
    expect(fs.statSync(file).mtimeMs).toBe(mtime);
    // Claude answers again (Dig deeper): unseen again.
    now = T0 + 2 * H;
    askClaude(t.ctx).answer(v.id, 'q2', 'Now answered.');
    const deeper = JSON.parse(fs.readFileSync(file, 'utf8'));
    deeper.questions[0].answers.push({ text: 'More.', at: T0 + 2 * H, round: 2, question: 'Why is the build slow?', helper: false });
    deeper.questions[0].round = 2;
    write(file, JSON.stringify(deeper));
    expect(kinds(list())).toEqual(['answer:Why is the build slow?', 'answer:Still open?']);
  });

  it('needs the login and CSRF; a bad body marks nothing', async () => {
    const v = session('alpha');
    answered(v, T0 - H);
    expect((await call('POST', `/api/sessions/${v.id}/ask-claude/seen`, { ids: ['q1'] }, {})).statusCode).toBe(401);
    expect((await call('POST', `/api/sessions/${v.id}/ask-claude/seen`, { ids: ['q1'] }, { cookie: t.cookie })).statusCode).toBe(403);
    expect((await call('POST', `/api/sessions/${v.id}/ask-claude/seen`, { ids: 'q1' })).json()).toEqual({ marked: 0 });
    expect(kinds(list())).toEqual(['answer:Why is the build slow?']);
  });
});

describe('GET /api/waiting', () => {
  it('answers with the list, behind the login', async () => {
    write(path.join(root, 'alpha', 'PLAN.md'), '- [ ] Item\n  - Who: the owner\n', T0 - H);
    expect((await app.inject({ method: 'GET', url: '/api/waiting' })).statusCode).toBe(401);
    const r = await app.inject({ method: 'GET', url: '/api/waiting', headers: { cookie: t.cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ now: T0, items: [{ kind: 'plan', text: 'Item', project: 'alpha' }] });
  });
});

// Home's Clear: a row (or all) leaves the list until it happens again; Bring back shows what was cleared. It only hides.
describe('Clear and Bring back', () => {
  const call = (url: string, payload?: unknown, headers: Record<string, string> = { cookie: t.cookie, 'x-csrf-token': t.csrf }) =>
    app.inject({ method: 'POST', url, payload: payload as object, headers });
  const clearAll = () => waiting(t.ctx).clear(waiting(t.ctx).list(now).items.map((i) => ({ key: i.key, upTo: i.since })), now);

  it('a cleared row leaves items and is listed as hidden; the others stay', () => {
    write(path.join(root, 'alpha', 'PLAN.md'), '- [ ] One\n  - Who: the owner\n- [ ] Two\n  - Who: the owner\n', T0 - H);
    const [one] = list();
    expect(waiting(t.ctx).clear([{ key: one.key, upTo: one.since }], now)).toBe(1);
    const l = waiting(t.ctx).list(now);
    expect(kinds(l.items)).toEqual(['plan:Two']);
    expect(kinds(l.hidden)).toEqual(['plan:One']);
    expect(l.sessionsCleared).toEqual({});
  });

  it('it comes back when it happens again: a newer answer, an error that came back again', () => {
    const v = session('alpha');
    answered(v, T0 - H);
    clearAll();
    expect(list()).toEqual([]);
    // Claude answers the question again, later than the moment it was cleared from.
    const file = askFileFor(v.taskFile)!;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    saved.questions[0].answers.push({ text: 'More.', at: T0 + H, round: 2, question: 'Why is the build slow?', helper: false });
    write(file, JSON.stringify(saved));
    now = T0 + 2 * H;
    expect(kinds(list())).toEqual(['answer:Why is the build slow?']);

    const inbox = errorInbox(t.ctx);
    const e = inbox.record({ source: 'build', project: 'alpha', level: 'error', message: 'error TS1: again', sample: '' }, T0 - 3 * H);
    inbox.setStatus(e.id, 'fixed');
    const fixedAt = (t.ctx.db.prepare('SELECT status_at FROM errors WHERE id = ?').get(e.id) as { status_at: number }).status_at;
    inbox.record({ source: 'build', project: 'alpha', level: 'error', message: 'error TS1: again', sample: '' }, fixedAt + GRACE_MS + 1);
    now = fixedAt + GRACE_MS + 2;
    clearAll();
    expect(list()).toEqual([]);
    // Marked fixed once more and back again: a later came-back time.
    inbox.setStatus(e.id, 'fixed');
    const again = (t.ctx.db.prepare('SELECT status_at FROM errors WHERE id = ?').get(e.id) as { status_at: number }).status_at;
    inbox.record({ source: 'build', project: 'alpha', level: 'error', message: 'error TS1: again', sample: '' }, again + GRACE_MS + 1);
    now = again + GRACE_MS + 2;
    expect(kinds(list()).filter((k) => k.startsWith('error:'))).toEqual(['error:error TS1: again']);
  });

  it('a stopped session is cleared by id until its stop moves on', () => {
    expect(waiting(t.ctx).clear([{ key: 'session:abc', upTo: T0 - 60_000 }], now)).toBe(1);
    expect(waiting(t.ctx).list(now).sessionsCleared).toEqual({ abc: T0 - 60_000 });
    expect(waiting(t.ctx).list(now).items).toEqual([]);
  });

  it('clearing twice never lowers the moment, and a future moment is held to now', () => {
    const w = waiting(t.ctx);
    w.clear([{ key: 'session:abc', upTo: T0 - 1000 }], now);
    w.clear([{ key: 'session:abc', upTo: T0 - 5000 }], now);
    expect(w.list(now).sessionsCleared).toEqual({ abc: T0 - 1000 });
    w.clear([{ key: 'session:far', upTo: T0 + 10 * H }], now);
    expect(w.list(now).sessionsCleared.far).toBe(T0);
  });

  it('Bring back shows everything again', () => {
    write(path.join(root, 'alpha', 'PLAN.md'), '- [ ] One\n  - Who: the owner\n', T0 - H);
    clearAll();
    waiting(t.ctx).clear([{ key: 'session:abc', upTo: T0 }], now);
    expect(list()).toEqual([]);
    expect(waiting(t.ctx).restore()).toBe(2);
    const l = waiting(t.ctx).list(now);
    expect(kinds(l.items)).toEqual(['plan:One']);
    expect(l.hidden).toEqual([]);
    expect(l.sessionsCleared).toEqual({});
    expect(waiting(t.ctx).restore()).toBe(0);
  });

  it('bad entries are skipped; what is not a list takes nothing', () => {
    const w = waiting(t.ctx);
    expect(w.clear('x', now)).toBe(0);
    expect(w.clear({ key: 'a', upTo: 1 }, now)).toBe(0);
    expect(w.clear([null, 3, {}, { key: '', upTo: 1 }, { key: 'k'.repeat(601), upTo: 1 }, { key: 'a', upTo: 'now' }, { key: 'b', upTo: Infinity }, { key: 'c', upTo: NaN }, { key: 'session:ok', upTo: 5 }], now)).toBe(1);
    expect(Object.keys(t.ctx.kv.get<Record<string, unknown>>('waiting:cleared', {}))).toEqual(['session:ok']);
  });

  it('the record is capped, keeping the most recently cleared', () => {
    const w = waiting(t.ctx);
    w.clear(Array.from({ length: MAX_CLEARED }, (_, i) => ({ key: `session:old${i}`, upTo: 1 })), now - 1000);
    w.clear([{ key: 'session:new', upTo: 1 }], now);
    const keys = Object.keys(t.ctx.kv.get<Record<string, unknown>>('waiting:cleared', {}));
    expect(keys).toHaveLength(MAX_CLEARED);
    expect(keys).toContain('session:new');
  });

  it('a record whose item is gone is forgotten after CLEARED_KEEP; one whose item is still listed is kept', () => {
    const f = path.join(root, 'alpha', 'PLAN.md');
    write(f, '- [ ] Stays\n  - Who: the owner\n', T0 - H);
    clearAll();
    waiting(t.ctx).clear([{ key: 'session:gone', upTo: T0 }], now);
    now = T0 + CLEARED_KEEP - 1;
    waiting(t.ctx).list(now);
    expect(Object.keys(t.ctx.kv.get<Record<string, unknown>>('waiting:cleared', {})).sort()).toEqual([`plan:${f}:Stays#1`, 'session:gone']);
    // Stays is on the list the whole time, so its record is marked seen again; the other has not been seen since.
    now = T0 + CLEARED_KEEP + 1;
    const l = waiting(t.ctx).list(now);
    expect(Object.keys(t.ctx.kv.get<Record<string, unknown>>('waiting:cleared', {}))).toEqual([`plan:${f}:Stays#1`]);
    expect(kinds(l.hidden)).toEqual(['plan:Stays']);
    now = T0 + 3 * CLEARED_KEEP;
    expect(kinds(waiting(t.ctx).list(now).hidden)).toEqual(['plan:Stays']);
  });

  it('clearing only hides: no file changes, and nothing is ticked or marked seen', () => {
    const v = session('alpha');
    const plan = path.join(root, 'alpha', 'PLAN.md');
    write(plan, PLAN, T0 - H);
    write(v.taskFile!, '- [ ] Try it\n  - Who: the owner\n');
    const ask = answered(v, T0 - H);
    const before = [plan, v.taskFile!, ask].map((f) => fs.readFileSync(f, 'utf8'));
    clearAll();
    waiting(t.ctx).restore();
    expect([plan, v.taskFile!, ask].map((f) => fs.readFileSync(f, 'utf8'))).toEqual(before);
  });

  it('the routes need the login and CSRF; clear and restore work through them', async () => {
    write(path.join(root, 'alpha', 'PLAN.md'), '- [ ] One\n  - Who: the owner\n', T0 - H);
    const [one] = list();
    expect((await call('/api/waiting/clear', { entries: [{ key: one.key, upTo: one.since }] }, {})).statusCode).toBe(401);
    expect((await call('/api/waiting/clear', { entries: [{ key: one.key, upTo: one.since }] }, { cookie: t.cookie })).statusCode).toBe(403);
    expect(list()).toHaveLength(1);
    expect((await call('/api/waiting/clear', { entries: [{ key: one.key, upTo: one.since }] })).json()).toEqual({ cleared: 1 });
    expect((await call('/api/waiting/clear', { entries: 'junk' })).json()).toEqual({ cleared: 0 });
    const got = await app.inject({ method: 'GET', url: '/api/waiting', headers: { cookie: t.cookie } });
    expect(got.json()).toMatchObject({ items: [], hidden: [{ key: one.key }], sessionsCleared: {} });
    expect((await call('/api/waiting/restore', {})).json()).toEqual({ restored: 1 });
    expect(list()).toHaveLength(1);
  });
});
