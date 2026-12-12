import { describe, it, expect, beforeAll, afterAll, beforeEach, onTestFinished } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import askClaudeRoutes from '../src/routes/askClaude.js';
import { HOOK_TOKEN } from '../src/config.js';
import { describeTool } from '../src/lib/normalize.js';
import type { SessionView } from '../src/lib/state.js';
import {
  ANSWER_TOOL, HELPER_TOOL, answerResult, clock, handText, helperResult, idlePrompt, questionBlock, remindText, short, stopText, summaryLine,
  type AskClaudeFile, type AskClaudeQuestion,
} from '../src/lib/askClaudeText.js';
import { AskClaude, MAX_FILE, noList, NOT_CODEWORKS, SEEN_MARKS_FROM, answerUnseen, askClaude, askFileFor, normQid, parseAskFile } from '../src/services/askClaude.js';
import { owner, ownerPattern, ownerPossessive } from '../src/lib/owner.js';
import { makeCtx, type TestCtx } from './testctx.js';

/** 2026-10-12 15:00 UTC (3:00 PM: the server tests run in UTC). */
const T0 = Date.UTC(2026, 9, 12, 15, 0);
const MIN = 60_000;

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let ask: AskClaude;
let now = T0;
let panes = 0;

beforeAll(async () => {
  t = makeCtx();
  app = await buildApp(t.ctx, [askClaudeRoutes]);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwask-')));
  ask = askClaude(t.ctx);
  ask.clock = () => now;
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => { now = T0; });

interface S { id: string; cwd: string; v: SessionView; file: string }
/** A CodeWorks-started project session (its checklist in <cwd>/.codeworks), idle in its own pane. */
function session(): S {
  const id = crypto.randomUUID();
  const cwd = fs.mkdtempSync(path.join(root, 'proj-'));
  t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'demo', agent: 'main', kind: 'session_start', summary: '', payload: { cwd } });
  const v = t.ctx.sessions.get(id)!;
  v.taskFile = path.join(cwd, '.codeworks', `task-${id.slice(0, 8)}.md`);
  v.tmux = `cw-demo-${++panes}`;
  return { id, cwd, v, file: path.join(cwd, '.codeworks', `ask-${id.slice(0, 8)}.json`) };
}
const hook = (s: S, kind: string) => t.ctx.sessions.ingest({ ts: Date.now(), session_id: s.id, project: 'demo', agent: 'main', kind, summary: kind, payload: {} });
const list = (s: S) => ask.list(s.v).list!;
const one = (s: S, id: string) => list(s).find((q) => q.id === id)!;
const asked = (s: S) => t.ctx.events.query({ session: s.id, limit: 2000 }).filter((e) => e.kind.startsWith('ask_claude_')).map((e) => ({ kind: e.kind, summary: e.summary, payload: e.payload, ts: e.ts }));
/** A thrown error's status code and message. */
function failure(f: () => unknown): { code?: number; message: string } {
  try { f(); } catch (e) { return { code: (e as { statusCode?: number }).statusCode, message: (e as Error).message }; }
  throw new Error('expected it to throw');
}
const Q = (o: Partial<AskClaudeQuestion> = {}): AskClaudeQuestion => ({ id: 'q3', text: 'Why is the build slow?', askedAt: T0, status: 'open', round: 1, want: 'ask', roundAt: T0, answers: [], ...o });
const ans = (text: string, o: Record<string, unknown> = {}) => ({ text, at: T0, round: 1, question: 'Why is the build slow?', helper: false, ...o });

describe('where the list lives', () => {
  it('beside the step checklist: task-<id8>.md → ask-<id8>.json, a folder session’s task.md → ask.json', () => {
    expect(askFileFor('/srv/www/x/.codeworks/task-abcd1234.md')).toBe('/srv/www/x/.codeworks/ask-abcd1234.json');
    expect(askFileFor('/home/dev/.local/state/codeworks/folder-sessions/abcd1234/task.md')).toBe('/home/dev/.local/state/codeworks/folder-sessions/abcd1234/ask.json');
    for (const bad of [undefined, null, '', 'rel/.codeworks/task-abcd1234.md', '/x/notes.md', '/x/task-.md', '/x/task-a b.md', '/x/task-abcd1234.md.bak', '/x/TASK.md']) expect(askFileFor(bad), String(bad)).toBeNull();
  });

  it('saving the list makes the project’s .codeworks readable only by the owner’s account (made before, or new)', () => {
    const modeOf = (p: string) => fs.lstatSync(p).mode & 0o7777;
    const umask = process.umask(0o022); // not the server's 077 (config.ts), which would make new folders private by itself
    onTestFinished(() => { process.umask(umask); });
    const s = session();
    fs.mkdirSync(path.dirname(s.file));
    fs.chmodSync(path.dirname(s.file), 0o755);
    ask.add(s.v, 'Why is the build slow?');
    expect(modeOf(path.dirname(s.file))).toBe(0o700);
    expect(modeOf(s.file)).toBe(0o600);
    const n = session();
    ask.add(n.v, 'And this one?');
    expect(modeOf(path.dirname(n.file))).toBe(0o700);
  });

  it('a session CodeWorks didn’t start has no list', () => {
    const s = session();
    s.v.taskFile = undefined;
    expect(ask.list(s.v)).toEqual({ list: null, connected: false, reason: 'not-codeworks' });
    expect(failure(() => ask.add(s.v, 'Why?'))).toEqual({ code: 409, message: NOT_CODEWORKS });
    expect(failure(() => ask.accept(s.v, 'q1'))).toEqual({ code: 409, message: NOT_CODEWORKS });
    expect(NOT_CODEWORKS).toBe("Ask AI works in sessions CodeWorks started; this one wasn't.");
  });

  it('a folder session keeps it in its own state folder, never in the folder it works in', () => {
    const id = crypto.randomUUID();
    const work = fs.mkdtempSync(path.join(root, 'work-'));
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: '', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: work } });
    const stateDir = path.join(t.ctx.sessions.stateBase, id.slice(0, 8));
    const v = t.ctx.sessions.get(id)! as SessionView & { launch?: unknown };
    v.taskFile = path.join(stateDir, 'task.md');
    v.launch = { cwd: work, model: 'opus', remoteControl: false, snapshot: true, display: 'x', kind: 'folder', stateDir };
    try {
      expect(fs.existsSync(stateDir)).toBe(false);
      ask.add(v, 'Which folder is this?');
      expect(fs.statSync(stateDir).mode & 0o777).toBe(0o700); // made as start() makes it
      expect(JSON.parse(fs.readFileSync(path.join(stateDir, 'ask.json'), 'utf8')).questions[0].text).toBe('Which folder is this?');
      expect(fs.readdirSync(work)).toEqual([]);
    } finally { fs.rmSync(stateDir, { recursive: true, force: true }); }
  });
});

