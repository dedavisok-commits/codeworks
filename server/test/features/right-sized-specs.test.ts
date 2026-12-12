import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import interviewRoutes from '../../src/routes/interview.js';
import { loadFeatures, setFeatureOn, stopFeatures, featureProblems } from '../../src/features/loader.js';
import { Sessions } from '../../src/services/sessions.js';
import { interviewNote, MAX_IDEA } from '../../src/services/interview.js';
import { SIZE_SECTIONS, SPEC_SIZES, parseSize } from '../../src/features/right-sized-specs/sizes.js';
import { parseSpec, missingSections, planKiro, planSpecKit, readSpecFolder, slugOf, writePlan } from '../../src/features/right-sized-specs/layouts.js';
import { makeCtx, type TestCtx } from '../testctx.js';

// The note per size, the size through the route and the record, the Spec Kit and Kiro files, and the off state.
// cd server && NODE_ENV=test npx vitest run test/features/right-sized-specs.test.ts

const SPEC = `# Parts screen
Status: finished

A screen listing the shop's parts with bins.

## Principles
Keep it plain. No new libraries.

## Users
Shop floor staff.

## Screens
One list screen.

## Data
Part number, bin, count.

## Rules and edge cases
- A part has exactly one bin.
- A count never goes below zero.

## Look
Large buttons.

## Requirements
- [ ] R1: the list shows every part
- [ ] R2: a count below zero is refused

## Done when
- The list loads in under a second
- Staff can change a count

## Decided by Claude
Not asked yet.

## Open questions
Not asked yet.
`;

describe('the note per size', () => {
  it('standard is the interview as it always was; quick and full change the four depth-dependent parts', () => {
    const std = interviewNote('docs/specs/x.md');
    expect(interviewNote('docs/specs/x.md', 'standard')).toBe(std);
    expect(std).toContain('usually 8 to 15 questions in all');
    expect(std).toContain('write those six topics as your step checklist');
    expect(std).toContain('sections Users, Screens, Data, Rules and edge cases, Look, Done when, Decided by Claude, Open questions');
    const quick = interviewNote('docs/specs/x.md', 'quick');
    expect(quick).toContain('QUICK interview');
    expect(quick).toContain('Ask two to four questions');
    expect(quick).toContain('write those two topics as your step checklist');
    expect(quick).toContain('sections Done when');
    expect(quick).not.toContain('8 to 15');
    expect(quick).not.toContain('Screens, Data');
    const full = interviewNote('docs/specs/x.md', 'full');
    expect(full).toContain('FULL interview');
    expect(full).toContain('15 to 25 questions');
    expect(full).toContain('write those eight topics as your step checklist');
    expect(full).toContain('Principles, Users');
    expect(full).toContain('Requirements (checkable lines');
    // Every size still asks for what the Interview window reads.
    for (const s of SPEC_SIZES) {
      const n = interviewNote('docs/specs/x.md', s);
      expect(n).toContain('"<n> of ~<total>"');
      expect(n).toContain('Status: draft');
      expect(n).toContain('Status: finished');
      expect(n).toContain('exactly one question per call');
    }
  });

  it('a size comes from a request or is refused', () => {
    expect(parseSize(undefined)).toBe('standard');
    expect(parseSize(null)).toBe('standard');
    expect(parseSize('quick')).toBe('quick');
    expect(() => parseSize('huge')).toThrow('size must be quick, standard or full');
    expect(() => parseSize(3)).toThrow();
  });
});

