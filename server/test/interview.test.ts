import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import interviewRoutes from '../src/routes/interview.js';
import { Sessions } from '../src/services/sessions.js';
import {
  DECIDE_FOR_ME, InterviewReader, interviewNote, interviewPrompt, planningPrompt, progressOf, readInterviewQuestions, readSpec, specFinished, specPathFor,
} from '../src/services/interview.js';
import { browserHeaders, viaTestHeader } from './helpers/featureSwitch.js';
import { setViaApacheForTests } from '../src/lib/viaApache.js';
import { makeCtx, putTranscript, type TestCtx } from './testctx.js';
import { testProject } from './testProject.js';

// A throwaway projects folder with its "test" project (never a real folder of this machine).
const TP = testProject();

// Real lines from a haiku session in ${TP.project}: a call with two questions (one typed answer, one multi-select),
// a one-question call answered with a click, and one the owner rejected (Esc / "No") in the terminal.
const REAL = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'interview-transcript.jsonl'), 'utf8');

describe('reading the interview back from the transcript', () => {
  it('every question in order, with the answer Claude Code recorded, or declined', () => {
    const qs = readInterviewQuestions(REAL);
    expect(qs.map((q) => [q.question, q.answer, !!q.declined])).toEqual([
      ['Which color do you prefer?', 'teal, obviously', false],
      ['Which sides do you want?', 'Salad, Soup, garlic bread', false],
      ['Which pet do you prefer?', 'Dog', false],
      ...qs.slice(3).map((q) => [q.question, null, true]),
    ]);
    expect(qs.length).toBeGreaterThan(3);
    expect(qs[1].multiSelect).toBe(true);
    expect(qs[0].options.map((o) => o.label)).toContain('Red');
    expect(new Set(qs.map((q) => q.id)).size).toBe(qs.length);
  });

  it('a question still open has no answer and is not declined; subagents and broken lines are skipped', () => {
    const use = (id: string, q: string, side = false) => JSON.stringify({ type: 'assistant', isSidechain: side, message: { content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions: [{ question: q, header: '2 of ~9', options: [{ label: 'A' }, { label: 'B' }] }] } }] } });
    const qs = readInterviewQuestions([use('t1', 'Open one?'), use('t2', 'Subagent?', true), '{not json AskUserQuestion', ''].join('\n'));
    expect(qs).toEqual([{ id: 't1:0', question: 'Open one?', header: '2 of ~9', options: [{ label: 'A' }, { label: 'B' }], answer: null }]);
  });

  it('a copy of the result in a logged request (Claude Code 2.1.300) neither answers nor declines the question', () => {
    const use = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [{ question: 'Pick one?', options: [{ label: 'A' }, { label: 'B' }] }] } }] } });
    const result = { type: 'tool_result', tool_use_id: 't1', content: 'Your questions have been answered: "Pick one?"="A".' };
    const blob = JSON.stringify({ type: 'api-request-blob', message: { content: [result] } });
    const real = JSON.stringify({ type: 'user', message: { content: [result] }, toolUseResult: { answers: { 'Pick one?': 'A' } } });
    expect(readInterviewQuestions([use, blob].join('\n')).map((q) => [q.answer, !!q.declined])).toEqual([[null, false]]);
    expect(readInterviewQuestions([use, blob, real].join('\n')).map((q) => [q.answer, !!q.declined])).toEqual([['A', false]]);
  });

  it('read in pieces as the file grows, it gives the same result; "Send to planning" is noticed', () => {
    const plan = JSON.stringify({ type: 'user', message: { role: 'user', content: planningPrompt('docs/specs/x.md') } });
    const all = `${REAL}${plan}\n`;
    const r = new InterviewReader();
    for (let i = 0; i < all.length; i += 777) r.feed(all.slice(i, i + 777));
    expect(r.questions).toEqual(readInterviewQuestions(REAL));
    expect(r.planned).toBe(true);
    expect(new InterviewReader().feed(REAL).planned).toBe(false);
    // Claude quoting the planning words in a reply is not the owner sending it.
    expect(new InterviewReader().feed(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: planningPrompt('x') }] } }) + '\n').planned).toBe(false);
  });

  it('progress comes from the "n of ~total" header the interview note asks for', () => {
    expect(progressOf('3 of ~12')).toEqual({ n: 3, total: 12 });
    expect(progressOf('4/10')).toEqual({ n: 4, total: 10 });
    expect(progressOf('13 of ~12')).toEqual({ n: 13, total: 13 }); // ran over the estimate: never more than 100%
    expect(progressOf('Color')).toBeNull();
    expect(progressOf(undefined)).toBeNull();
    expect(progressOf('0 of ~5')).toBeNull();
  });

  it('the spec is finished only when its status line says so', () => {
    expect(specFinished('# Parts\nStatus: draft\n')).toBe(false);
    expect(specFinished('# Parts\nStatus: finished\n')).toBe(true);
    expect(specFinished('# Parts\n**Status:** finished\n')).toBe(true);
    expect(specFinished('We are not finished')).toBe(false);
    expect(specFinished(null)).toBe(false);
  });
});