describe('the file', () => {
  it('is written only by CodeWorks: mode 0600, .codeworks made when missing, no temp files left', () => {
    const s = session();
    expect(fs.existsSync(path.dirname(s.file))).toBe(false);
    const q = ask.add(s.v, '  What is 7 times 6?\r\n  ');
    expect(q).toEqual({ id: 'q1', text: 'What is 7 times 6?', askedAt: T0, status: 'open', round: 1, want: 'ask', roundAt: T0, answers: [] });
    expect(fs.statSync(s.file).mode & 0o777).toBe(0o600);
    expect(fs.lstatSync(path.dirname(s.file)).isDirectory()).toBe(true);
    expect(fs.readdirSync(path.dirname(s.file))).toEqual([path.basename(s.file)]);
    expect(JSON.parse(fs.readFileSync(s.file, 'utf8'))).toEqual({ v: 1, next: 2, questions: [q] });
  });

  it('reads anything that is not a valid list as empty, and the next change writes a valid one', () => {
    const s = session();
    fs.mkdirSync(path.dirname(s.file));
    for (const bad of ['not json', '[]', '{"v":2,"next":1,"questions":[]}', '{"v":1,"next":1}', '']) {
      fs.writeFileSync(s.file, bad);
      expect(list(s), bad).toEqual([]);
    }
    expect(ask.add(s.v, 'First?').id).toBe('q1');
    expect(parseAskFile(fs.readFileSync(s.file, 'utf8')).questions.map((q) => q.id)).toEqual(['q1']);
  });

  it('checks every field: bad questions are dropped, unknown fields left out, and numbering carries on after the highest id', () => {
    const good = Q({ id: 'q1' });
    const answered = { ...Q({ id: 'q5', status: 'answered', answers: [ans('Because of tsc.')] }), extra: 'dropped' };
    const raw = JSON.stringify({ v: 1, next: 2, questions: [
      good, answered,
      { ...good, id: 'x2' }, { ...good, id: 'q1', text: 'a duplicate' }, { ...good, id: 'q3', status: 'weird' }, { ...good, id: 'q4', status: 'answered' },
      { ...good, id: 'q6', text: '   ' }, { ...good, id: 'q7', text: 'x'.repeat(4001) }, { ...good, id: 'q8', status: 'answered', answers: [{ text: 'no helper flag', at: T0, round: 1, question: 'x' }] },
      { ...good, id: 'q9', handedAt: 'soon' }, { ...good, id: 'q10', round: 0 }, { ...good, id: 'q11', want: 'more' }, { ...good, id: 'q12', answers: {} },
      { ...good, id: 'q1234567' }, null, 'q13',
    ] });
    const f = parseAskFile(raw);
    expect(f.questions.map((q) => q.id)).toEqual(['q1', 'q5']);
    expect(f.questions[1]).not.toHaveProperty('extra');
    expect(f.next).toBe(6);
    expect(parseAskFile(JSON.stringify({ v: 1, next: 40, questions: [good] })).next).toBe(40);
    expect(parseAskFile(JSON.stringify({ v: 1, next: -3, questions: [good] })).next).toBe(2);
  });

  it('is never read or written through a planted link', () => {
    const outside = fs.mkdtempSync(path.join(root, 'outside-'));
    const target = path.join(outside, 'target.json');
    const valid = JSON.stringify({ v: 1, next: 2, questions: [Q({ id: 'q1', text: 'From somewhere else' })] });
    fs.writeFileSync(target, valid);

    // The list file itself a link: read as empty; a save replaces the link and leaves what it pointed at alone.
    const a = session();
    fs.mkdirSync(path.dirname(a.file));
    fs.symlinkSync(target, a.file);
    expect(list(a)).toEqual([]);
    ask.add(a.v, 'Mine?');
    expect(fs.lstatSync(a.file).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(target, 'utf8')).toBe(valid);
    expect(list(a).map((q) => q.text)).toEqual(['Mine?']);

    // A hard link (a second name for a file elsewhere): the same.
    const b = session();
    fs.mkdirSync(path.dirname(b.file));
    fs.linkSync(target, b.file);
    expect(list(b)).toEqual([]);
    ask.add(b.v, 'Mine too?');
    expect(fs.readFileSync(target, 'utf8')).toBe(valid);

    // Its folder a link: read as empty, and nothing is saved (409); the folder it points at gets nothing.
    const c = session();
    fs.symlinkSync(outside, path.dirname(c.file));
    fs.writeFileSync(path.join(outside, path.basename(c.file)), valid);
    expect(list(c)).toEqual([]);
    const f = failure(() => ask.add(c.v, 'Through the link?'));
    expect(f.code).toBe(409);
    expect(f.message).toMatch(/is a link, or not a folder/);
    expect(fs.readdirSync(outside).sort()).toEqual([path.basename(c.file), 'target.json'].sort());
    expect(fs.readFileSync(path.join(outside, path.basename(c.file)), 'utf8')).toBe(valid);
  });

  it('reads a file over 2 MB as empty', () => {
    const s = session();
    ask.add(s.v, 'Big?');
    const big = JSON.stringify({ v: 1, next: 2, questions: [Q({ id: 'q1' })], pad: 'x'.repeat(MAX_FILE) });
    fs.writeFileSync(s.file, big);
    expect(list(s)).toEqual([]);
  });

  it('notices a change on disk (cached by mtime and size)', () => {
    const s = session();
    ask.add(s.v, 'One?');
    expect(list(s).map((q) => q.text)).toEqual(['One?']);
    fs.writeFileSync(s.file, JSON.stringify({ v: 1, next: 3, questions: [Q({ id: 'q2', text: 'Changed on disk?' })] }));
    expect(list(s).map((q) => q.text)).toEqual(['Changed on disk?']);
  });

  it('is kept across a CodeWorks restart (a new instance) and /clear (a new session id with the same checklist)', () => {
    const s = session();
    ask.add(s.v, 'Still there?');
    const fresh = new AskClaude(t.ctx);
    fresh.clock = () => now;
    expect(fresh.list(s.v).list).toEqual(list(s));
    const cleared = session();
    cleared.v.taskFile = s.v.taskFile;
    expect(ask.answer(cleared.id, 'q1', 'Yes.').text).toBe(answerResult(one(s, 'q1')));
    expect(one(s, 'q1').status).toBe('answered');
    expect(fresh.list(cleared.v).list![0].answers.map((a) => a.text)).toEqual(['Yes.']);
  });

  it('lists questions by when they were asked', () => {
    const s = session();
    fs.mkdirSync(path.dirname(s.file));
    fs.writeFileSync(s.file, JSON.stringify({ v: 1, next: 3, questions: [Q({ id: 'q1', askedAt: T0 + 5 }), Q({ id: 'q2', askedAt: T0 })] }));
    expect(list(s).map((q) => q.id)).toEqual(['q2', 'q1']);
  });
});