describe('the size in a started interview', () => {
  let top = '', P = '';
  beforeAll(() => { top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrss2-'))); P = path.join(top, 'lab'); fs.mkdirSync(P); });
  afterAll(() => { fs.rmSync(top, { recursive: true, force: true }); });
  const fake = () => {
    const argvs: string[][] = [];
    let named = 10;
    const tmux = { nextName: async () => `cw-test-${named++}`, create: async (_n: string, _c: string, argv: string[]) => { argvs.push(argv); } };
    const store = new Map<string, unknown>();
    const kv = { get: (k: string, d: unknown) => (store.has(k) ? structuredClone(store.get(k)) : d), set: (k: string, v: unknown) => { store.set(k, structuredClone(v)); } };
    const s = new Sessions({ add: (e: object) => ({ ...e, id: 1 }) } as never, kv as never, { emitEvent() {}, emit() {}, broadcast() {} } as never, tmux as never, { get: () => ({ projectRoots: [top] }) } as never);
    return { s, argvs };
  };
  const appended = (a: string[]) => a[a.indexOf('--append-system-prompt') + 1];

  it('a Quick interview is Quick in its note and again after a resume; Standard leaves the record as it was', async () => {
    const { s, argvs } = fake();
    const q = await s.start({ project: P, interview: { idea: 'Add a delete button', size: 'quick' } });
    expect(appended(argvs[0])).toContain('QUICK interview');
    expect(s.interviewOf(q.sessionId)?.size).toBe('quick');
    expect(s.get(q.sessionId)?.interview).toEqual({ idea: 'Add a delete button', spec: `${P}/docs/specs/add-a-delete-button.md`, size: 'quick' });
    (s as unknown as { views: Map<string, unknown> }).views.delete(q.sessionId);
    await s.start({ project: P, resume: q.sessionId });
    expect(appended(argvs[1])).toContain('QUICK interview');
    const std = await s.start({ project: P, interview: { idea: 'Parts screen' } });
    expect(appended(argvs[2])).not.toContain('QUICK interview');
    expect(s.interviewOf(std.sessionId)).not.toHaveProperty('size');
  });
});

describe('layouts', () => {
  const today = '2026-11-02';
  const none = { exists: () => false, listDir: () => [] as string[] };

  it('splits a spec at its headings and names the sections a size lacks', () => {
    const p = parseSpec(SPEC);
    expect(p.title).toBe('Parts screen');
    expect(p.summary).toBe("A screen listing the shop's parts with bins.");
    expect(p.sections.map((s) => s.heading)).toContain('Rules and edge cases');
    expect(missingSections(p, 'standard')).toEqual(['Decided by Claude', 'Open questions']);
    expect(missingSections(p, 'full')).toEqual(['Decided by Claude', 'Open questions']);
    expect(missingSections(parseSpec('# Fix\nStatus: draft\n\nx\n\n## Done when\n- it works\n'), 'quick')).toEqual(['Checklist']);
    expect(SIZE_SECTIONS.quick).toEqual(['Done when', 'Checklist']);
  });

  it('Spec Kit: specs/NNN-name/spec.md and tasks.md, numbered after the highest, principles in the constitution', () => {
    const plan = planSpecKit({ spec: parseSpec(SPEC), size: 'full', from: 'docs/specs/parts-screen.md', today, exists: (p) => p === path.join('specs', '004-parts-screen'), listDir: (p) => (p === 'specs' ? ['003-a', '004-parts-screen', 'notes'] : []) });
    expect(plan.dir).toBe(path.join('specs', '005-parts-screen'));
    const by = Object.fromEntries(plan.files.map((f) => [f.path, f.text]));
    const spec = by[path.join('specs', '005-parts-screen', 'spec.md')];
    expect(spec).toContain('# Feature Specification: Parts screen');
    expect(spec).toContain('A starting point: check it');
    expect(spec).toContain('## Success Criteria\n\n- The list loads in under a second');
    expect(spec).toContain('### Checkable requirements');
    expect(by[path.join('specs', '005-parts-screen', 'tasks.md')]).toContain('- [ ] T001 The list loads in under a second');
    expect(by[path.join('.specify', 'memory', 'constitution.md')]).toContain('Keep it plain');
    expect(plan.missing).toEqual(['Decided by Claude', 'Open questions']);
  });

  it('Spec Kit leaves an existing constitution alone and says so', () => {
    const plan = planSpecKit({ spec: parseSpec(SPEC), size: 'full', from: 'docs/specs/parts-screen.md', today, exists: (p) => p.endsWith('constitution.md'), listDir: () => [] });
    expect(plan.files.map((f) => path.basename(f.path))).toEqual(['spec.md', 'tasks.md']);
    expect(plan.notes[0]).toMatch(/already exists/);
  });

  it('Kiro: requirements, design and tasks in a folder that is never an existing one', () => {
    const taken = new Set([path.join('.kiro', 'specs', 'parts-screen')]);
    const plan = planKiro({ spec: parseSpec(SPEC), size: 'standard', from: 'docs/specs/parts-screen.md', today, exists: (p) => taken.has(p), listDir: () => [] });
    expect(plan.dir).toBe(path.join('.kiro', 'specs', 'parts-screen-2'));
    expect(plan.files.map((f) => path.basename(f.path))).toEqual(['requirements.md', 'design.md', 'tasks.md']);
    const req = plan.files[0].text;
    expect(req).toContain('1. A part has exactly one bin.');
    expect(req).toContain('## Who it is for\n\nShop floor staff.');
    expect(plan.files[1].text).toContain('## Screens\n\nOne list screen.');
    expect(plan.files[2].text).toContain('- [ ] Staff can change a count');
  });

  it('a Quick spec exports with its checklist as the tasks', () => {
    const p = parseSpec('# Delete button\nStatus: finished\n\nAdd a delete button.\n\n## Done when\nContacts can be deleted.\n\n## Checklist\n- [ ] Add the button\n- [ ] Ask first\n');
    const plan = planSpecKit({ spec: p, size: 'quick', from: 'docs/specs/delete-button.md', today, ...none });
    expect(plan.missing).toEqual([]);
    expect(plan.files.find((f) => f.path.endsWith('tasks.md'))!.text).toContain('- [ ] T002 Ask first');
  });

  it('slugs are one safe folder name', () => {
    expect(slugOf('../../etc/Passwd!')).toBe('etc-passwd');
    expect(slugOf('¿¿')).toBe('spec');
  });

  it('reads a spec folder inside the project only, known files first, cut to the limit', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrss-')));
    try {
      const d = path.join(root, 'specs', '001-x'); fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'tasks.md'), 'TASKS'); fs.writeFileSync(path.join(d, 'spec.md'), 'SPEC '.repeat(100)); fs.writeFileSync(path.join(d, 'notes.txt'), 'no');
      fs.writeFileSync(path.join(root, 'outside.md'), 'SECRET'); fs.symlinkSync(path.join(root, 'outside.md'), path.join(d, 'plan.md'));
      const out = path.join(root, '..', path.basename(root) + '-out'); fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'a.md'), 'x'); fs.symlinkSync(out, path.join(root, 'link'));
      const r = readSpecFolder(root, 'specs/001-x', 100)!;
      expect(r.layout).toBe('speckit');
      expect(r.files).toEqual(['spec.md', 'tasks.md']); // plan.md is a link: links are never followed; notes.txt is not Markdown
      expect(r.text.length).toBe(100);
      expect(r.truncated).toBe(true);
      expect(readSpecFolder(root, 'link', 100)).toBeNull(); // a link pointing out of the project
      expect(readSpecFolder(root, '../', 100)).toBeNull();
      expect(readSpecFolder(root, 'missing', 100)).toBeNull();
      fs.rmSync(out, { recursive: true, force: true });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('writePlan', () => {
  const mk = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrsw-')));
  const input = () => ({ spec: parseSpec(SPEC), size: 'full' as const, from: 'docs/specs/parts-screen.md', today: '2026-11-02', exists: () => false, listDir: () => [] as string[] });
  const tree = (root: string): string[] => fs.readdirSync(root, { recursive: true }).map(String).sort();

  it('a refusal partway leaves nothing behind: a linked .specify stops the whole export before any folder is made', () => {
    const root = mk();
    try {
      const away = mk(); fs.symlinkSync(away, path.join(root, '.specify'));
      const plan = planSpecKit(input());
      expect(() => writePlan(root, plan)).toThrow(/is a link/);
      expect(tree(root)).toEqual(['.specify']); // only the link that was already there: no specs/ folder, no files
      expect(fs.readdirSync(away)).toEqual([]);
      fs.rmSync(away, { recursive: true, force: true });
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('a locked folder on the way is refused before anything is made', () => {
    const root = mk();
    try {
      fs.mkdirSync(path.join(root, '.git'));
      const plan = planKiro(input());
      plan.files.push({ path: path.join('.git', 'x.md'), text: 'x' });
      expect(() => writePlan(root, plan)).toThrow(/locked/);
      expect(tree(root)).toEqual(['.git']);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('when the export folder was made a moment ago, the next name is used; an existing file is never overwritten', () => {
    const root = mk();
    try {
      const plan = planSpecKit(input());
      fs.mkdirSync(path.join(root, plan.dir), { recursive: true }); // someone else made it after the plan chose the name
      fs.mkdirSync(path.join(root, '.specify', 'memory'), { recursive: true });
      fs.writeFileSync(path.join(root, '.specify', 'memory', 'constitution.md'), 'MINE');
      const r = writePlan(root, plan);
      expect(r.dir).toBe(path.join('specs', '002-parts-screen'));
      expect(r.written).toContain(path.join('specs', '002-parts-screen', 'spec.md'));
      expect(r.written.some((w) => w.endsWith('constitution.md'))).toBe(false);
      expect(fs.readFileSync(path.join(root, '.specify', 'memory', 'constitution.md'), 'utf8')).toBe('MINE');
      expect(fs.readdirSync(path.join(root, plan.dir))).toEqual([]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('routes and the switch', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let proj: string;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrsr-')));
    proj = path.join(root, 'shop');
    fs.mkdirSync(path.join(proj, 'docs', 'specs'), { recursive: true });
    t = makeCtx([root]);
    const f = await loadFeatures(t.ctx);
    expect(featureProblems().filter((p) => p.includes('right-sized-specs'))).toEqual([]);
    app = await buildApp(t.ctx, [interviewRoutes, f.routes]);
  });
  afterAll(async () => { await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const req = (method: 'GET' | 'POST', url: string, payload?: unknown) => app.inject({ method, url, payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf } });

  it('POST /api/interviews passes a size on while the feature is on, refuses a bad one, and ignores it while off', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-shop-1', sessionId: 'x' });
    try {
      await req('POST', '/api/interviews', { project: proj, idea: 'A', parts: { 'right-sized-specs': { size: 'quick' } } });
      await req('POST', '/api/interviews', { project: proj, idea: 'B' });
      await req('POST', '/api/interviews', { project: proj, idea: 'C', parts: { 'right-sized-specs': { size: 'standard' } } });
      expect(start.mock.calls[0][0].interview).toEqual({ idea: 'A', size: 'quick' });
      expect(start.mock.calls[1][0].interview).toEqual({ idea: 'B' });
      expect(start.mock.calls[2][0].interview).toEqual({ idea: 'C' });
      const bad = await req('POST', '/api/interviews', { project: proj, idea: 'D', parts: { 'right-sized-specs': { size: 'huge' } } });
      expect(bad.statusCode).toBe(400);
      expect(start).toHaveBeenCalledTimes(3);
      await setFeatureOn('right-sized-specs', false);
      await req('POST', '/api/interviews', { project: proj, idea: 'E', parts: { 'right-sized-specs': { size: 'full' } } });
      expect(start.mock.calls[3][0].interview).toEqual({ idea: 'E' });
    } finally { start.mockRestore(); await setFeatureOn('right-sized-specs', true); }
  });

  const interviewWithSpec = (id: string, size?: 'quick' | 'standard' | 'full') => {
    t.ctx.sessions.ingest({ ts: Date.now(), session_id: id, project: 'shop', agent: 'main', kind: 'session_start', summary: '', payload: { cwd: proj } });
    const v = t.ctx.sessions.get(id)!;
    v.cwd = proj; v.interview = { idea: 'Parts screen', spec: path.join(proj, 'docs', 'specs', 'parts-screen.md') };
    fs.writeFileSync(v.interview.spec, SPEC);
    vi.spyOn(t.ctx.sessions, 'interviewOf').mockImplementation((x) => (x === id ? { idea: 'Parts screen', spec: v.interview!.spec, at: 1, ...(size ? { size } : {}) } : undefined));
  };

  it('GET /api/interviews/:id says the size', async () => {
    const id = 'aaaaaaaa-1111-4222-8333-444444444441';
    interviewWithSpec(id, 'quick');
    expect((await req('GET', `/api/interviews/${id}`)).json().size).toBe('quick');
    vi.restoreAllMocks();
  });

  it('export writes a new Spec Kit folder each time and a Kiro folder, and says what the spec lacks', async () => {
    const id = 'aaaaaaaa-1111-4222-8333-444444444442';
    interviewWithSpec(id, 'full');
    const a = (await req('POST', '/api/right-sized-specs/export', { sessionId: id, layout: 'speckit' })).json();
    expect(a).toMatchObject({ layout: 'speckit', dir: path.join('specs', '001-parts-screen'), missing: ['Decided by Claude', 'Open questions'] });
    expect(a.written).toContain(path.join('.specify', 'memory', 'constitution.md'));
    expect(fs.readFileSync(path.join(proj, 'specs', '001-parts-screen', 'spec.md'), 'utf8')).toContain('Feature Specification: Parts screen');
    const b = (await req('POST', '/api/right-sized-specs/export', { sessionId: id, layout: 'speckit' })).json();
    expect(b.dir).toBe(path.join('specs', '002-parts-screen'));
    expect(b.written.some((w: string) => w.endsWith('constitution.md'))).toBe(false);
    expect(b.notes[0]).toMatch(/already exists/);
    const k = (await req('POST', '/api/right-sized-specs/export', { sessionId: id, layout: 'kiro' })).json();
    expect(k.dir).toBe(path.join('.kiro', 'specs', 'parts-screen'));
    expect(fs.existsSync(path.join(proj, '.kiro', 'specs', 'parts-screen', 'requirements.md'))).toBe(true);
    // docs/specs is untouched.
    expect(fs.readFileSync(path.join(proj, 'docs', 'specs', 'parts-screen.md'), 'utf8')).toBe(SPEC);
    expect((await req('POST', '/api/right-sized-specs/export', { sessionId: id, layout: 'nope' })).statusCode).toBe(400);
    expect((await req('POST', '/api/right-sized-specs/export', { sessionId: 'zzz', layout: 'kiro' })).statusCode).toBe(404);
    vi.restoreAllMocks();
  });

  it('export stamps its files with the server\'s own day, not the UTC day', async () => {
    const id = 'aaaaaaaa-1111-4222-8333-444444444449';
    interviewWithSpec(id, 'full');
    const oldTz = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    // 6 pm on 12 November where the server is, already 13 November in UTC.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-13T02:00:00Z'));
    try {
      const a = (await req('POST', '/api/right-sized-specs/export', { sessionId: id, layout: 'speckit' })).json();
      const text = fs.readFileSync(path.join(proj, a.dir, 'spec.md'), 'utf8');
      expect(text).toContain('Made by CodeWorks on 2026-11-12');
    } finally {
      vi.useRealTimers();
      if (oldTz === undefined) delete process.env.TZ; else process.env.TZ = oldTz;
      vi.restoreAllMocks();
    }
  });

  it('read-folder turns a spec folder into the start of an idea, within the idea box limit', async () => {
    const d = path.join(proj, 'specs', '009-big'); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'spec.md'), 'WORD WORD WORD\n'.repeat(700));
    const r = (await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: 'specs/009-big' })).json();
    expect(r.layout).toBe('speckit');
    expect(r.idea.startsWith('Start from the existing GitHub Spec Kit spec in specs/009-big/')).toBe(true);
    expect(r.idea.length).toBeLessThanOrEqual(MAX_IDEA);
    expect(r.truncated).toBe(true);
    expect((await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: '/etc' })).statusCode).toBe(400);
    expect((await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: '../' })).statusCode).toBe(404);
    expect((await req('POST', '/api/right-sized-specs/read-folder', { project: '/etc', folder: 'x' })).statusCode).toBe(400);
  });

  it('read-folder masks a key before it cuts the folder\'s text: a key across the cut never leaves half unmasked', async () => {
    const d = path.join(proj, 'specs', '010-key'); fs.mkdirSync(d, { recursive: true });
    // Built at run time: a token written out in a test would be a line the clean check flags.
    const body = ['ab', 'cd', 'EF'].join('').repeat(9);
    const token = ['gh', 'p_'].join('') + body;
    // A very long first line is masked into a short placeholder, so the cut half key would land well inside the idea box.
    const header = '--- spec.md ---\n';
    const long = 'L'.repeat(1200);
    const filler = `${'f'.repeat(99)}\n`.repeat(27) + `${'x'.repeat(67)} `;
    expect(header.length + long.length + 1 + filler.length).toBe(MAX_IDEA - 15);
    fs.writeFileSync(path.join(d, 'spec.md'), `${long}\n${filler}${token}\nend\n`);
    const r = await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: 'specs/010-key' });
    expect(r.statusCode).toBe(200);
    expect(r.json().idea).toContain('[hidden: a very long line]');
    expect(r.body).not.toContain(body.slice(0, 8));
  });

  it('read-folder refuses a locked folder (a project\'s .git, or a link leading to it) and reads nothing through links that leave the project', async () => {
    fs.mkdirSync(path.join(proj, '.git', 'specs'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.git', 'specs', 'spec.md'), 'GIT SECRET');
    fs.writeFileSync(path.join(proj, '.git', 'config.md'), 'GIT SECRET');
    const locked = await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: '.git' });
    expect(locked.statusCode).toBe(403);
    expect(locked.json().error).toMatch(/locked/);
    expect(locked.body).not.toContain('GIT SECRET');
    fs.symlinkSync(path.join(proj, '.git'), path.join(proj, 'looks-fine'));
    const viaLink = await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: 'looks-fine' });
    expect(viaLink.statusCode).toBe(403);
    expect(viaLink.body).not.toContain('GIT SECRET');
    // A project that is itself a locked place is refused before anything is read.
    const outside = fs.mkdtempSync(path.join(root, 'outside-')); fs.writeFileSync(path.join(outside, 'spec.md'), 'OUTSIDE SECRET');
    fs.symlinkSync(outside, path.join(proj, 'escape'));
    const esc = await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: 'escape' });
    expect(esc.statusCode).toBe(404);
    expect(esc.body).not.toContain('OUTSIDE SECRET');
    fs.mkdirSync(path.join(proj, 'mixed')); fs.writeFileSync(path.join(proj, 'mixed', 'spec.md'), 'fine');
    fs.symlinkSync(path.join(outside, 'spec.md'), path.join(proj, 'mixed', 'tasks.md'));
    const mixed = (await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: 'mixed' })).json();
    expect(mixed.files).toEqual(['spec.md']);
    expect(mixed.idea).not.toContain('OUTSIDE SECRET');
  });

  it('export never writes through a link: a linked specs/ or .kiro/ folder, a linked file, or a dangling link', async () => {
    const id = 'aaaaaaaa-1111-4222-8333-444444444443';
    interviewWithSpec(id, 'standard');
    const away = fs.mkdtempSync(path.join(root, 'away-'));
    // specs/ is a link to a folder outside the project.
    fs.rmSync(path.join(proj, 'specs'), { recursive: true, force: true });
    fs.symlinkSync(away, path.join(proj, 'specs'));
    const a = await req('POST', '/api/right-sized-specs/export', { sessionId: id, layout: 'speckit' });
    expect(a.statusCode).toBe(400);
    expect(a.json().error).toMatch(/is a link/);
    expect(fs.readdirSync(away)).toEqual([]);
    fs.unlinkSync(path.join(proj, 'specs'));
    // .kiro is a link to another folder of the project: still refused (no link is ever followed).
    fs.rmSync(path.join(proj, '.kiro'), { recursive: true, force: true });
    fs.mkdirSync(path.join(proj, 'elsewhere')); fs.symlinkSync(path.join(proj, 'elsewhere'), path.join(proj, '.kiro'));
    const k = await req('POST', '/api/right-sized-specs/export', { sessionId: id, layout: 'kiro' });
    expect(k.statusCode).toBe(400);
    expect(fs.readdirSync(path.join(proj, 'elsewhere'))).toEqual([]);
    fs.unlinkSync(path.join(proj, '.kiro'));
    // A dangling link where a file would go is not written through.
    fs.mkdirSync(path.join(proj, '.kiro', 'specs', 'parts-screen'), { recursive: true });
    fs.symlinkSync(path.join(away, 'planted.md'), path.join(proj, '.kiro', 'specs', 'parts-screen', 'tasks.md'));
    const d = (await req('POST', '/api/right-sized-specs/export', { sessionId: id, layout: 'kiro' })).json();
    expect(d.dir).toBe(path.join('.kiro', 'specs', 'parts-screen-2')); // the existing folder counts as taken, so a new one is made
    expect(fs.existsSync(path.join(away, 'planted.md'))).toBe(false);
    vi.restoreAllMocks();
  });

  it('export into a locked place is refused', async () => {
    const id = 'aaaaaaaa-1111-4222-8333-444444444444';
    interviewWithSpec(id, 'standard');
    const git = path.join(proj, '.git'); fs.mkdirSync(git, { recursive: true });
    t.ctx.sessions.get(id)!.cwd = git;
    const r = await req('POST', '/api/right-sized-specs/export', { sessionId: id, layout: 'speckit' });
    expect(r.statusCode).toBe(403);
    expect(fs.existsSync(path.join(git, 'specs', '001-parts-screen'))).toBe(false);
    vi.restoreAllMocks();
  });

  it('read-folder skips a hard link to a locked file, masks secrets, and keeps the idea within the room it was given', async () => {
    fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.git', 'config'), 'GIT SECRET');
    const d = path.join(proj, 'specs', '020-hard'); fs.mkdirSync(d, { recursive: true });
    fs.linkSync(path.join(proj, '.git', 'config'), path.join(d, 'config.md'));
    // A made-up key, built at run time so the clean-source check never sees a key-shaped literal.
    const fakeKey = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
    fs.writeFileSync(path.join(d, 'spec.md'), `The api_key=${fakeKey} is used.\n` + 'WORD WORD WORD\n'.repeat(500));
    const r = (await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: 'specs/020-hard', room: 1000 })).json();
    expect(r.files).toEqual(['spec.md']);
    expect(r.idea).not.toContain('GIT SECRET');
    expect(r.idea).not.toContain('sk-ant-api03');
    expect(r.idea.length).toBeLessThanOrEqual(1000);
    expect(r.truncated).toBe(true);
    // A folder with a very long name in it cannot push the first line past the room.
    const long = path.join(proj, 'specs', 'x'.repeat(120)); fs.mkdirSync(long);
    for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(long, `${'f'.repeat(200)}${i}.md`), 'text');
    const l = (await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: `specs/${'x'.repeat(120)}`, room: 900 })).json();
    expect(l.idea.length).toBeLessThanOrEqual(900);
    const none = await req('POST', '/api/right-sized-specs/read-folder', { project: proj, folder: 'specs/020-hard', room: 100 });
    expect(none.statusCode).toBe(400);
  });

  it('while off, every route of the feature answers the marked 404', async () => {
    await setFeatureOn('right-sized-specs', false);
    try {
      for (const [u, body] of [['/api/right-sized-specs/export', { sessionId: 'x', layout: 'kiro' }], ['/api/right-sized-specs/read-folder', { project: proj, folder: 'specs' }]] as const) {
        const r = await req('POST', u, body);
        expect(r.statusCode).toBe(404);
        expect(r.headers['x-codeworks-feature-off']).toBe('right-sized-specs');
      }
    } finally { await setFeatureOn('right-sized-specs', true); }
  });
});