describe('the spec file', () => {
  let dir: string;
  beforeAll(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwint-'))); });
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('is named from the first words of the idea in docs/specs, and never replaces another interview\'s spec', () => {
    const p = specPathFor('/p', 'A parts inventory screen for the shop, with bins');
    expect(p).toBe('/p/docs/specs/a-parts-inventory-screen-for-the.md');
    const taken = new Set([p, '/p/docs/specs/a-parts-inventory-screen-for-the-2.md']);
    expect(specPathFor('/p', 'A parts inventory screen for the shop', (x) => taken.has(x))).toBe('/p/docs/specs/a-parts-inventory-screen-for-the-3.md');
    expect(specPathFor('/p', '¿¿ !!')).toBe('/p/docs/specs/interview.md');
    expect(specPathFor('/p', 'Café ../../etc/passwd')).toBe('/p/docs/specs/cafe-etc-passwd.md');
  });

  it('is read only from inside the project (a link pointing out is not followed)', () => {
    const proj = path.join(dir, 'proj'); fs.mkdirSync(path.join(proj, 'docs', 'specs'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'docs', 'specs', 'a.md'), '# A\nStatus: draft\n');
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'outside');
    fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(proj, 'docs', 'specs', 'b.md'));
    expect(readSpec(proj, path.join(proj, 'docs', 'specs', 'a.md'))?.text).toBe('# A\nStatus: draft\n');
    expect(readSpec(proj, path.join(proj, 'docs', 'specs', 'b.md'))).toBeNull();
    expect(readSpec(proj, path.join(proj, 'docs', 'specs', 'missing.md'))).toBeNull();
  });
});