describe('limits', () => {
  it('a question is 1 to 4,000 characters', () => {
    const s = session();
    for (const bad of ['', '   \n ', undefined, 42, null]) expect(failure(() => ask.add(s.v, bad)), String(bad)).toEqual({ code: 400, message: 'Type a question first.' });
    expect(failure(() => ask.add(s.v, 'x'.repeat(4001)))).toEqual({ code: 400, message: 'That question is too long (over 4,000 characters).' });
    expect(ask.add(s.v, 'x'.repeat(4000)).text.length).toBe(4000);
    expect(ask.add(s.v, 'tab\there\u0007, bell gone\nnext line').text).toBe('tab\there, bell gone\nnext line');
  });

  it('20 questions waiting at once (open or with a helper), counting Dig deeper and Edit & resubmit', () => {
    const s = session();
    for (let i = 1; i <= 20; i++) ask.add(s.v, `Question ${i}?`);
    ask.helper(s.id, 'q1');
    expect(failure(() => ask.add(s.v, 'One more?'))).toEqual({ code: 409, message: '20 questions are already waiting for Claude. Wait for some answers first.' });
    ask.answer(s.id, 'q2', 'Two.');
    expect(ask.add(s.v, 'Now there is room?').id).toBe('q21');
    expect(failure(() => ask.deeper(s.v, 'q2')).code).toBe(409);
    expect(failure(() => ask.resubmit(s.v, 'q2', 'Reworded?')).code).toBe(409);
  });

  it('keeps 200 questions, dropping the oldest accepted ones first', () => {
    const s = session();
    fs.mkdirSync(path.dirname(s.file));
    const qs = Array.from({ length: 200 }, (_, i) => Q({ id: `q${i + 1}`, text: `Question ${i + 1}`, status: 'accepted', answers: [ans('Done.')], acceptedAt: T0 + (i === 1 ? 0 : 1000 + i) }));
    fs.writeFileSync(s.file, JSON.stringify({ v: 1, next: 201, questions: qs }));
    expect(ask.add(s.v, 'Number 201?').id).toBe('q201');
    const ids = list(s).map((q) => q.id);
    expect(ids).toHaveLength(200);
    expect(ids).not.toContain('q2'); // accepted first
    expect(ids).toContain('q1');
  });

  it('cuts an answer at 20,000 characters', () => {
    const s = session();
    ask.add(s.v, 'Long?');
    ask.answer(s.id, 'q1', 'y'.repeat(25_000));
    expect(one(s, 'q1').answers[0].text).toBe('y'.repeat(20_000) + '\n\n[Cut at 20,000 characters.]');
  });

  it('never saves a list too big to read back: makes room by dropping the oldest accepted questions, else refuses', () => {
    const s = session();
    fs.mkdirSync(path.dirname(s.file));
    const mk = (n: number, len: number) => Q({ id: `q${n}`, text: `Question ${n}`, askedAt: T0 + n, roundAt: T0 + n, status: 'answered', answers: [ans('a'.repeat(len), { question: `Question ${n}` })] });
    const qs = [...Array.from({ length: 103 }, (_, i) => mk(i + 1, 20_000)), mk(104, 1), Q({ id: 'q105', text: 'Still open', askedAt: T0 + 105, roundAt: T0 + 105 })];
    const at1 = Buffer.byteLength(JSON.stringify({ v: 1, next: 106, questions: qs }));
    qs[103] = mk(104, MAX_FILE - 20 - at1 + 1);
    const raw = JSON.stringify({ v: 1, next: 106, questions: qs });
    expect(Buffer.byteLength(raw)).toBe(MAX_FILE - 20);
    fs.writeFileSync(s.file, raw);
    expect(list(s)).toHaveLength(105);

    expect(failure(() => ask.add(s.v, 'x'.repeat(200)))).toEqual({ code: 413, message: "This session's Ask AI list is full. Accept the answers you're done with, so CodeWorks can clear the oldest ones, then try again." });
    expect(failure(() => ask.answer(s.id, 'q1', 'b'.repeat(500)))).toEqual({ code: 413, message: `${ownerPossessive()} Ask AI list is full, so nothing was recorded. Give ${owner()} the answer in your reply.` });
    expect(failure(() => ask.helper(s.id, 'q105'))).toEqual({ code: 413, message: `${ownerPossessive()} Ask AI list is full, so nothing was recorded. Carry on, and when the helper reports back, give ${owner()} its answer in your reply.` });
    expect(fs.readFileSync(s.file, 'utf8')).toBe(raw); // nothing written
    ask.accept(s.v, 'q2'); // no room even for that: the oldest accepted question (this one) goes
    expect(list(s).map((q) => q.id)).not.toContain('q2');
    expect(ask.add(s.v, 'x'.repeat(200)).id).toBe('q106');
    expect(list(s)).toHaveLength(105);
    expect(fs.statSync(s.file).size).toBeLessThanOrEqual(MAX_FILE);
  });

  it('a save that fails leaves the list as it was, and no temp file behind', () => {
    if (process.getuid?.() === 0) return; // root writes through folder modes
    const s = session();
    ask.add(s.v, 'Before?');
    const before = fs.readFileSync(s.file, 'utf8');
    fs.chmodSync(path.dirname(s.file), 0o500);
    try {
      expect(failure(() => ask.add(s.v, 'After?')).message).toMatch(/EACCES/);
    } finally { fs.chmodSync(path.dirname(s.file), 0o700); }
    expect(fs.readFileSync(s.file, 'utf8')).toBe(before);
    expect(fs.readdirSync(path.dirname(s.file))).toEqual([path.basename(s.file)]);
    expect(list(s).map((q) => q.text)).toEqual(['Before?']);
  });
});