describe('starting an interview session', () => {
  it('appends the interview note, opens with the idea, and records the spec path on the session', async () => {
    const argvs: string[][] = [];
    const tmux = { nextName: async () => 'cw-test-9', create: async (_n: string, _c: string, argv: string[]) => { argvs.push(argv); } };
    const kv = { get: (_k: string, d: unknown) => d, set: () => undefined };
    const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, broadcast() {} } as never, tmux as never, { get: () => ({ projectRoots: [`${TP.root}`] }) } as never);
    const r = await s.start({ project: `${TP.project}`, interview: { idea: '  A parts inventory screen  ' }, snapshot: false, permissionMode: 'acceptEdits' });
    const argv = argvs[0];
    const appended = argv[argv.indexOf('--append-system-prompt') + 1];
    expect(appended).toContain('INTERVIEW MODE');
    expect(appended).toContain('`docs/specs/a-parts-inventory-screen.md`');
    expect(appended).toMatch(/\.codeworks\/task-[0-9a-f]{8}\.md/); // the checklist note still comes first (the progress meter)
    expect(argv.slice(argv.indexOf('--') + 1)).toEqual([interviewPrompt('A parts inventory screen')]);
    expect(s.get(r.sessionId)?.interview).toEqual({ idea: 'A parts inventory screen', spec: `${TP.project}/docs/specs/a-parts-inventory-screen.md` });
    await expect(s.start({ project: `${TP.project}`, interview: { idea: '   ' } })).rejects.toThrow('Describe your idea first');
    // An ordinary session has none of it.
    await s.start({ project: `${TP.project}`, prompt: 'hi' });
    expect(argvs[1][argvs[1].indexOf('--append-system-prompt') + 1]).not.toContain('INTERVIEW MODE');
  });

  const fakeSessions = () => {
    const argvs: string[][] = [];
    let named = 10; // tmux never gives one name to two sessions: each ask gets the next
    const tmux = { nextName: async () => `cw-test-${named++}`, create: async (_n: string, _c: string, argv: string[]) => { argvs.push(argv); } };
    const store = new Map<string, unknown>();
    const kv = { get: (k: string, d: unknown) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k: string, v: unknown) => { store.set(k, structuredClone(v)); } };
    const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => ({ projectRoots: [`${TP.root}`] }) } as never);
    return { s, argvs, kv };
  };
  const appended = (a: string[]) => a[a.indexOf('--append-system-prompt') + 1];

  it('two interviews started together with the same words get different spec files (reserved at start, not when written)', async () => {
    const { s } = fakeSessions();
    const [a, b] = await Promise.all([s.start({ project: `${TP.project}`, interview: { idea: 'Same words here' } }), s.start({ project: `${TP.project}`, interview: { idea: 'Same words here!' } })]);
    expect(s.get(a.sessionId)!.interview!.spec).toBe(`${TP.project}/docs/specs/same-words-here.md`);
    expect(s.get(b.sessionId)!.interview!.spec).toBe(`${TP.project}/docs/specs/same-words-here-2.md`);
    // Once both have ended without writing their files, the name is free again.
    for (const id of [a.sessionId, b.sessionId]) s.get(id)!.tmux = undefined;
    const c = await s.start({ project: `${TP.project}`, interview: { idea: 'Same words here' } });
    expect(s.get(c.sessionId)!.interview!.spec).toBe(`${TP.project}/docs/specs/same-words-here.md`);
  });

  it('a resumed interview gets its instructions again, even after the session list forgot it; nothing new is opened', async () => {
    const { s, argvs } = fakeSessions();
    const r = await s.start({ project: `${TP.project}`, interview: { idea: 'Parts screen' } });
    (s as unknown as { views: Map<string, unknown> }).views.delete(r.sessionId); // the 24-hour prune
    await s.start({ project: `${TP.project}`, resume: r.sessionId });
    expect(appended(argvs[1])).toContain('`docs/specs/parts-screen.md`');
    expect(argvs[1]).not.toContain('--');
    expect(s.get(r.sessionId)?.interview).toEqual({ idea: 'Parts screen', spec: `${TP.project}/docs/specs/parts-screen.md` });
    await s.start({ project: `${TP.project}`, resume: '0aaaaaaa-1111-4222-8333-444444444444' });
    expect(appended(argvs[2])).not.toContain('INTERVIEW MODE');
  });

  it('/clear keeps the interview and remembers the earlier session, so its questions still show', async () => {
    const { s } = fakeSessions();
    const r = await s.start({ project: `${TP.project}`, interview: { idea: 'Parts screen' } });
    s.setInterviewChange(r.sessionId, 'toolu_1:0', 'Both');
    const next = 'bbbbbbbb-1111-4222-8333-444444444444';
    s.ingest({ ts: Date.now(), session_id: r.sessionId, project: 'test', agent: 'main', kind: 'session_end', summary: '', payload: { reason: 'clear' } });
    s.ingest({ ts: Date.now(), session_id: next, project: 'test', agent: 'main', kind: 'session_start', summary: '', payload: { source: 'clear', cwd: `${TP.project}` } });
    expect(s.interviewOf(next)).toMatchObject({ idea: 'Parts screen', prev: [r.sessionId], changes: { 'toolu_1:0': 'Both' } });
    expect(s.get(next)?.interview?.spec).toBe(`${TP.project}/docs/specs/parts-screen.md`);
  });

  it('the note asks for exactly what the Interview window reads', () => {
    const n = interviewNote('docs/specs/x.md');
    expect(n).toContain('exactly one question per call');
    expect(n).toContain('"<n> of ~<total>"');
    expect(n).toContain(DECIDE_FOR_ME);
    expect(n).toContain('Status: draft');
    expect(n).toContain('Status: finished');
    expect(planningPrompt('docs/specs/x.md')).toMatch(/PLAN\.md[\s\S]*add a new section[\s\S]*Don't start building/);
  });
});