describe('handing questions to Claude', () => {
  it('after its very next step, then again every 2 minutes while it stays open', () => {
    const s = session();
    ask.add(s.v, 'What is 7 times 6?');
    const fresh = list(s);
    expect(ask.next(s.id, 'tool')).toEqual({ context: handText(fresh) });
    expect(one(s, 'q1')).toMatchObject({ handedAt: T0, remindedAt: T0 });
    now = T0 + 2 * MIN - 1;
    expect(ask.next(s.id, 'tool')).toEqual({});
    now = T0 + 2 * MIN;
    expect(ask.next(s.id, 'tool')).toEqual({ context: remindText(fresh) });
    expect(one(s, 'q1')).toMatchObject({ handedAt: T0, remindedAt: T0 + 2 * MIN });
    now += MIN;
    expect(ask.next(s.id, 'tool')).toEqual({});
    expect(asked(s).filter((e) => e.kind === 'ask_claude_handed')).toHaveLength(1);
  });

  it('a new question and a reminder in one context, a blank line apart', () => {
    const s = session();
    ask.add(s.v, 'First?');
    ask.next(s.id, 'tool');
    now = T0 + 3 * MIN;
    ask.add(s.v, 'Second?');
    const [q1, q2] = list(s);
    expect(ask.next(s.id, 'tool')).toEqual({ context: `${handText([q2])}\n\n${remindText([q1])}` });
  });

  it('never brings up a question a helper has, or one that is answered', () => {
    const s = session();
    ask.add(s.v, 'Dig?');
    ask.add(s.v, 'Quick?');
    ask.helper(s.id, 'q1');
    ask.answer(s.id, 'q2', 'Yes.');
    for (const at of ['tool', 'prompt', 'idle'] as const) expect(ask.next(s.id, at), at).toEqual(at === 'prompt' ? { context: summaryLine([one(s, 'q1')]) } : {});
  });

  it('with each prompt: new questions in full, the other waiting ones in a line, leaving out what Claude saw in the last 30 s', () => {
    const s = session();
    ask.add(s.v, 'First?');
    ask.next(s.id, 'tool'); // q1 shown at T0
    now = T0 + 30_000 - 1;
    ask.add(s.v, 'Second?');
    expect(ask.next(s.id, 'prompt')).toEqual({ context: handText([one(s, 'q2')]) }); // q1 was shown 30 s ago less 1 ms
    now = T0 + 30_000;
    expect(ask.next(s.id, 'prompt')).toEqual({ context: summaryLine([one(s, 'q1')]) }); // q2 was shown 1 ms ago
    expect(one(s, 'q1').remindedAt).toBe(T0 + 30_000);
    ask.helper(s.id, 'q2');
    now = T0 + 70_000;
    const ctx = ask.next(s.id, 'prompt').context!;
    expect(ctx).toBe(summaryLine([one(s, 'q1'), one(s, 'q2')]));
    expect(ctx).toContain('"Second?" (a helper is on it)');
    expect(one(s, 'q1').remindedAt).toBe(T0 + 70_000);
    expect(one(s, 'q2').remindedAt).toBe(T0 + 30_000 - 1); // a helper's question isn't reminded, only listed
    now += 1000;
    ask.add(s.v, 'Third?');
    expect(ask.next(s.id, 'prompt')).toEqual({ context: `${handText([one(s, 'q3')])}\n\n${summaryLine([one(s, 'q2')])}` });
  });

  it('wakes an idle session with its own prompt, once more 5 minutes later, and never while it works or has no pane', () => {
    const s = session();
    ask.add(s.v, 'What is 7 times 6?');
    hook(s, 'prompt'); // working
    expect(ask.next(s.id, 'idle')).toEqual({});
    hook(s, 'stop'); // idle
    const pane = s.v.tmux;
    s.v.tmux = undefined;
    expect(ask.next(s.id, 'idle')).toEqual({});
    s.v.tmux = pane;
    const fresh = list(s);
    expect(ask.next(s.id, 'idle')).toEqual({ prompt: idlePrompt(fresh, false) });
    expect(one(s, 'q1')).toMatchObject({ handedAt: T0, remindedAt: T0 });
    expect(ask.next(s.id, 'idle')).toEqual({});
    now = T0 + 5 * MIN - 1;
    expect(ask.next(s.id, 'idle')).toEqual({});
    now = T0 + 5 * MIN;
    expect(ask.next(s.id, 'idle')).toEqual({ prompt: idlePrompt(fresh, true) });
    expect(one(s, 'q1')).toMatchObject({ handedAt: T0, remindedAt: T0 + 5 * MIN, idleRetryAt: T0 + 5 * MIN });
    now = T0 + 60 * MIN;
    expect(ask.next(s.id, 'idle')).toEqual({}); // one retry a round
    // The prompt the mod submits runs as a prompt: what it just handed over isn't summarized again.
    ask.add(s.v, 'And 6 times 7?');
    expect(ask.next(s.id, 'idle').prompt).toBe(idlePrompt([one(s, 'q2')], false));
    expect(ask.next(s.id, 'prompt')).toEqual({ context: summaryLine([one(s, 'q1')]) });
    // A new round (Dig deeper) is handed over afresh, with a retry of its own.
    ask.answer(s.id, 'q1', '42');
    ask.answer(s.id, 'q2', '42');
    ask.deeper(s.v, 'q1');
    expect(one(s, 'q1')).not.toHaveProperty('idleRetryAt');
    expect(ask.next(s.id, 'idle').prompt).toBe(idlePrompt([one(s, 'q1')], false));
    expect(idlePrompt([one(s, 'q1')], false)).toContain('pressed Dig deeper');
    now += 5 * MIN;
    expect(ask.next(s.id, 'idle').prompt).toBe(idlePrompt([one(s, 'q1')], true));
  });

  it('an idle prompt for new and retried questions together is not a reminder', () => {
    const s = session();
    ask.add(s.v, 'First?');
    ask.next(s.id, 'idle');
    now = T0 + 6 * MIN;
    ask.add(s.v, 'Second?');
    expect(ask.next(s.id, 'idle')).toEqual({ prompt: idlePrompt(list(s), false) });
    expect(idlePrompt(list(s), false)).toMatch(new RegExp(`^\\[Ask AI\\] ${ownerPattern()} asked 2 questions`));
  });

  it('does nothing for an unknown session or one without a list', () => {
    const s = session();
    s.v.taskFile = undefined;
    for (const id of ['', 'nope', s.id]) {
      for (const at of ['tool', 'prompt', 'idle'] as const) expect(ask.next(id, at)).toEqual({});
      expect(ask.stop(id, [])).toEqual({});
    }
  });
});

describe('the end of a turn', () => {
  it('is blocked while a question is open (new ones are handed over by it)', () => {
    const s = session();
    ask.add(s.v, 'Open?');
    const fresh = list(s);
    expect(ask.stop(s.id, [])).toEqual({ block: stopText(fresh, []) });
    expect(one(s, 'q1')).toMatchObject({ handedAt: T0, remindedAt: T0 });
    ask.answer(s.id, 'q1', 'Yes.');
    expect(ask.stop(s.id, [])).toEqual({});
  });

  it('asks about a question marked for a helper when no helper runs any more (from 60 s on)', () => {
    const s = session();
    ask.add(s.v, 'Needs digging?');
    ask.helper(s.id, 'q1');
    const q1 = one(s, 'q1');
    now = T0 + 60_000 - 1;
    expect(ask.stop(s.id, [])).toEqual({});
    now = T0 + 60_000;
    expect(ask.stop(s.id, [{ type: 'subagent', status: 'running' }])).toEqual({});
    expect(ask.stop(s.id, [{ type: 'shell', status: 'running' }])).toEqual({ block: stopText([], [q1]) });
    expect(ask.stop(s.id, [])).toEqual({ block: stopText([], [q1]) });
    // Without the Stop hook's list: the subagents CodeWorks tracks.
    s.v.subagents = [{ id: 'a1', type: 'general-purpose', description: '', startedAt: T0, activity: '' }];
    expect(ask.stop(s.id)).toEqual({});
    s.v.subagents = [];
    expect(ask.stop(s.id)).toEqual({ block: stopText([], [q1]) });
    // Open and orphaned together.
    ask.add(s.v, 'Another?');
    expect(ask.stop(s.id, []).block).toBe(stopText([one(s, 'q2')], [q1]));
  });
});

describe('answers', () => {
  it('are recorded under the question; again is a newer answer; a helper’s is marked', () => {
    const s = session();
    ask.add(s.v, 'What is 7 times 6?');
    now = T0 + 1000;
    const r = ask.answer(s.id, 'q1', '  42  ');
    expect(r.text).toBe(answerResult(r.question));
    expect(r.text).toBe(`Recorded: ${owner()} sees your answer under q1 in their Ask AI window. Carry on with what you were doing (if this turn was only for their question, you're done).`);
    expect(one(s, 'q1')).toMatchObject({ status: 'answered', answers: [{ text: '42', at: T0 + 1000, round: 1, question: 'What is 7 times 6?', helper: false }] });
    ask.answer(s.id, 'q1', 'Forty-two.');
    expect(one(s, 'q1').answers.map((a) => a.text)).toEqual(['42', 'Forty-two.']);
    ask.add(s.v, 'Why?');
    expect(ask.helper(s.id, 'q2').text).toBe(helperResult(one(s, 'q2')));
    ask.answer(s.id, 'q2', 'Found it.');
    expect(one(s, 'q2').answers[0].helper).toBe(true);
  });

  it('take the id however Claude writes it', () => {
    expect(['q3', 'Q3', ' q3 ', '3', '#3', 'q03', 3].map(normQid)).toEqual(Array(7).fill('q3'));
    for (const bad of ['', 'q', 'q0', 'qq3', 'q3x', 'q1234567', 3.5, null, {}]) expect(normQid(bad), String(bad)).toBeNull();
    const s = session();
    ask.add(s.v, 'One?');
    expect(ask.answer(s.id, 'Q1', 'Yes.').question.id).toBe('q1');
  });

  it('errors say what to do', () => {
    const s = session();
    ask.add(s.v, 'One?');
    ask.add(s.v, 'Two?');
    expect(failure(() => ask.answer(s.id, 'q9', 'x'))).toEqual({ code: 404, message: 'There is no question "q9" in this session\'s Ask AI list. Waiting: q1, q2.' });
    expect(failure(() => ask.answer(s.id, 'nine', 'x'))).toEqual({ code: 404, message: 'There is no question "nine" in this session\'s Ask AI list. Waiting: q1, q2.' });
    expect(failure(() => ask.answer(s.id, 'q1', '   '))).toEqual({ code: 400, message: 'The answer is empty; nothing was recorded.' });
    expect(failure(() => ask.answer(s.id, 'q1', undefined))).toEqual({ code: 400, message: 'The answer is empty; nothing was recorded.' });
    ask.answer(s.id, 'q1', 'One.');
    ask.answer(s.id, 'q2', 'Two.');
    expect(failure(() => ask.answer(s.id, 'q9', 'x')).message).toBe('There is no question "q9" in this session\'s Ask AI list.');
    expect(failure(() => ask.helper(s.id, 'q1'))).toEqual({ code: 409, message: 'q1 is already answered; nothing to hand to a helper.' });
    ask.accept(s.v, 'q1');
    expect(failure(() => ask.answer(s.id, 'q1', 'More.'))).toEqual({ code: 409, message: 'the owner already accepted the answer to q1; nothing more is needed.' });
    expect(failure(() => ask.helper(s.id, 'q1'))).toEqual({ code: 409, message: 'the owner already accepted the answer to q1; nothing more is needed.' });
    for (const id of ['nope', '']) {
      expect(failure(() => ask.answer(id, 'q1', 'x'))).toEqual({ code: 404, message: noList() });
      expect(failure(() => ask.helper(id, 'q1'))).toEqual({ code: 404, message: noList() });
    }
    expect(noList()).toBe(`This session has no Ask AI list (CodeWorks didn't start it), so nothing was recorded. Give ${owner()} the answer in your reply.`);
  });

  it('a helper: marked once, again only refreshes when it started', () => {
    const s = session();
    ask.add(s.v, 'Dig?');
    ask.helper(s.id, 'q1');
    expect(one(s, 'q1')).toMatchObject({ status: 'helper', helperAt: T0 });
    now = T0 + 5000;
    ask.helper(s.id, 'q1');
    expect(one(s, 'q1').helperAt).toBe(T0 + 5000);
    expect(asked(s).filter((e) => e.kind === 'ask_claude_helper')).toHaveLength(1);
  });
});