describe('routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let proj: string;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwintr-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, 'docs', 'specs'), { recursive: true });
    t = makeCtx([root]);
    app = await buildApp(t.ctx, [interviewRoutes]);
  });
  afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const req = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });
  /** A POST as the owner's browser makes it (the login, its token, Apache's stamp, on a connection counted as Apache's). */
  const personPost = async (url: string, payload: unknown) => {
    const was = setViaApacheForTests(viaTestHeader);
    try { return await app.inject({ method: 'POST', url, payload: payload as object, headers: browserHeaders(t) }); } finally { setViaApacheForTests(was); }
  };

  it('POST refuses an empty or huge idea and a project outside the roots, before starting anything', async () => {
    expect((await req('POST', '/api/interviews', { project: proj, idea: '  ' })).json().error).toBe('Describe your idea first');
    expect((await req('POST', '/api/interviews', { project: proj, idea: 'x'.repeat(4001) })).statusCode).toBe(400);
    expect((await req('POST', '/api/interviews', { project: 'shop', idea: 'x' })).statusCode).toBe(400);
    // Interview me stays project-only: any other folder, a root itself included, is refused before a start.
    const start = vi.spyOn(t.ctx.sessions, 'start');
    try {
      expect((await req('POST', '/api/interviews', { project: '/etc', idea: 'x' })).json().error).toBe('Interviews start in a project folder.');
      expect((await req('POST', '/api/interviews', { project: root, idea: 'x' })).json().error).toBe('Interviews start in a project folder.');
      const gone = await req('POST', '/api/interviews', { project: path.join(root, 'gone', 'x'), idea: 'x' });
      expect(gone.statusCode).toBe(404);
      expect(gone.json().error).toBe('That folder no longer exists');
      expect(start).not.toHaveBeenCalled();
    } finally { start.mockRestore(); }
  });

  it('GET reads the questions, progress and spec of an interview session; other sessions are refused', async () => {
    const id = 'aaaaaaaa-1111-4222-8333-444444444444';
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'shop', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    expect((await req('GET', `/api/interviews/${id}`)).statusCode).toBe(404);
    const v = t.ctx.sessions.get(id)!;
    v.cwd = proj; v.interview = { idea: 'Parts screen', spec: path.join(proj, 'docs', 'specs', 'parts-screen.md') };
    let r = (await req('GET', `/api/interviews/${id}`)).json();
    expect(r).toMatchObject({ idea: 'Parts screen', specPath: 'docs/specs/parts-screen.md', spec: null, finished: false, questions: [], progress: null, decideLabel: DECIDE_FOR_ME });
    expect(r.planPrompt).toContain('docs/specs/parts-screen.md');
    const header = REAL.replace('"header":"Pet"', '"header":"3 of ~11"');
    expect(header).not.toBe(REAL);
    putTranscript(t, '-shop', id, header);
    fs.writeFileSync(v.interview.spec, '# Parts screen\nStatus: finished\n');
    r = (await req('GET', `/api/interviews/${id}`)).json();
    expect(r.questions.slice(0, 3).map((q: { answer: string }) => q.answer)).toEqual(['teal, obviously', 'Salad, Soup, garlic bread', 'Dog']);
    expect(r.progress).toEqual({ n: 3, total: 11 });
    expect(r).toMatchObject({ spec: '# Parts screen\nStatus: finished\n', finished: true });
  });

  it('POST names the session from the idea ("…" only when cut) and takes the snapshot unless the owner unticks it', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-shop-1', sessionId: 'x' });
    try {
      await req('POST', '/api/interviews', { project: proj, idea: 'Parts list\n\nwith bins' });
      await req('POST', '/api/interviews', { project: proj, idea: 'x '.repeat(30), snapshot: false });
      expect(start.mock.calls[0][0]).toMatchObject({ name: 'Interview: Parts list with bins', snapshot: true, permissionMode: 'acceptEdits', interview: { idea: 'Parts list\n\nwith bins' } });
      expect(start.mock.calls[1][0]).toMatchObject({ name: `Interview: ${'x '.repeat(20).trim()}…`, snapshot: false });
    } finally { start.mockRestore(); }
  });

  it('reads only what was appended, shows a changed answer with the first one, notices planning, and spans /clear', async () => {
    const old = 'cccccccc-1111-4222-8333-444444444444', id = 'dddddddd-1111-4222-8333-444444444444';
    const start = vi.spyOn(t.ctx.sessions, 'interviewOf').mockImplementation((x) => (x === id ? { idea: 'Bins', spec: path.join(proj, 'docs', 'specs', 'bins.md'), at: 1, prev: [old], changes: {} } : undefined));
    try {
      t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'shop', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
      t.ctx.sessions.get(id)!.cwd = proj;
      const lines = REAL.trimEnd().split('\n');
      putTranscript(t, '-shop', old, `${lines.slice(0, 4).join('\n')}\n`); // the two first calls, before /clear
      const f = putTranscript(t, '-shop', id, '');
      let r = (await req('GET', `/api/interviews/${id}`)).json();
      expect(r.questions.map((q: { answer: string }) => q.answer)).toEqual(['teal, obviously', 'Salad, Soup, garlic bread', 'Dog']);
      fs.appendFileSync(f, `${lines.slice(4).join('\n')}\n`);
      const half = JSON.stringify({ type: 'user', message: { role: 'user', content: planningPrompt('docs/specs/bins.md') } });
      fs.appendFileSync(f, half.slice(0, 30)); // a line still being written
      r = (await req('GET', `/api/interviews/${id}`)).json();
      expect(r.questions.length).toBeGreaterThan(3);
      expect(r.questions.at(-1).declined).toBe(true);
      expect(r.planned).toBe(false);
      fs.appendFileSync(f, `${half.slice(30)}\n`);
      start.mockImplementation((x) => (x === id ? { idea: 'Bins', spec: path.join(proj, 'docs', 'specs', 'bins.md'), at: 1, prev: [old], changes: { [r.questions[0].id]: 'navy' } } : undefined));
      r = (await req('GET', `/api/interviews/${id}`)).json();
      expect(r.planned).toBe(true);
      expect(r.questions[0]).toMatchObject({ answer: 'navy', original: 'teal, obviously' });
    } finally { start.mockRestore(); }
  });

  it('Change is remembered for that question only, from the owner\'s browser only; bad input is refused', async () => {
    const id = 'eeeeeeee-1111-4222-8333-444444444444';
    const set = vi.spyOn(t.ctx.sessions, 'setInterviewChange');
    const of = vi.spyOn(t.ctx.sessions, 'interviewOf').mockReturnValue({ idea: 'Bins', spec: path.join(proj, 'docs', 'specs', 'b.md'), at: 1 });
    try {
      t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'shop', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
      // a session-style call (the login and its token, no Apache) can't put words in the owner's mouth: 403, nothing kept
      const refused = await req('POST', `/api/interviews/${id}/change`, { questionId: 'toolu_01A:0', answer: 'Whatever the session likes' });
      expect(refused.statusCode).toBe(403);
      expect(refused.json().error).toMatch(/^Only you can change an answer, in the Interview window, from your browser\. .*Apache/);
      expect(set).not.toHaveBeenCalled();
      expect((await personPost(`/api/interviews/${id}/change`, { questionId: 'toolu_01A:0', answer: ' Both ' })).statusCode).toBe(200);
      expect(set).toHaveBeenCalledWith(id, 'toolu_01A:0', 'Both');
      expect((await personPost(`/api/interviews/${id}/change`, { questionId: '../x', answer: 'Both' })).statusCode).toBe(400);
      expect((await personPost(`/api/interviews/${id}/change`, { questionId: 'toolu_01A:0', answer: '  ' })).statusCode).toBe(400);
    } finally { set.mockRestore(); of.mockRestore(); }
  });
});