describe("the owner's three buttons", () => {
  it('Accepted closes it (a second press changes nothing)', () => {
    const s = session();
    ask.add(s.v, 'Done?');
    expect(failure(() => ask.accept(s.v, 'q1'))).toEqual({ code: 409, message: 'That question has no answer to act on yet.' });
    ask.answer(s.id, 'q1', 'Yes.');
    now = T0 + 9000;
    expect(ask.accept(s.v, 'q1')).toMatchObject({ status: 'accepted', acceptedAt: T0 + 9000 });
    now += 1000;
    expect(ask.accept(s.v, 'q1').acceptedAt).toBe(T0 + 9000);
    expect(asked(s).filter((e) => e.kind === 'ask_claude_accepted')).toHaveLength(1);
    expect(failure(() => ask.deeper(s.v, 'q1'))).toEqual({ code: 409, message: 'You already accepted that answer.' });
    expect(failure(() => ask.accept(s.v, 'q7'))).toEqual({ code: 404, message: "That question isn't in this session's list." });
    expect(failure(() => ask.accept(s.v, '../q1'))).toEqual({ code: 404, message: "That question isn't in this session's list." });
  });

  it('Dig deeper opens it again for a fuller answer; the earlier answer stays', () => {
    const s = session();
    ask.add(s.v, 'Why is the build slow?');
    ask.next(s.id, 'tool');
    ask.helper(s.id, 'q1');
    ask.answer(s.id, 'q1', 'Because of tsc.');
    now = T0 + MIN;
    const q = ask.deeper(s.v, 'q1');
    expect(q).toEqual({ id: 'q1', text: 'Why is the build slow?', askedAt: T0, status: 'open', round: 2, want: 'deeper', roundAt: T0 + MIN, answers: [{ text: 'Because of tsc.', at: T0, round: 1, question: 'Why is the build slow?', helper: true }] });
    expect(ask.next(s.id, 'tool').context).toBe(handText([q]));
    expect(questionBlock(q)).toContain('Your last answer: "Because of tsc.".');
    expect(failure(() => ask.deeper(s.v, 'q1'))).toEqual({ code: 409, message: 'That question has no answer to act on yet.' });
    ask.answer(s.id, 'q1', 'Fuller.');
    expect(one(s, 'q1').answers.map((a) => [a.text, a.round])).toEqual([['Because of tsc.', 1], ['Fuller.', 2]]);
  });

  it('Edit & resubmit answers the new wording; answers remember the wording they were for', () => {
    const s = session();
    ask.add(s.v, 'Which folder?');
    ask.answer(s.id, 'q1', '/srv/www/test');
    expect(failure(() => ask.resubmit(s.v, 'q1', '  '))).toEqual({ code: 400, message: 'Type a question first.' });
    now = T0 + MIN;
    const q = ask.resubmit(s.v, 'q1', 'What is the last part of the path?');
    expect(q).toMatchObject({ text: 'What is the last part of the path?', previousText: 'Which folder?', status: 'open', round: 2, want: 'reworded', roundAt: T0 + MIN });
    expect(q).not.toHaveProperty('handedAt');
    expect(questionBlock(q)).toContain('(before: "Which folder?"). Answer the new wording.');
    ask.answer(s.id, 'q1', 'test');
    expect(one(s, 'q1').answers.map((a) => a.question)).toEqual(['Which folder?', 'What is the last part of the path?']);
  });
});

describe('events', () => {
  it('every change is logged for the windows (they reload on these)', () => {
    const s = session();
    ask.add(s.v, `What is 7 times 6? ${'and more '.repeat(20)}`);
    ask.next(s.id, 'tool');
    ask.next(s.id, 'tool'); // no change: nothing logged
    ask.helper(s.id, 'q1');
    ask.answer(s.id, 'q1', '42');
    ask.deeper(s.v, 'q1');
    ask.stop(s.id, []);
    ask.answer(s.id, 'q1', 'Six sevens.');
    ask.resubmit(s.v, 'q1', 'What is 6 times 7?');
    ask.next(s.id, 'prompt');
    ask.answer(s.id, 'q1', '42 again.');
    ask.accept(s.v, 'q1');
    const long = `What is 7 times 6? ${'and more '.repeat(20)}`;
    expect(asked(s).map((e) => [e.kind, e.summary, e.payload])).toEqual([
      ['ask_claude_added', `Asked Claude (q1): ${short(long, 120)}`, { qid: 'q1', round: 1 }],
      ['ask_claude_handed', 'Handed q1 to Claude', { qid: 'q1', round: 1 }],
      ['ask_claude_helper', 'A helper is looking into q1', { qid: 'q1', round: 1 }],
      ['ask_claude_answered', `Claude answered q1: ${short(long, 100)}`, { qid: 'q1', round: 1 }],
      ['ask_claude_deeper', 'Asked Claude to dig deeper on q1', { qid: 'q1', round: 2 }],
      ['ask_claude_handed', 'Handed q1 to Claude', { qid: 'q1', round: 2 }],
      ['ask_claude_answered', `Claude answered q1: ${short(long, 100)}`, { qid: 'q1', round: 2 }],
      ['ask_claude_reworded', 'Reworded q1: What is 6 times 7?', { qid: 'q1', round: 3 }],
      ['ask_claude_handed', 'Handed q1 to Claude', { qid: 'q1', round: 3 }],
      ['ask_claude_answered', 'Claude answered q1: What is 6 times 7?', { qid: 'q1', round: 3 }],
      ['ask_claude_accepted', 'Accepted the answer to q1', { qid: 'q1', round: 3 }],
    ]);
    expect(short(long, 120).length).toBe(120);
    expect(asked(s).every((e) => e.ts === T0)).toBe(true);
  });
});

describe('texts for Claude', () => {
  it("times are the server's own local time (the tests run in UTC: vitest.config.ts)", () => {
    expect(clock(T0)).toBe('3:00 PM');
    const was = process.env.TZ;
    try { process.env.TZ = 'Asia/Tokyo'; expect(clock(T0)).toBe('12:00 AM'); } finally { process.env.TZ = was; }
  });

  it('a question, a fuller answer, a reworded one', () => {
    expect(questionBlock(Q())).toBe('q3 (asked 3:00 PM): "Why is the build slow?"');
    expect(questionBlock(Q({ want: 'deeper', round: 2, answers: [ans('Because   of\ntsc.')] }))).toBe(
      `q3 (asked 3:00 PM): "Why is the build slow?"\n  ${owner()} read your answer and pressed Dig deeper: they think it didn't explain enough. Your last answer: "Because of tsc.". Give a fuller explanation: the why, an example, and where it lives in the code or on the system.`);
    expect(questionBlock(Q({ want: 'reworded', previousText: 'Why slow?' }))).toBe(
      `q3 (asked 3:00 PM): "Why is the build slow?"\n  ${owner()} reworded it because your answer missed what they meant (before: "Why slow?"). Answer the new wording.`);
    expect(short('a'.repeat(300), 200)).toBe(`${'a'.repeat(199)}…`);
  });

  it('the hand-over and the reminder', () => {
    expect(handText([Q()])).toBe(
      `CodeWorks › Ask AI: ${owner()} asked you a question in their Ask AI window. These are questions, not new jobs.\n\nq3 (asked 3:00 PM): "Why is the build slow?"\n\n` +
      'If you can answer from what you know or with a quick look, answer now with mcp__codeworks-bridge__ask_claude_answer ({"id": "<id>", "answer": "<your answer>"}), then carry on with your current work. If it needs real digging, start a background helper for it (the Agent tool with run_in_background: true), call mcp__codeworks-bridge__ask_claude_helper ({"id": "<id>"}), carry on, and record the helper\'s answer with mcp__codeworks-bridge__ask_claude_answer when it reports back. Don\'t drop or restart your current task for it.');
    expect(handText([Q(), Q({ id: 'q4', text: 'And?' })])).toMatch(new RegExp(`^CodeWorks › Ask AI: ${ownerPattern()} asked you 2 questions in their Ask AI window\\.[^]*"Why is the build slow\\?"\\nq4 \\(asked 3:00 PM\\): "And\\?"\\n\\nIf you can`));
    expect(remindText([Q(), Q({ id: 'q4', text: 'And?' })])).toBe(
      'CodeWorks › Ask AI: still waiting for your answer to q3 "Why is the build slow?" (asked 3:00 PM); q4 "And?" (asked 3:00 PM). Answer with mcp__codeworks-bridge__ask_claude_answer, or hand it to a background helper and call mcp__codeworks-bridge__ask_claude_helper.');
  });

  it('the prompt summary and the idle prompt', () => {
    expect(summaryLine([Q()])).toBe(`CodeWorks › Ask AI: 1 of ${ownerPossessive()} questions is waiting: q3 "Why is the build slow?" (open). Record answers with mcp__codeworks-bridge__ask_claude_answer.`);
    expect(summaryLine([Q(), Q({ id: 'q4', text: 'And?', status: 'helper' })])).toBe(
      `CodeWorks › Ask AI: 2 of ${ownerPossessive()} questions are waiting: q3 "Why is the build slow?" (open); q4 "And?" (a helper is on it). Record answers with mcp__codeworks-bridge__ask_claude_answer.`);
    expect(idlePrompt([Q()], false)).toBe(
      `[Ask AI] ${owner()} asked a question in their Ask AI window:\n\nq3 (asked 3:00 PM): "Why is the build slow?"\n\n` +
      'Answer it and record the answer with mcp__codeworks-bridge__ask_claude_answer ({"id": "<id>", "answer": "<your answer>"}). If one needs real digging, start a background helper for it, call mcp__codeworks-bridge__ask_claude_helper, and record its answer when it reports back. Only answer; don\'t start or continue other work in this turn.');
    expect(idlePrompt([Q(), Q({ id: 'q4' })], true)).toMatch(new RegExp(`^\\[Ask AI\\] Reminder: ${ownerPattern()} is still waiting for an answer in their Ask AI window:\n\n[^]*\n\nAnswer each one and record`));
  });

  it('the Stop block and the tool results', () => {
    expect(stopText([Q()], [])).toBe(
      `CodeWorks › Ask AI: before you finish, deal with ${ownerPossessive()} question from their Ask AI window.\n\nOpen:\nq3 (asked 3:00 PM): "Why is the build slow?"\n\n` +
      'Record each answer with mcp__codeworks-bridge__ask_claude_answer ({"id": "<id>", "answer": "<your answer>"}). If an open one truly needs more digging, start a background helper for it and call mcp__codeworks-bridge__ask_claude_helper; then you may finish.');
    expect(stopText([], [Q({ status: 'helper' })])).toBe(
      `CodeWorks › Ask AI: before you finish, deal with ${owner()}'s question from their Ask AI window.\n\n` +
      'Marked as being looked into by a helper, but no helper is running now: q3 "Why is the build slow?". If the helper reported back, record its answer; if not, answer it yourself.\n\n' +
      'Record each answer with mcp__codeworks-bridge__ask_claude_answer ({"id": "<id>", "answer": "<your answer>"}). If an open one truly needs more digging, start a background helper for it and call mcp__codeworks-bridge__ask_claude_helper; then you may finish.');
    expect(stopText([Q()], [Q({ id: 'q4', status: 'helper' })])).toMatch(new RegExp(`^CodeWorks › Ask AI: before you finish, deal with ${ownerPossessive().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} questions from their Ask AI window\\.\\n\\nOpen:\\n[^]*\\n\\nMarked as being looked into`));
    expect(helperResult(Q())).toBe('Noted: the owner\'s window shows q3 as being looked into by a helper. Carry on with your work; when the helper reports back, record its answer with mcp__codeworks-bridge__ask_claude_answer (id "q3").');
  });

  it('the conversation chips for the two tools', () => {
    expect(ANSWER_TOOL).toBe('mcp__codeworks-bridge__ask_claude_answer');
    expect(HELPER_TOOL).toBe('mcp__codeworks-bridge__ask_claude_helper');
    expect(describeTool(ANSWER_TOOL, { id: 'q3', answer: '42' })).toBe('Answered your question q3 (Ask AI)');
    expect(describeTool(HELPER_TOOL, { id: 'q3' })).toBe('A helper is looking into your question q3 (Ask AI)');
  });
});

describe('routes', () => {
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown, headers: Record<string, string> = { cookie: t.cookie, 'x-csrf-token': t.csrf }) =>
    app.inject({ method, url, payload: payload as object, headers });
  const mod = (route: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: `/api/mod/ask-claude/${route}`, payload: body, headers: { authorization: `Bearer ${HOOK_TOKEN}`, ...headers }, remoteAddress: '127.0.0.1' });

  it("the window's routes need the login, and CSRF to change anything", async () => {
    const s = session();
    expect((await call('GET', `/api/sessions/${s.id}/ask-claude`, undefined, {})).statusCode).toBe(401);
    expect((await call('POST', `/api/sessions/${s.id}/ask-claude`, { text: 'Hi?' }, {})).statusCode).toBe(401);
    expect((await call('POST', `/api/sessions/${s.id}/ask-claude`, { text: 'Hi?' }, { cookie: t.cookie, 'x-csrf-token': 'wrong' })).statusCode).toBe(403);
    expect((await call('POST', `/api/sessions/${s.id}/ask-claude/q1/accept`, {}, { cookie: t.cookie })).statusCode).toBe(403);
    const unknown = await call('GET', '/api/sessions/nope/ask-claude');
    expect([unknown.statusCode, unknown.json()]).toEqual([404, { error: 'Unknown session' }]);
    expect(list(s)).toEqual([]);
  });

  it('add, list, and the three buttons', async () => {
    const s = session();
    const base = `/api/sessions/${s.id}/ask-claude`;
    expect((await call('GET', base)).json()).toEqual({ list: [], connected: false });
    const empty = await call('POST', base, {});
    expect([empty.statusCode, empty.json()]).toEqual([400, { error: 'Type a question first.' }]);
    const added = await call('POST', base, { text: 'What is 7 times 6?' });
    expect(added.statusCode).toBe(200);
    expect(added.json().question).toMatchObject({ id: 'q1', text: 'What is 7 times 6?', status: 'open', askedAt: T0 });
    const early = await call('POST', `${base}/q1/accept`, {});
    expect([early.statusCode, early.json()]).toEqual([409, { error: 'That question has no answer to act on yet.' }]);
    ask.answer(s.id, 'q1', '42');
    expect((await call('POST', `${base}/q1/deeper`, {})).json().question).toMatchObject({ status: 'open', round: 2, want: 'deeper' });
    ask.answer(s.id, 'q1', 'Six times seven is 42.');
    expect((await call('POST', `${base}/q1/resubmit`, { text: 'What is 6 times 7?' })).json().question).toMatchObject({ text: 'What is 6 times 7?', previousText: 'What is 7 times 6?', round: 3 });
    ask.answer(s.id, 'q1', '42.');
    expect((await call('POST', `${base}/q1/accept`, {})).json().question).toMatchObject({ status: 'accepted', acceptedAt: T0 });
    const gone = await call('POST', `${base}/q9/accept`, {});
    expect([gone.statusCode, gone.json()]).toEqual([404, { error: "That question isn't in this session's list." }]);
    const got = (await call('GET', base)).json();
    expect(got.list).toHaveLength(1);
    expect(got.list[0].answers).toHaveLength(3);
    const outside = session();
    outside.v.taskFile = undefined;
    expect((await call('GET', `/api/sessions/${outside.id}/ask-claude`)).json()).toEqual({ list: null, connected: false, reason: 'not-codeworks' });
    const refused = await call('POST', `/api/sessions/${outside.id}/ask-claude`, { text: 'Hi?' });
    expect([refused.statusCode, refused.json()]).toEqual([409, { error: NOT_CODEWORKS }]);
  });

  it("the mod's routes take the hook token from this box only", async () => {
    const s = session();
    for (const r of ['next', 'stop', 'answer', 'helper']) {
      expect((await mod(r, { sessionId: s.id, at: 'tool' }, { authorization: 'Bearer wrong' })).statusCode, r).toBe(401);
      expect((await mod(r, { sessionId: s.id, at: 'tool' }, { 'x-forwarded-for': '192.168.200.103' })).statusCode, r).toBe(401);
      expect((await app.inject({ method: 'POST', url: `/api/mod/ask-claude/${r}`, payload: { sessionId: s.id, at: 'tool' } })).statusCode, r).toBe(401);
    }
    expect(list(s)).toEqual([]);
  });

  it('every reply to the mod carries the event count, and a call marks the session connected for a minute', async () => {
    const s = session();
    const base = `/api/sessions/${s.id}/ask-claude`;
    await call('POST', base, { text: 'What is 7 times 6?' });
    const fresh = list(s);
    const next = await mod('next', { sessionId: s.id, at: 'tool' });
    expect(next.json()).toEqual({ events: t.ctx.events.count(), context: handText(fresh) });
    expect((await call('GET', base)).json().connected).toBe(true);
    now = T0 + MIN;
    expect((await call('GET', base)).json().connected).toBe(false);
    expect((await mod('next', { sessionId: s.id, at: 'tool' })).json()).toEqual({ events: t.ctx.events.count() });
    expect((await call('GET', base)).json().connected).toBe(true);
    const bad = await mod('next', { sessionId: s.id, at: 'sometime' });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: 'at must be tool, prompt or idle' }]);
    expect((await mod('next', { sessionId: 'nope', at: 'idle' })).json()).toEqual({ events: t.ctx.events.count() });
    expect((await mod('stop', { sessionId: 'nope' })).json()).toEqual({ events: t.ctx.events.count() });
    expect((await mod('stop', { sessionId: s.id, background: [{ type: 'shell', status: 'running' }, 'junk', null] })).json()).toEqual({ events: t.ctx.events.count(), block: stopText(list(s), []) });

    const helper = await mod('helper', { sessionId: s.id, id: 'q1' });
    expect(helper.json()).toEqual({ events: t.ctx.events.count(), ok: true, text: helperResult(one(s, 'q1')) });
    const answered = await mod('answer', { sessionId: s.id, id: 'q1', answer: '42' });
    expect(answered.json()).toEqual({ events: t.ctx.events.count(), ok: true, text: answerResult(one(s, 'q1')) });
    expect(one(s, 'q1').answers[0]).toMatchObject({ text: '42', helper: true });
    const blank = await mod('answer', { sessionId: s.id, id: 'q1', answer: ' ' });
    expect([blank.statusCode, blank.json()]).toEqual([400, { error: 'The answer is empty; nothing was recorded.' }]);
    const missing = await mod('answer', { sessionId: s.id, id: 'q2', answer: 'x' });
    expect([missing.statusCode, missing.json()]).toEqual([404, { error: 'There is no question "q2" in this session\'s Ask AI list.' }]);
    const late = await mod('helper', { sessionId: s.id, id: 'q1' });
    expect([late.statusCode, late.json()]).toEqual([409, { error: 'q1 is already answered; nothing to hand to a helper.' }]);
    const nolist = await mod('answer', { sessionId: 'nope', id: 'q1', answer: 'x' });
    expect([nolist.statusCode, nolist.json()]).toEqual([404, { error: noList() }]);
  });
});

describe('a full round trip through the file Claude never touches', () => {
  it('the list on disk is what the window shows', () => {
    const s = session();
    ask.add(s.v, 'Ping?');
    ask.answer(s.id, 'q1', 'Pong.');
    const disk = JSON.parse(fs.readFileSync(s.file, 'utf8')) as AskClaudeFile;
    expect(disk.questions).toEqual(list(s));
  });
});

describe('seen marks on lists saved before CodeWorks kept them', () => {
  // The build with Home's "everything waiting on you" list added seenAt; a list saved before it has none, even for answers
  // the owner read days ago. Those must not all show as new answers the moment it goes live.
  const file = (answerAt: number, extra: Record<string, unknown> = {}) => JSON.stringify({
    v: 1, next: 2,
    questions: [{ id: 'q1', text: 'Why?', askedAt: answerAt - MIN, status: 'answered', round: 1, want: 'ask', roundAt: answerAt - MIN,
      answers: [{ text: 'Because.', at: answerAt, round: 1, question: 'Why?', helper: false }], ...extra }],
  });

  it('an answer from before then, with no mark, reads as seen when it came', () => {
    const q = parseAskFile(file(SEEN_MARKS_FROM - 3 * 86400_000)).questions[0];
    expect(q.seenAt).toBe(SEEN_MARKS_FROM - 3 * 86400_000);
    expect(answerUnseen(q)).toBe(false);
  });

  it('an answer from after then, with no mark, is still new; a mark that is there is kept', () => {
    expect(answerUnseen(parseAskFile(file(SEEN_MARKS_FROM + MIN)).questions[0])).toBe(true);
    const old = parseAskFile(file(SEEN_MARKS_FROM - MIN, { seenAt: SEEN_MARKS_FROM - 2 * MIN })).questions[0];
    expect(old.seenAt).toBe(SEEN_MARKS_FROM - 2 * MIN);
    expect(answerUnseen(old)).toBe(true);
  });

  it('only an answered question gets the mark (an accepted one is left as it was)', () => {
    const accepted = JSON.parse(file(SEEN_MARKS_FROM - MIN)) as AskClaudeFile;
    accepted.questions[0].status = 'accepted';
    expect(parseAskFile(JSON.stringify(accepted)).questions[0].seenAt).toBeUndefined();
  });
});
