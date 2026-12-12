import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import planRoutes from '../src/routes/plan.js';
import ideaRoutes from '../src/routes/ideas.js';
import { KEEP_VERSIONS, MAX_LINKS_CHECKED, MAX_PLAN_BYTES } from '../src/services/plan.js';
import { readIdeas } from '../src/lib/ideasFile.js';
import { owner } from '../src/lib/owner.js';
import { makeCtx, type TestCtx } from './testctx.js';

// readIdeas as it is, but counted: the window's 5 s hash check must not parse ideas.md.
vi.mock('../src/lib/ideasFile.js', async (real) => {
  const m = await real<typeof import('../src/lib/ideasFile.js')>();
  return { ...m, readIdeas: vi.fn(m.readIdeas) };
});

// The Plan window's routes: board.md and requirements.md in
// <project>/.codeworks/plan, the Future ideas list as the Idea column, the one-time ideas backup, the moves between the
// two files with their rollback, undo, load and download.

const SAMPLES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'samples', 'plan');
const SAMPLE_BOARD = fs.readFileSync(path.join(SAMPLES, 'board.md'), 'utf8');
const SAMPLE_REQS = fs.readFileSync(path.join(SAMPLES, 'requirements.md'), 'utf8');

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let projects: string;
let outside: string;
let n = 0;

const call = (method: 'GET' | 'POST', url: string, payload?: unknown, o: { login?: boolean; csrf?: boolean } = {}) =>
  app.inject({ method, url, payload: payload as object, headers: o.login === false ? {} : { cookie: t.cookie, ...(o.csrf === false ? {} : { 'x-csrf-token': t.csrf }) } });
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
/* eslint-disable @typescript-eslint/no-explicit-any */
type State = any;
const get = async (project: string): Promise<State> => { const r = await call('GET', `/api/plan?${q({ project })}`); expect(r.statusCode, r.body).toBe(200); return r.json(); };
const change = (project: string, c: Record<string, unknown>) => call('POST', '/api/plan/change', { project, change: c });
const ok = async (project: string, c: Record<string, unknown>): Promise<State> => { const r = await change(project, c); expect(r.statusCode, r.body).toBe(200); return r.json(); };
/* eslint-enable @typescript-eslint/no-explicit-any */
/** A new project folder under the roots, with these files in it (paths relative to it). */
const project = (files: Record<string, string | Buffer> = {}) => {
  const dir = path.join(projects, `p${++n}`);
  fs.mkdirSync(dir);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
};
const ideasOf = (p: string) => path.join(p, '.codeworks', 'ideas.md');
const boardOf = (p: string) => path.join(p, '.codeworks', 'plan', 'board.md');
const reqsOf = (p: string) => path.join(p, '.codeworks', 'plan', 'requirements.md');
const backups = (p: string) => { try { return fs.readdirSync(path.join(p, '.codeworks', 'plan', 'backups')); } catch { return []; } };
const sha = (b: Buffer | string) => createHash('sha1').update(b).digest('hex');
const at = (s: State, column: string, index: number) => (column === 'idea' ? { column, group: 'mine', index, key: s.ideas.mine[index].key } : { column, index, key: s.board[column][index].key });
const sugAt = (s: State, index: number) => ({ column: 'idea', group: 'suggested', index, key: s.ideas.suggested[index].key });
const titles = (cards: Array<{ title: string }>) => cards.map((c) => c.title);
const tmps = (p: string) => [path.join(p, '.codeworks'), path.join(p, '.codeworks', 'plan')].flatMap((d) => { try { return fs.readdirSync(d).filter((f) => f.endsWith('.tmp')); } catch { return []; } });

const IDEAS = [
  '# Future ideas', '', '## Drag and drop tasks', '_Added 2026-10-29 by Sam · about 2 hours_', '', 'Reorder tasks by dragging.', '',
  '## Dark mode', '_Added 2026-10-29 by Sam_', '', "# Claude's suggestions", '', '## Keyboard shortcuts', '_Suggested 2026-10-30 by Claude · small_', '', 'N for a new task.', '',
].join('\n');

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwplan-')));
  projects = path.join(root, 'projects');
  outside = path.join(root, 'outside');
  fs.mkdirSync(projects);
  fs.mkdirSync(outside);
  t = makeCtx([projects]);
  app = await buildApp(t.ctx, [planRoutes, ideaRoutes]);
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => { vi.restoreAllMocks(); });

describe('reading the plan', () => {
  it('needs a login, and a CSRF token to change anything', async () => {
    const p = project();
    expect((await call('GET', `/api/plan?${q({ project: p })}`, undefined, { login: false })).statusCode).toBe(401);
    expect((await call('POST', '/api/plan/change', { project: p, change: { op: 'card.add', column: 'planned', fields: { title: 'x' } } }, { csrf: false })).statusCode).toBe(403);
    expect(fs.existsSync(path.join(p, '.codeworks'))).toBe(false);
  });

  it('a project without a plan: nothing yet, reading makes no folder, and the hash alone matches', async () => {
    const p = project();
    const s = await get(p);
    expect(s).toEqual({
      project: p, hash: expect.stringMatching(/^[0-9a-f]{40}$/),
      ideas: { path: ideasOf(p), exists: false, hash: null, mine: [], suggested: [], notice: { loose: null, stray: null, other: [] } },
      board: { path: boardOf(p), exists: false, hash: null, milestones: [], planned: [], building: [], done: [], notice: { loose: null, stray: null, other: [] } },
      requirements: { path: reqsOf(p), exists: false, hash: null, items: [], notice: { loose: null, stray: null, other: [] } },
      links: {}, backup: null,
    });
    expect((await call('GET', `/api/plan?${q({ project: p, hashOnly: '1' })}`)).json()).toEqual({ hash: s.hash });
    expect(fs.existsSync(path.join(p, '.codeworks'))).toBe(false);
  });

  it('the sample plan: cards know their requirements, requirements their missing features, links are checked', async () => {
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD, '.codeworks/plan/requirements.md': SAMPLE_REQS, 'src/app.js': '', 'docs/diagrams/login.mmd': '' });
    fs.symlinkSync(path.join(outside), path.join(p, 'server'));
    const s = await get(p);
    expect(s.board.building[0]).toMatchObject({ title: 'Sign in', requirements: ['R4', 'R5'] });
    expect(s.board.done.map((c: { requirements: string[] }) => c.requirements)).toEqual([['R1'], ['R2'], ['R3']]);
    expect(s.requirements.items.map((r: { missing: string[] }) => r.missing)).toEqual([[], [], [], [], []]);
    expect(s.links).toEqual({
      'docs/diagrams/reminders.mmd': 'missing', 'server/routes/lists.js': 'outside', 'docs/diagrams/login.mmd': 'ok', 'server/routes/auth.js': 'outside',
      'src/app.js': 'ok', 'src/index.html': 'missing', 'src/storage.js': 'missing',
    });
    expect((await call('GET', `/api/plan?${q({ project: p, hashOnly: '1' })}`)).json()).toEqual({ hash: s.hash });
    // A feature named after an idea is not missing; one named after nothing is.
    fs.writeFileSync(reqsOf(p), SAMPLE_REQS + '\n## R6. Extra\n- Feature: Dark mode\n- Feature: Nothing like it\n');
    fs.mkdirSync(path.join(p, '.codeworks'), { recursive: true });
    fs.writeFileSync(ideasOf(p), IDEAS);
    expect((await get(p)).requirements.items[5].missing).toEqual(['Nothing like it']);
  });

  it('links: ".." and absolute paths outside are outside, an absolute path inside shows relative, a link pointing out is outside', async () => {
    const p = project({ 'a.txt': 'x' });
    fs.symlinkSync(path.join(outside), path.join(p, 'out'));
    fs.symlinkSync(path.join(p, 'a.txt'), path.join(p, 'in-link'));
    fs.symlinkSync(path.join(outside, 'never-there'), path.join(p, 'dangling-out'));
    fs.symlinkSync(path.join(p, 'never-there'), path.join(p, 'dangling-in'));
    fs.writeFileSync(path.join(outside, 'real.txt'), 'x');
    fs.mkdirSync(path.join(p, '.codeworks', 'plan'), { recursive: true });
    fs.writeFileSync(boardOf(p), `# Planned\n\n## A\n- File: ../secret\n- File: /etc/passwd\n- File: ${p}/a.txt\n- Diagram: out/x.mmd\n- File: out/real.txt\n- File: in-link\n- File: gone.txt\n- File: deep/er/gone.txt\n- File: dangling-out\n- File: dangling-in\n- Session: cw-x-1\n`);
    const s = await get(p);
    expect(s.links).toEqual({
      '../secret': 'outside', '/etc/passwd': 'outside', 'a.txt': 'ok', 'out/x.mmd': 'outside', 'out/real.txt': 'outside', 'in-link': 'ok', 'gone.txt': 'missing',
      'deep/er/gone.txt': 'missing', 'dangling-out': 'outside', 'dangling-in': 'missing',
    });
  });

  it('a link chain is followed hop by hop: out of the project it is outside, there or not; a loop lands nowhere', async () => {
    const p = project({ 'a.txt': 'x' });
    const real = path.join(outside, `chain-${++n}.txt`);
    fs.writeFileSync(real, 'x');
    fs.symlinkSync(real, path.join(p, 'l2-there'));
    fs.symlinkSync(path.join(p, 'l2-there'), path.join(p, 'l1-there'));
    fs.symlinkSync(path.join(outside, 'not-there-at-all'), path.join(p, 'l2-gone'));
    fs.symlinkSync(path.join(p, 'l2-gone'), path.join(p, 'l1-gone'));
    fs.symlinkSync('l2-gone', path.join(p, 'l1-relative'));
    fs.symlinkSync(path.join(p, 'not-there'), path.join(p, 'in2'));
    fs.symlinkSync('in2', path.join(p, 'in1'));
    fs.symlinkSync('loop2', path.join(p, 'loop1'));
    fs.symlinkSync('loop1', path.join(p, 'loop2'));
    fs.mkdirSync(path.join(p, '.codeworks', 'plan'), { recursive: true });
    fs.writeFileSync(boardOf(p), `# Planned\n\n## A\n${['l1-there', 'l1-gone', 'l1-relative', 'l1-gone/deeper/x.txt', 'in1', 'loop1'].map((t) => `- File: ${t}`).join('\n')}\n`);
    expect((await get(p)).links).toEqual({ 'l1-there': 'outside', 'l1-gone': 'outside', 'l1-relative': 'outside', 'l1-gone/deeper/x.txt': 'outside', in1: 'missing', loop1: 'outside' });
  });

  it('a link named __proto__ or constructor is a key like any other', async () => {
    const p = project({ constructor: 'x' });
    fs.mkdirSync(path.join(p, '.codeworks', 'plan'), { recursive: true });
    fs.writeFileSync(boardOf(p), '# Planned\n\n## A\n- File: __proto__\n- File: constructor\n- File: toString\n');
    const r = await call('GET', `/api/plan?${q({ project: p })}`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('"__proto__":"missing"');
    const links = JSON.parse(r.body).links;
    expect(Object.keys(links).sort()).toEqual(['__proto__', 'constructor', 'toString']);
    expect(links.constructor).toBe('ok');
    expect(links.toString).toBe('missing');
  });

  it(`only the first ${MAX_LINKS_CHECKED} links are checked: the rest answer outside, so they are never opened`, async () => {
    const p = project({ 'a.txt': 'x' });
    fs.mkdirSync(path.join(p, '.codeworks', 'plan'), { recursive: true });
    const names = ['a.txt', ...Array.from({ length: MAX_LINKS_CHECKED + 50 }, (_, i) => `f${i}.txt`), 'a.txt'];
    fs.writeFileSync(boardOf(p), `# Planned\n\n## A\n${names.map((t) => `- File: ${t}`).join('\n')}\n`);
    const spy = vi.spyOn(fs, 'realpathSync');
    const s = await get(p);
    const looked = new Set(spy.mock.calls.map(([x]) => String(x)).filter((x) => x.endsWith('.txt')));
    vi.restoreAllMocks();
    expect(s.links['a.txt']).toBe('ok');
    expect(s.links[`f${MAX_LINKS_CHECKED - 2}.txt`]).toBe('missing');
    expect(s.links[`f${MAX_LINKS_CHECKED - 1}.txt`]).toBe('outside');
    expect(s.links[`f${MAX_LINKS_CHECKED + 49}.txt`]).toBe('outside');
    expect(Object.keys(s.links)).toHaveLength(MAX_LINKS_CHECKED + 51);
    expect(looked.size).toBe(MAX_LINKS_CHECKED); // the rest are never looked up on disk
  });

  it('the hash check parses nothing, and answers as the full read does', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': SAMPLE_BOARD });
    const s = await get(p);
    vi.mocked(readIdeas).mockClear();
    expect((await call('GET', `/api/plan?${q({ project: p, hashOnly: '1' })}`)).json()).toEqual({ hash: s.hash });
    expect(readIdeas).not.toHaveBeenCalled();
  });

  it('every feature against every card is gone: big files of them read quickly', async () => {
    const cards = Array.from({ length: 4000 }, (_, i) => `## C${i}\n`).join('\n');
    const features = Array.from({ length: 4000 }, (_, i) => `- Feature: C${i}\n`).join('');
    const reqs = Array.from({ length: 200 }, (_, i) => `## R${i + 1}. R\n${features.slice(0, 40_000)}`).join('\n');
    const p = project({ '.codeworks/plan/board.md': `# Planned\n\n${cards}`, '.codeworks/plan/requirements.md': `# Requirements\n\n${reqs.slice(0, 1024 * 1000)}` });
    const t0 = Date.now();
    const s = await get(p);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(s.board.planned).toHaveLength(4000);
    expect(s.requirements.error).toBeUndefined();
    expect(s.board.planned[0].requirements.slice(0, 3)).toEqual(['R1', 'R2', 'R3']);
    expect(s.requirements.items[0].missing).toEqual([]);
  });

  it('a board.md that is a link, or a plan folder that is one, is never read or written; the read says why', async () => {
    const p = project({ '.codeworks/plan/x': '' });
    fs.writeFileSync(path.join(outside, 'board.md'), '# Planned\n\n## Secret\n');
    fs.symlinkSync(path.join(outside, 'board.md'), boardOf(p));
    const s = await get(p);
    expect(s.board).toMatchObject({ exists: true, hash: null, planned: [], error: expect.stringMatching(/link or a folder/) });
    expect((await change(p, { op: 'card.add', column: 'planned', fields: { title: 'x' } })).statusCode).toBe(400);
    expect(fs.readFileSync(path.join(outside, 'board.md'), 'utf8')).toBe('# Planned\n\n## Secret\n');
    const p2 = project({ '.codeworks/ideas.md': IDEAS });
    const elsewhere = fs.mkdtempSync(path.join(outside, 'plan-'));
    fs.symlinkSync(elsewhere, path.join(p2, '.codeworks', 'plan'));
    const s2 = await get(p2);
    expect(titles(s2.ideas.mine)).toEqual(['Drag and drop tasks', 'Dark mode']);
    expect(s2.board.error).toMatch(/link or not a folder/);
    expect(s2.requirements.error).toMatch(/link or not a folder/);
    expect((await change(p2, { op: 'card.add', column: 'planned', fields: { title: 'x' } })).statusCode).toBe(400);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    for (const bad of [outside, 'relative', '']) expect((await call('GET', `/api/plan?${q({ project: bad })}`)).statusCode).toBe(400);
  });
});

describe('the ideas backup (first open)', () => {
  const ODD: Record<string, string | Buffer> = {
    crlf: IDEAS.replace(/\n/g, '\r\n'),
    bom: '﻿' + IDEAS,
    'no headings': 'just some notes\nabout ideas\n',
    loose: '# Future ideas\n\n- a bullet\n- another\n\n## Real idea\n',
    'stray fence': '# Future ideas\n\n## A\n```sh\nnpm test\n\n## B\nb\n',
    'stray comment': '## A\n<!-- todo\n\n## B\n',
    unknown: '# Future ideas\n\n## A\n\n# Done\n\n## Old\n\n# Notes\n\n## Not an idea\n',
    'only suggestions': "# Claude's suggestions\n\n## S1\n_Suggested 2026-10-30 by Claude_\n",
    'kept suggestion': '# Future ideas\n\n## K\n_Suggested 2026-10-01 by Claude, kept 2026-10-02_\n',
  };

  for (const [name, body] of Object.entries(ODD)) {
    it(`${name}: copied once, byte for byte; ideas.md untouched; every idea shows`, async () => {
      const p = project({ '.codeworks/ideas.md': body });
      fs.chmodSync(ideasOf(p), 0o640);
      const before = fs.readFileSync(ideasOf(p));
      const s = await get(p);
      expect(backups(p)).toHaveLength(1);
      const [b] = backups(p);
      expect(b).toMatch(/^ideas-before-plan-\d{8}-\d{6}\.md$/);
      expect(s.backup).toBe(`.codeworks/plan/backups/${b}`);
      const copy = path.join(p, s.backup);
      expect(fs.readFileSync(copy).equals(before)).toBe(true);
      expect(fs.statSync(copy).mode & 0o777).toBe(0o640);
      expect(fs.readFileSync(ideasOf(p)).equals(before)).toBe(true);
      const want = readIdeas(before.toString('utf8'));
      expect([s.ideas.mine, s.ideas.suggested]).toEqual([want.mine, want.suggested]);
      expect(s.ideas.error).toBeUndefined();
      expect(s.ideas.notice.other).toEqual(want.other);
      // Opened again (even after ideas.md changed): still the one backup.
      fs.writeFileSync(ideasOf(p), before.toString('utf8') + '\n## Later\n');
      expect((await get(p)).backup).toBe(s.backup);
      expect(backups(p)).toEqual([b]);
      // GET writes nothing but the backup.
      expect(fs.readdirSync(path.join(p, '.codeworks')).sort()).toEqual(['ideas.md', 'plan']);
      expect(fs.readdirSync(path.join(p, '.codeworks', 'plan'))).toEqual(['backups']);
    });
  }

  it('an empty ideas.md has nothing to back up, and a file of a backup\'s name with nothing in it doesn\'t count', async () => {
    const p = project({ '.codeworks/ideas.md': '' });
    const s = await get(p);
    expect([s.backup, s.ideas.exists, backups(p)]).toEqual([null, true, []]);
    // A cut-off copy, or anything else of that name, doesn't stop the real one.
    const dir = path.join(p, '.codeworks', 'plan', 'backups');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ideas-before-plan-20260101-000000.md'), '');
    fs.mkdirSync(path.join(dir, 'ideas-before-plan-20260101-000001.md'));
    fs.symlinkSync(path.join(outside), path.join(dir, 'ideas-before-plan-20260101-000002.md'));
    fs.writeFileSync(ideasOf(p), IDEAS);
    const r = await get(p);
    expect(r.backup).toMatch(/ideas-before-plan-\d{8}-\d{6}\.md$/);
    expect(r.backup).not.toContain('20260101');
    expect(fs.readFileSync(path.join(p, r.backup), 'utf8')).toBe(IDEAS);
    expect(backups(p).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('the copy is written to a temp file and renamed in: stopped half way, it leaves no backup and no temp file', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS });
    const real = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation(((a: fs.PathLike, b: fs.PathLike) => {
      if (String(b).includes('ideas-before-plan-')) throw new Error('disk full');
      real(a, b);
    }) as typeof fs.renameSync);
    const r = await get(p); // a read goes on without one
    expect(r.backup).toBeNull();
    expect(backups(p)).toEqual([]);
    const m = await change(p, { op: 'card.move', at: at(r, 'idea', 0), to: 'planned', index: 0 }); // a change of ideas.md doesn't
    vi.restoreAllMocks();
    expect(m.statusCode).toBe(400);
    expect(m.json().error).toMatch(/backup of ideas.md could not be made/);
    expect(fs.readFileSync(ideasOf(p), 'utf8')).toBe(IDEAS);
    expect(backups(p)).toEqual([]);
    expect((await get(p)).backup).not.toBeNull();
  });

  it('an Undo of ideas.md is a change of it: the backup is made first if there is none', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS });
    const s = await get(p);
    const removed = await ok(p, { op: 'card.remove', at: at(s, 'idea', 1) });
    // The backup goes (say the folder was cleaned out), and ideas.md is as the change left it.
    fs.rmSync(path.join(p, '.codeworks', 'plan', 'backups'), { recursive: true });
    const now = fs.readFileSync(ideasOf(p));
    const u = await call('POST', '/api/plan/undo', { project: p, ...removed.undo });
    expect(u.statusCode).toBe(200);
    expect(u.json().backup).not.toBeNull();
    expect(fs.readFileSync(path.join(p, u.json().backup)).equals(now)).toBe(true);
    expect(fs.readFileSync(ideasOf(p), 'utf8')).toBe(IDEAS);
  });

  it('the notices of an odd ideas.md come through: loose text and a stray block', async () => {
    const s = await get(project({ '.codeworks/ideas.md': ODD.loose }));
    expect(s.ideas.notice.loose).toEqual({ lines: 2, where: 'Future ideas', first: '- a bullet' });
    const s2 = await get(project({ '.codeworks/ideas.md': ODD['stray fence'] }));
    expect(s2.ideas.notice.stray).toEqual({ line: 4, kind: 'code', text: '```sh', count: 1, where: 'A' });
  });

  it('no ideas.md: no backup then; the first move that changes ideas.md (once there is one) makes it first', async () => {
    const p = project();
    expect((await get(p)).backup).toBeNull();
    expect(fs.existsSync(path.join(p, '.codeworks'))).toBe(false);
    // An idea added in the window makes ideas.md: there was nothing to back up.
    await ok(p, { op: 'card.add', column: 'idea', fields: { title: 'First idea', details: '', size: '' } });
    expect(backups(p)).toEqual([]);
    // Claude writes more into ideas.md; the next change of it backs up that version first.
    fs.appendFileSync(ideasOf(p), '\n## Claude wrote this\n');
    const was = fs.readFileSync(ideasOf(p));
    const s = await ok(p, { op: 'card.add', column: 'idea', fields: { title: 'Second', details: '', size: '' } });
    expect(backups(p)).toHaveLength(1);
    expect(fs.readFileSync(path.join(p, s.backup)).equals(was)).toBe(true);
  });

  it('an ideas.md that is a link, a folder, over the limit, a second name or not UTF-8 is not copied; the Idea column says why; the board works', async () => {
    fs.writeFileSync(path.join(outside, 'ideas.md'), '## secret\n');
    const linked = project({ '.codeworks/plan/board.md': SAMPLE_BOARD });
    fs.symlinkSync(path.join(outside, 'ideas.md'), ideasOf(linked));
    const folder = project({ '.codeworks/ideas.md/x': '' });
    const big = project({ '.codeworks/ideas.md': '## Big\n' + 'x'.repeat(MAX_PLAN_BYTES) });
    const hard = project({ '.codeworks/x': '' });
    fs.linkSync(path.join(outside, 'ideas.md'), ideasOf(hard));
    const latin = project({ '.codeworks/ideas.md': Buffer.from([...Buffer.from('## Caf'), 0xe9, 0x0a]) });
    for (const [p, why] of [[linked, /link or a folder/], [folder, /link or a folder/], [big, /over 4 MB/], [hard, /second name/], [latin, /UTF-8/]] as const) {
      const r = await call('GET', `/api/plan?${q({ project: p })}`);
      expect(r.statusCode, p).toBe(200);
      expect(r.json().ideas.error, p).toMatch(why);
      expect(r.json().backup, p).toBeNull();
      expect(backups(p), p).toEqual([]);
    }
    expect((await get(linked)).board.planned).toHaveLength(2);
    expect((await get(latin)).ideas.mine.map((i: { title: string }) => i.title)).toEqual(['Caf�']);
    expect((await get(linked)).ideas).toMatchObject({ exists: true, hash: null, mine: [], suggested: [] });
    // The board still changes; ideas.md is never touched.
    await ok(linked, { op: 'card.add', column: 'planned', fields: { title: 'Works anyway', details: '', size: '' } });
    expect((await change(latin, { op: 'card.add', column: 'idea', fields: { title: 'x', details: '', size: '' } })).statusCode).toBe(400);
    expect((await change(linked, { op: 'card.add', column: 'idea', fields: { title: 'x', details: '', size: '' } })).statusCode).toBe(400);
    expect(fs.readFileSync(path.join(outside, 'ideas.md'), 'utf8')).toBe('## secret\n');
  });
});

describe('changes', () => {
  it('a first card makes board.md from the template; each later change keeps the version it replaced (undo puts it back)', async () => {
    const p = project();
    const s1 = await ok(p, { op: 'card.add', column: 'planned', fields: { title: 'Sign-up form', details: 'Email and password.', size: 'about 2 hours' } });
    expect(s1.undo).toBeUndefined();
    expect(s1.board.planned).toMatchObject([{ title: 'Sign-up form', by: owner(), size: 'about 2 hours', details: 'Email and password.' }]);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toMatch(/^<!--\nThe Plan board for this project/);
    const was = fs.readFileSync(boardOf(p));
    const s2 = await ok(p, { op: 'card.remove', at: at(s1, 'planned', 0) });
    expect(s2.board.planned).toEqual([]);
    expect(s2.undo).toEqual({ file: 'board', version: expect.stringMatching(/^\d{8}T\d{9}Z-[0-9a-f]{8}$/), hash: s2.board.hash });
    expect(fs.existsSync(path.join(p, '.codeworks', 'plan', 'history', `board-${s2.undo.version}.md`))).toBe(true);
    // Not while the board changed since: 409 with the plan as it is now.
    const after = fs.readFileSync(boardOf(p), 'utf8');
    fs.writeFileSync(boardOf(p), after + '\n## Claude added this\n');
    const stale = await call('POST', '/api/plan/undo', { project: p, ...s2.undo });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toMatch(/changed on disk since/);
    expect(stale.json().board.done.map((c: { title: string }) => c.title)).toEqual(['Claude added this']);
    fs.writeFileSync(boardOf(p), after);
    const u = await call('POST', '/api/plan/undo', { project: p, ...s2.undo });
    expect(u.statusCode).toBe(200);
    expect(fs.readFileSync(boardOf(p)).equals(was)).toBe(true);
    expect(u.json().undo.file).toBe('board');
    for (const bad of [{ file: 'board', version: '../x', hash: sha(was) }, { file: 'other', version: s2.undo.version, hash: sha(was) }, { file: 'board', version: s2.undo.version }]) {
      expect((await call('POST', '/api/plan/undo', { project: p, ...bad })).statusCode).toBe(400);
    }
    expect((await call('POST', '/api/plan/undo', { project: p, file: 'requirements', version: '20261030T000000000Z-00000000', hash: sha(was) })).statusCode).toBe(409);
    expect(tmps(p)).toEqual([]);
  });

  it('a change aimed at a card that changed on disk meanwhile: 409 with the plan as it is now; the file untouched', async () => {
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD });
    const s = await get(p);
    const edited = SAMPLE_BOARD.replace('A task can have a due date.', 'A task can have a due date (Claude).');
    fs.writeFileSync(boardOf(p), edited);
    for (const c of [{ op: 'card.remove', at: at(s, 'planned', 0) }, { op: 'card.move', at: at(s, 'planned', 0), to: 'done', index: 0 }, { op: 'card.edit', at: at(s, 'planned', 0), fields: { title: 'x', details: '', size: '' } }]) {
      const r = await change(p, c);
      expect(r.statusCode, c.op).toBe(409);
      expect(r.json().error).toMatch(/changed or moved on disk meanwhile/);
      expect(r.json().board.planned[0].details).toContain('(Claude)');
      expect(fs.readFileSync(boardOf(p), 'utf8')).toBe(edited);
    }
  });

  it('Claude saving the board while a change is written: the change is applied again to the newer text', async () => {
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD });
    const real = fs.writeFileSync;
    let saved = false;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((target: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, opts?: fs.WriteFileOptions) => {
      real(target, data, opts);
      if (typeof target === 'number' && !saved) { saved = true; real(boardOf(p), fs.readFileSync(boardOf(p), 'utf8') + '\n## Claude saved this meanwhile\n'); }
    }) as typeof fs.writeFileSync);
    const s = await ok(p, { op: 'card.add', column: 'planned', fields: { title: 'Added while Claude saved', details: '', size: '' } });
    vi.restoreAllMocks();
    expect(saved).toBe(true);
    expect(titles(s.board.planned)).toContain('Added while Claude saved');
    expect(titles(s.board.done)).toContain('Claude saved this meanwhile');
    expect(tmps(p)).toEqual([]);
  });

  it('bad changes are refused with 400 and write nothing: types, places, limits, unknown ops', async () => {
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD, '.codeworks/plan/requirements.md': SAMPLE_REQS });
    const s = await get(p);
    const bads: Array<Record<string, unknown>> = [
      { op: 'nope' },
      { op: 'card.add', column: 'later', fields: { title: 'x' } },
      { op: 'card.add', column: 'planned', fields: { title: 5 } },
      { op: 'card.add', column: 'planned', fields: { title: 'x'.repeat(201), details: '', size: '' } },
      { op: 'card.add', column: 'planned', fields: { title: 'x', details: 'x'.repeat(20_001), size: '' } },
      { op: 'card.add', column: 'planned', fields: { title: 'x', details: '', size: 'x'.repeat(81) } },
      { op: 'card.add', column: 'planned', fields: { title: 'x', details: '', size: '', milestone: 'x'.repeat(201) } },
      { op: 'card.add', column: 'planned', fields: { title: 'x', details: '', size: '', links: 'src/a.js' } },
      { op: 'card.add', column: 'planned', fields: { title: 'x', details: '', size: '', links: [{ kind: 'url', target: 'x' }] } },
      { op: 'card.add', column: 'planned', fields: { title: 'x', details: '', size: '', links: [{ kind: 'file', target: 'a\nb' }] } },
      { op: 'card.add', column: 'planned', fields: { title: 'x', details: '', size: '', links: [{ kind: 'file', target: 'x'.repeat(501) }] } },
      { op: 'card.add', column: 'planned', fields: { title: 'x', details: '', size: '', links: Array.from({ length: 31 }, (_, i) => ({ kind: 'file', target: `f${i}` })) } },
      { op: 'card.remove', at: { column: 'planned', index: 0 } },
      { op: 'card.remove', at: { column: 'idea', index: 0, key: '0123456789abcdef' } },
      { op: 'card.move', at: at(s, 'planned', 0), to: 'done', index: -1 },
      { op: 'card.move', at: at(s, 'planned', 0), to: 'later', index: 0 },
      { op: 'milestone.add', fields: { title: 'X', due: 'soon', details: '' } },
      { op: 'milestone.move', at: { index: 0, key: s.board.milestones[0].key }, dir: 'sideways' },
      { op: 'milestone.move', at: { index: 0, key: s.board.milestones[0].key }, dir: 'up' },
      { op: 'req.add', fields: { title: 'x', details: '', features: Array.from({ length: 51 }, (_, i) => `F${i}`) } },
      { op: 'req.add', fields: { title: 'x', details: '', features: [1] } },
      { op: 'idea.keep', at: at(s, 'planned', 0) },
    ];
    for (const c of bads) expect((await change(p, c)).statusCode, JSON.stringify(c).slice(0, 120)).toBe(400);
    expect((await call('POST', '/api/plan/change', { project: p })).statusCode).toBe(400);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toBe(SAMPLE_BOARD);
    expect(fs.readFileSync(reqsOf(p), 'utf8')).toBe(SAMPLE_REQS);
    expect(fs.existsSync(path.join(p, '.codeworks', 'plan', 'history'))).toBe(false);
    expect((await change(p, { op: 'card.add', column: 'planned', fields: { title: 'Huge', details: 'x'.repeat(4 * MAX_PLAN_BYTES + 1), size: '' } })).statusCode).toBe(413);
  });

  it('a renamed card renames the requirements\' feature lines too (and says so)', async () => {
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD, '.codeworks/plan/requirements.md': SAMPLE_REQS });
    const s = await get(p);
    const c = s.board.building[0];
    const r = await ok(p, { op: 'card.edit', at: at(s, 'building', 0), fields: { title: 'Sign in with email', details: c.details, size: c.size, milestone: c.milestone, links: c.links } });
    expect(r.note).toBe('Renamed the feature in 2 requirements too.');
    expect(r.undo.file).toBe('board');
    expect(r.board.building[0].requirements).toEqual(['R4', 'R5']);
    expect(r.requirements.items[3]).toMatchObject({ status: 'not met', features: ['Sign in with email'], missing: [] });
    expect(fs.readFileSync(reqsOf(p), 'utf8')).toBe(SAMPLE_REQS.replace(/- Feature: Sign in\n/g, '- Feature: Sign in with email\n'));
  });

  it('a title another card or idea keeps: the feature links stay, and the note says why', async () => {
    const reqs = '# Requirements\n\n## R1. A\n- Feature: Twin\n';
    // Two cards of one title.
    const p = project({ '.codeworks/plan/board.md': '# Planned\n\n## Twin\n\n## Twin\n', '.codeworks/plan/requirements.md': reqs });
    const s = await get(p);
    const r = await ok(p, { op: 'card.edit', at: at(s, 'planned', 0), fields: { title: 'Other', details: '', size: '' } });
    expect(r.note).toBe('The feature links in 1 requirement were left as they are: another card or idea is still called "Twin".');
    expect(fs.readFileSync(reqsOf(p), 'utf8')).toBe(reqs);
    expect(r.requirements.items[0].missing).toEqual([]);
    expect(r.board.planned[1].requirements).toEqual(['R1']);
    // An idea and a card, renaming the idea.
    const p2 = project({ '.codeworks/ideas.md': '## Twin\n', '.codeworks/plan/board.md': '# Planned\n\n## Twin\n', '.codeworks/plan/requirements.md': reqs });
    const s2 = await get(p2);
    const r2 = await ok(p2, { op: 'card.edit', at: at(s2, 'idea', 0), fields: { title: 'Other', details: '', size: '' } });
    expect(r2.note).toMatch(/left as they are/);
    expect(fs.readFileSync(reqsOf(p2), 'utf8')).toBe(reqs);
    // Nothing else of that title: they follow, and a change of case alone follows too.
    const p3 = project({ '.codeworks/plan/board.md': '# Planned\n\n## Twin\n', '.codeworks/plan/requirements.md': reqs });
    const s3 = await get(p3);
    const r3 = await ok(p3, { op: 'card.edit', at: at(s3, 'planned', 0), fields: { title: 'TWIN', details: '', size: '' } });
    expect(r3.note).toBe('Renamed the feature in 1 requirement too.');
    expect(r3.requirements.items[0].features).toEqual(['TWIN']);
  });

  it('a renamed milestone renames its cards in the same write; a removed one leaves them in place without it', async () => {
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD });
    const s = await get(p);
    const m = s.board.milestones[1];
    const r = await ok(p, { op: 'milestone.edit', at: { index: 1, key: m.key }, fields: { title: 'Sharing (v2)', due: m.due, details: m.details } });
    expect(r.note).toBe('Renamed the milestone on 3 cards too.');
    expect([...r.board.planned, ...r.board.building].map((c: { milestone: string }) => c.milestone)).toEqual(['Sharing (v2)', 'Sharing (v2)', 'Sharing (v2)']);
    expect(fs.readdirSync(path.join(p, '.codeworks', 'plan', 'history'))).toHaveLength(1);
    const g = await ok(p, { op: 'milestone.remove', at: { index: 0, key: r.board.milestones[0].key } });
    expect(g.note).toBe('Took the milestone off 3 cards; they keep their places.');
    expect(g.board.done.map((c: { title: string; milestone: string | null }) => [c.title, c.milestone])).toEqual([['Add and delete tasks', null], ['Keep tasks after a reload', null], ['Tick tasks off', null]]);
  });

  it('a requirement edited in its words loses its status line (and says so); features only, it keeps it', async () => {
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD, '.codeworks/plan/requirements.md': SAMPLE_REQS });
    const s = await get(p);
    const r0 = s.requirements.items[0];
    const f = await ok(p, { op: 'req.edit', at: { index: 0, key: r0.key }, fields: { title: r0.title, details: r0.details, features: [...r0.features, 'Tick tasks off'] } });
    expect(f.note).toBeUndefined();
    expect(f.requirements.items[0].status).toBe('met');
    expect(f.board.done[2].requirements).toEqual(['R1', 'R3']);
    const r1 = f.requirements.items[0];
    const w = await ok(p, { op: 'req.edit', at: { index: 0, key: r1.key }, fields: { title: r1.title + ' quickly', details: r1.details, features: r1.features } });
    expect(w.note).toMatch(/status line was taken off/);
    expect(w.requirements.items[0]).toMatchObject({ status: null, checked: null, reason: '' });
    const a = await ok(p, { op: 'req.add', fields: { title: 'Works offline', details: '', features: ['No such card'] } });
    expect(a.requirements.items[5]).toMatchObject({ id: 'R6', missing: ['No such card'] });
    expect(a.undo.file).toBe('requirements');
  });

  it(`only the newest ${KEEP_VERSIONS} versions of each file stay; other files there are left alone`, async () => {
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD, '.codeworks/plan/requirements.md': SAMPLE_REQS, '.codeworks/plan/history/notes.md': 'mine' });
    for (let i = 0; i < KEEP_VERSIONS + 3; i++) await ok(p, { op: 'card.add', column: 'planned', fields: { title: `Filler ${i}`, details: '', size: '' } });
    await ok(p, { op: 'req.add', fields: { title: 'One more', details: '', features: [] } });
    const names = fs.readdirSync(path.join(p, '.codeworks', 'plan', 'history'));
    expect(names.filter((f) => f.startsWith('board-'))).toHaveLength(KEEP_VERSIONS);
    expect(names.filter((f) => f.startsWith('requirements-'))).toHaveLength(1);
    expect(names).toContain('notes.md');
  });
});

describe('a file that can\'t be read', () => {
  const LINKED = (name: string) => { const f = path.join(outside, `${name}-${++n}.md`); fs.writeFileSync(f, '# Planned\n\n## Secret\n'); return f; };
  const bigBoard = '# Planned\n\n## Big\n\n' + 'x'.repeat(MAX_PLAN_BYTES + 10);
  const bigReqs = '# Requirements\n\n## R1. Big\n\n' + 'x'.repeat(MAX_PLAN_BYTES + 10);

  it('an oversized or linked board.md or requirements.md: the read says why in `error`, and everything else still shows', async () => {
    const big = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': bigBoard, '.codeworks/plan/requirements.md': SAMPLE_REQS });
    const s = await get(big);
    expect(s.board).toMatchObject({ exists: true, hash: null, planned: [], error: expect.stringMatching(/not readable here \(over 4 MB, or a linked file\)/) });
    expect(titles(s.ideas.mine)).toEqual(['Drag and drop tasks', 'Dark mode']);
    expect(s.requirements.items).toHaveLength(5);
    expect(s.requirements.error).toBeUndefined();
    const linked = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': SAMPLE_BOARD });
    fs.symlinkSync(LINKED('reqs'), reqsOf(linked));
    const l = await get(linked);
    expect(l.requirements).toMatchObject({ exists: true, hash: null, items: [], error: expect.stringMatching(/link or a folder/) });
    expect(l.board.planned).toHaveLength(2);
    expect(l.board.error).toBeUndefined();
    // The hash check doesn't fail on one either, and sees the file put right.
    const h = async (p: string) => (await call('GET', `/api/plan?${q({ project: p, hashOnly: '1' })}`)).json().hash;
    expect(await h(linked)).toBe(l.hash);
    fs.rmSync(reqsOf(linked));
    fs.writeFileSync(reqsOf(linked), SAMPLE_REQS);
    expect(await h(linked)).not.toBe(l.hash);
  });

  it('a change of another file is written and answered, never an error after it was saved', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': SAMPLE_BOARD, '.codeworks/plan/requirements.md': bigReqs });
    const s = await ok(p, { op: 'card.add', column: 'planned', fields: { title: 'Saved and answered', details: '', size: '' } });
    expect(titles(s.board.planned)).toContain('Saved and answered');
    expect(s.requirements.error).toMatch(/over 4 MB/);
    // A change of the file itself is refused before anything is written.
    expect((await change(p, { op: 'req.add', fields: { title: 'x', details: '', features: [] } })).statusCode).toBe(413);
    expect(fs.readFileSync(reqsOf(p), 'utf8')).toBe(bigReqs);
  });

  it('a board that isn\'t UTF-8 shows what it can and says so', async () => {
    const p = project({ '.codeworks/plan/board.md': Buffer.from([...Buffer.from('# Planned\n\n## Caf'), 0xe9, 0x0a]) });
    const s = await get(p);
    expect(s.board.planned).toHaveLength(1);
    expect(s.board.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(s.board.error).toMatch(/isn't plain UTF-8 text/);
  });

  it('a rename is saved, and answered as saved, when the feature links can\'t follow: requirements.md not UTF-8, or over the limit', async () => {
    for (const body of [Buffer.from([...Buffer.from('# Requirements\n\n## R1. Caf'), 0xe9, 0x0a, ...Buffer.from('- Feature: Sign in\n')]), bigReqs]) {
      const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD, '.codeworks/plan/requirements.md': body });
      const s = await get(p);
      const c = s.board.building[0];
      const r = await ok(p, { op: 'card.edit', at: at(s, 'building', 0), fields: { title: 'Sign in again', details: c.details, size: c.size } });
      expect(r.board.building[0].title).toBe('Sign in again');
      expect(r.undo.file).toBe('board');
      expect(r.note).toMatch(/^The new title was saved, but the feature links to it in requirements.md weren't changed: /);
    }
  });
});

describe('the files', () => {
  it('a list of full write-ups, past the old 1 MB, shows in the Idea column and an idea moves to the board and back with its text', async () => {
    const write = (n: number) => `- **What it is:** idea ${n}. ${'Plain words in short sentences. '.repeat(380)}\n`;
    const list = Array.from({ length: 300 }, (_, i) => `## Safety · ${i + 1}. Idea ${i + 1}\n_Added 2026-10-31 by the owner · about 2-5 hours (Claude)_\n\n${write(i + 1)}`).join('\n');
    const size = Buffer.byteLength(list);
    expect(size).toBeGreaterThan(3 * 1024 * 1024);
    expect(size).toBeLessThan(MAX_PLAN_BYTES);
    const p = project({ '.codeworks/ideas.md': `# Future ideas\n\n${list}` });
    const s = await get(p);
    expect(s.ideas.error).toBeUndefined();
    expect(s.ideas.mine).toHaveLength(300);
    const idea = s.ideas.mine[150];
    expect(idea.details).toContain('idea 151.');
    const after = await ok(p, { op: 'card.move', at: at(s, 'idea', 150), to: 'planned', index: 0 });
    expect(after.ideas.mine).toHaveLength(299);
    expect(after.board.planned[0].details).toBe(idea.details);
    const back = await ok(p, { op: 'card.move', at: at(after, 'planned', 0), to: 'idea', index: 150 });
    expect(back.ideas.mine).toHaveLength(300);
    expect(back.ideas.mine[150].details).toBe(idea.details);
  });

  it("a board that isn't UTF-8 is shown but never changed; a change that would pass the limit is refused", async () => {
    const bytes = Buffer.from([...Buffer.from('# Planned\n\n## Caf'), 0xe9, 0x0a]);
    const p = project({ '.codeworks/plan/board.md': bytes });
    expect((await get(p)).board.planned).toHaveLength(1);
    expect((await change(p, { op: 'card.add', column: 'planned', fields: { title: 'x', details: '', size: '' } })).statusCode).toBe(400);
    expect(fs.readFileSync(boardOf(p)).equals(bytes)).toBe(true);
    const nearly = `# Planned\n\n## Big\n\n${'x'.repeat(MAX_PLAN_BYTES - 40)}\n`;
    const p2 = project({ '.codeworks/plan/board.md': nearly });
    expect((await change(p2, { op: 'card.add', column: 'planned', fields: { title: 'One too many', details: 'y'.repeat(200), size: '' } })).statusCode).toBe(413);
    expect(fs.readFileSync(boardOf(p2), 'utf8')).toBe(nearly);
    expect(tmps(p2)).toEqual([]);
  });

  it('a change keeps .codeworks and the plan folders private, and the file its permissions', async () => {
    const umask = process.umask(0o022); // not the server's 077 (config.ts), which would make new folders private by itself
    try {
      const modeOf = (rel: string, p: string) => fs.lstatSync(path.join(p, rel)).mode & 0o7777;
      const p = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': SAMPLE_BOARD });
      fs.chmodSync(path.join(p, '.codeworks'), 0o755);
      fs.chmodSync(path.join(p, '.codeworks', 'plan'), 0o755);
      fs.chmodSync(boardOf(p), 0o640);
      await ok(p, { op: 'card.add', column: 'planned', fields: { title: 'Private', details: '', size: '' } });
      for (const rel of ['.codeworks', '.codeworks/plan', '.codeworks/plan/history']) expect(modeOf(rel, p), rel).toBe(0o700);
      expect(modeOf('.codeworks/plan/board.md', p)).toBe(0o640);
      await get(p);
      expect(modeOf('.codeworks/plan/backups', p)).toBe(0o700);
    } finally { process.umask(umask); }
  });

  it('a history or backups folder that is a link: nothing is written where it points', async () => {
    const elsewhere = fs.mkdtempSync(path.join(outside, 'hist-'));
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD });
    fs.symlinkSync(elsewhere, path.join(p, '.codeworks', 'plan', 'history'));
    expect((await change(p, { op: 'card.add', column: 'planned', fields: { title: 'x', details: '', size: '' } })).statusCode).toBe(400);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toBe(SAMPLE_BOARD);
    const p2 = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': SAMPLE_BOARD });
    fs.symlinkSync(elsewhere, path.join(p2, '.codeworks', 'plan', 'backups'));
    const s = await get(p2); // the board still opens, without a backup
    expect(s.backup).toBeNull();
    // A move that changes ideas.md is refused rather than made without its backup.
    expect((await change(p2, { op: 'card.move', at: at(s, 'idea', 0), to: 'planned', index: 0 })).statusCode).toBe(400);
    expect(fs.readFileSync(ideasOf(p2), 'utf8')).toBe(IDEAS);
    expect(fs.readFileSync(boardOf(p2), 'utf8')).toBe(SAMPLE_BOARD);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });
});

describe('the Idea column', () => {
  it('ideas are added, edited, moved, kept and dropped in ideas.md, and undone through ideas-history', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS });
    let s = await ok(p, { op: 'card.add', column: 'idea', fields: { title: 'Print the list', details: '', size: 'small', milestone: 'ignored' } });
    expect(titles(s.ideas.mine)).toEqual(['Drag and drop tasks', 'Dark mode', 'Print the list']);
    expect(s.undo.file).toBe('ideas');
    expect(fs.existsSync(path.join(p, '.codeworks', 'ideas-history', `${s.undo.version}.md`))).toBe(true);
    s = await ok(p, { op: 'card.move', at: at(s, 'idea', 2), to: 'idea', index: 0 });
    expect(titles(s.ideas.mine)).toEqual(['Print the list', 'Drag and drop tasks', 'Dark mode']);
    s = await ok(p, { op: 'card.edit', at: at(s, 'idea', 0), fields: { title: 'Print the list nicely', details: 'On paper.', size: 'small' } });
    expect(s.ideas.mine[0]).toMatchObject({ title: 'Print the list nicely', details: 'On paper.' });
    // A suggestion dragged into the owner's list is kept, at the place it was dropped.
    s = await ok(p, { op: 'card.move', at: sugAt(s, 0), to: 'idea', index: 1 });
    expect(titles(s.ideas.mine)).toEqual(['Print the list nicely', 'Keyboard shortcuts', 'Drag and drop tasks', 'Dark mode']);
    expect(s.ideas.mine[1].note).toMatch(/^Suggested 2026-10-30 by Claude, kept \d{4}-\d{2}-\d{2} · small$/);
    fs.appendFileSync(ideasOf(p), '\n## Another\n_Suggested 2026-10-30 by Claude_\n');
    s = await get(p);
    expect((await change(p, { op: 'idea.keep', at: at(s, 'idea', 0) })).statusCode).toBe(400);
    s = await ok(p, { op: 'idea.drop', at: sugAt(s, 0) });
    expect(s.ideas.suggested).toEqual([]);
    const removed = await ok(p, { op: 'card.remove', at: at(s, 'idea', 3) });
    expect(titles(removed.ideas.mine)).not.toContain('Dark mode');
    // Undo through the plan's route puts ideas.md back, as /api/ideas/undo would.
    const u = await call('POST', '/api/plan/undo', { project: p, ...removed.undo });
    expect(u.statusCode).toBe(200);
    expect(titles(u.json().ideas.mine)).toContain('Dark mode');
    // And the Future ideas window's own undo can undo that.
    const u2 = await call('POST', '/api/ideas/undo', { project: p, version: u.json().undo.version, hash: u.json().undo.hash });
    expect(u2.statusCode).toBe(200);
    expect(titles(u2.json().mine)).not.toContain('Dark mode');
  });

  it('Plan: an idea moves onto the board verbatim; Unplan: back to its place, the exact idea text again', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': SAMPLE_BOARD });
    let s = await get(p);
    const original = fs.readFileSync(ideasOf(p), 'utf8');
    s = await ok(p, { op: 'card.move', at: at(s, 'idea', 0), to: 'planned', index: 0 });
    expect(s.undo).toBeUndefined();
    expect(titles(s.ideas.mine)).toEqual(['Dark mode']);
    expect(s.board.planned[0]).toMatchObject({ title: 'Drag and drop tasks', note: 'Added 2026-10-29 by Sam · about 2 hours', details: 'Reorder tasks by dragging.', milestone: null });
    expect(fs.readFileSync(boardOf(p), 'utf8')).toContain('# Planned\n\n## Drag and drop tasks\n_Added 2026-10-29 by Sam · about 2 hours_\n\nReorder tasks by dragging.\n\n## Due dates');
    // Given a milestone on the board, moved to Building, then back to the Idea column at its old place.
    const c = s.board.planned[0];
    s = await ok(p, { op: 'card.edit', at: at(s, 'planned', 0), fields: { title: c.title, details: c.details, size: c.size, milestone: 'Sharing' } });
    expect(s.board.planned[0].note).toBe('Added 2026-10-29 by Sam · about 2 hours · Milestone: Sharing');
    s = await ok(p, { op: 'card.move', at: at(s, 'planned', 0), to: 'building', index: 1 });
    s = await ok(p, { op: 'card.move', at: at(s, 'building', 1), to: 'idea', index: 0 });
    expect(titles(s.board.building)).toEqual(['Sign in']);
    expect(fs.readFileSync(ideasOf(p), 'utf8')).toBe(original);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toBe(SAMPLE_BOARD);
    // An unkept suggestion goes back among Claude's suggestions.
    s = await ok(p, { op: 'card.move', at: sugAt(s, 0), to: 'done', index: 0 });
    expect(s.ideas.suggested).toEqual([]);
    s = await ok(p, { op: 'card.move', at: at(s, 'done', 0), to: 'idea', index: 0 });
    expect(titles(s.ideas.suggested)).toEqual(['Keyboard shortcuts']);
    expect(fs.readFileSync(ideasOf(p), 'utf8')).toBe(original);
  });

  it('a Plan move makes the ideas backup first when there is none yet', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS });
    const s = (await call('GET', `/api/plan?${q({ project: p, hashOnly: '1' })}`)).json();
    expect(s.hash).toMatch(/^[0-9a-f]{40}$/);
    expect(backups(p)).toEqual([]); // the hash check makes no backup
    const ideas = readIdeas(IDEAS);
    const r = await ok(p, { op: 'card.move', at: { column: 'idea', group: 'mine', index: 1, key: ideas.mine[1].key }, to: 'planned', index: 0 });
    expect(backups(p)).toHaveLength(1);
    expect(fs.readFileSync(path.join(p, r.backup), 'utf8')).toBe(IDEAS);
  });

  it('Plan: when taking the idea out is refused (it changed meanwhile), the board is put back byte for byte; 409', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': SAMPLE_BOARD });
    const s = await get(p);
    const changed = IDEAS.replace('Reorder tasks by dragging.', 'Reorder tasks by dragging (Claude edited this).');
    const real = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation(((a: fs.PathLike, b: fs.PathLike) => {
      real(a, b);
      if (String(b) === boardOf(p) && fs.readFileSync(ideasOf(p), 'utf8') === IDEAS) fs.writeFileSync(ideasOf(p), changed);
    }) as typeof fs.renameSync);
    const r = await change(p, { op: 'card.move', at: at(s, 'idea', 0), to: 'planned', index: 0 });
    vi.restoreAllMocks();
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/changed or moved on disk meanwhile/);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toBe(SAMPLE_BOARD);
    expect(fs.readFileSync(ideasOf(p), 'utf8')).toBe(changed);
    expect(titles(r.json().board.planned)).toEqual(['Due dates and reminders', 'Shared lists']);
    expect(titles(r.json().ideas.mine)).toEqual(['Drag and drop tasks', 'Dark mode']);
    // With no board.md before, the card is taken off again by its key.
    const p2 = project({ '.codeworks/ideas.md': IDEAS });
    const s2 = await get(p2);
    vi.spyOn(fs, 'renameSync').mockImplementation(((a: fs.PathLike, b: fs.PathLike) => {
      real(a, b);
      if (String(b) === boardOf(p2) && fs.readFileSync(ideasOf(p2), 'utf8') === IDEAS) fs.writeFileSync(ideasOf(p2), changed);
    }) as typeof fs.renameSync);
    const r2 = await change(p2, { op: 'card.move', at: at(s2, 'idea', 0), to: 'planned', index: 0 });
    vi.restoreAllMocks();
    expect(r2.statusCode).toBe(409);
    expect(r2.json().board.planned).toEqual([]);
    expect(tmps(p)).toEqual([]);
  });

  it('a suggestion with its note written plainly goes to the board and back to Claude\'s suggestions, not the owner\'s list', async () => {
    const ideas = "# Future ideas\n\n## Mine\n\n# Claude's suggestions\n\n## Offline\nSuggested 2026-10-14 by Claude · small\n\nWorks offline.\n";
    const p = project({ '.codeworks/ideas.md': ideas });
    let s = await get(p);
    s = await ok(p, { op: 'card.move', at: sugAt(s, 0), to: 'planned', index: 0 });
    expect(s.board.planned[0]).toMatchObject({ by: 'Claude', size: 'small', details: 'Works offline.' });
    s = await ok(p, { op: 'card.move', at: at(s, 'planned', 0), to: 'idea', index: 0 });
    expect([titles(s.ideas.mine), titles(s.ideas.suggested)]).toEqual([['Mine'], ['Offline']]);
    expect(fs.readFileSync(ideasOf(p), 'utf8')).toBe(ideas);
  });

  it('when the first write can\'t be taken back either, the 409 says what moved is in both files', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': SAMPLE_BOARD });
    const s = await get(p);
    const changed = IDEAS.replace('Reorder tasks by dragging.', 'Reorder tasks by dragging (Claude).');
    const real = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation(((a: fs.PathLike, b: fs.PathLike) => {
      real(a, b);
      if (String(b) !== boardOf(p) || fs.readFileSync(ideasOf(p), 'utf8') !== IDEAS) return;
      fs.writeFileSync(ideasOf(p), changed); // the idea changed, so taking it out is refused...
      fs.appendFileSync(boardOf(p), Buffer.from([0xe9, 0x0a])); // ...and the board can't be changed back
    }) as typeof fs.renameSync);
    const r = await change(p, { op: 'card.move', at: at(s, 'idea', 0), to: 'planned', index: 0 });
    vi.restoreAllMocks();
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/^Moving "Drag and drop tasks" stopped part way \(.*\) and its card could not be taken back off the board, so it is both an idea and a card now\. Remove one of the two\.$/);
    expect(r.json().note).toBe(r.json().error);
    expect(titles(r.json().ideas.mine)).toContain('Drag and drop tasks');
    expect(titles(r.json().board.planned)).toContain('Drag and drop tasks');
    // A plain stale move says nothing of the kind.
    fs.writeFileSync(ideasOf(p), IDEAS);
    const stale = await change(p, { op: 'card.remove', at: { column: 'idea', group: 'mine', index: 9, key: '0123456789abcdef' } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().note).toBeUndefined();
  });

  it('Unplan: when taking the card off is refused (it changed meanwhile), ideas.md is put back byte for byte; 409', async () => {
    const p = project({ '.codeworks/ideas.md': IDEAS, '.codeworks/plan/board.md': SAMPLE_BOARD });
    const s = await get(p);
    const changed = SAMPLE_BOARD.replace('A task can have a due date.', 'A task can have a due date (Claude).');
    const real = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementation(((a: fs.PathLike, b: fs.PathLike) => {
      real(a, b);
      if (String(b) === ideasOf(p) && fs.readFileSync(boardOf(p), 'utf8') === SAMPLE_BOARD) fs.writeFileSync(boardOf(p), changed);
    }) as typeof fs.renameSync);
    const r = await change(p, { op: 'card.move', at: at(s, 'planned', 0), to: 'idea', index: 0 });
    vi.restoreAllMocks();
    expect(r.statusCode).toBe(409);
    expect(fs.readFileSync(ideasOf(p), 'utf8')).toBe(IDEAS);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toBe(changed);
    expect(titles(r.json().ideas.mine)).toEqual(['Drag and drop tasks', 'Dark mode']);
  });
});

describe('moved to the board and back, byte for byte', () => {
  /** Every shape an idea comes in: its lines, heading first (what goes between ideas is one blank line). */
  const SHAPES: Record<string, string[]> = {
    'note, blank, details': ['_Added 2026-10-29 by Sam · about 2 hours_', '', 'Details.', 'More details.'],
    'note, details right under it': ['_Added 2026-10-29 by Sam_', 'Details.'],
    'blank line above the note': ['', '_Added 2026-10-29 by Sam · small_', '', 'Details.'],
    'two blank lines above and below': ['', '', '_Added 2026-10-29 by Sam_', '', '', 'Details.'],
    'unwrapped note': ['Added 2026-10-29 by Sam · small', '', 'Details.'],
    'unwrapped note, trailing spaces': ['Added 2026-10-29 by Sam   ', 'Details.'],
    'starred note': ['*Added by Claude on 2026-10-12*', '', 'Details.'],
    'size-only note': ['Size: about an hour', '', 'Details.'],
    'kept suggestion': ['_Suggested 2026-10-01 by Claude, kept 2026-10-02 · small_', '', 'Details.'],
    'no note, details right under': ['Details right under the heading.'],
    'no note, blank, details': ['', 'Details after a blank line.'],
    'no note, two blanks': ['', '', 'Details.'],
    'details start with a list': ['_Added 2026-10-29 by Sam_', '- one', '- two', '', 'After the list.'],
    'list with no note': ['- one', '- two'],
    'first line in _ _, not a note': ['_This one is urgent, see Mike_', '', 'Details.'],
    'bold first line': ['', '**Why:** because **reasons**'],
    'code block with a heading in it': ['_Added 2026-10-29 by Sam_', '', '```', '## not a heading', '```'],
    'a kept-from-heading line': ['\\# not a heading', 'x'],
    'links in the text': ['_Added 2026-10-29 by Sam_', '- File: src/a.js', '', 'Details.'],
    'Milestone later on': ['_Added 2026-10-29 by Sam_', 'Milestone: Q3, in the details'],
    'heading only': [],
  };
  const SUGGESTED: Record<string, string[]> = {
    'wrapped suggestion': ['_Suggested 2026-10-30 by Claude · small_', '', 'Details.'],
    'unwrapped suggestion': ['Suggested 2026-10-30 by Claude', '', 'Details.'],
  };
  const EOLS = { LF: '\n', CRLF: '\r\n', 'bare CR': '\r' } as const;

  interface Opts { eol: string; bom?: boolean; noFinal?: boolean; idea?: (line: number, text: string) => string }
  /** An ideas.md of these ideas, one blank line between them, with the line endings asked for. */
  const fileOf = (ideas: Array<[string, string[]]>, sugg: Array<[string, string[]]>, o: Opts) => {
    const out: string[] = ['# Future ideas', ''];
    for (const [t, l] of ideas) out.push(`## ${t}`, ...l, '');
    out.push("# Claude's suggestions", '');
    sugg.forEach(([t, l], i) => out.push(`## ${t}`, ...l, ...(i < sugg.length - 1 ? [''] : [])));
    const eols = out.map((t, i) => (o.idea && t ? o.idea(i, t) : o.eol));
    // "\r" then "\n" on disk is one CR LF ending, not a line and a blank one: that file would have no blank line there.
    eols.forEach((e, i) => { if (e === '\n' && !out[i] && eols[i - 1] === '\r') eols[i] = '\r'; });
    if (o.noFinal) eols[eols.length - 1] = '';
    return (o.bom ? '\uFEFF' : '') + out.map((t, i) => t + eols[i]).join('');
  };
  /** Plan it, maybe give it a milestone, Unplan it to the same place; ideas.md must then be what it was. */
  const trip = async (p: string, bytes: string, group: 'mine' | 'suggested', index: number, milestone: boolean, label: string) => {
    fs.writeFileSync(ideasOf(p), bytes);
    let s = await get(p);
    const title = s.ideas[group][index].title;
    s = await ok(p, { op: 'card.move', at: { column: 'idea', group, index, key: s.ideas[group][index].key }, to: 'planned', index: 0 });
    expect(titles(s.board.planned)[0], label).toBe(title);
    expect(titles(s.ideas[group]), label).not.toContain(title);
    if (milestone) {
      const c = s.board.planned[0];
      s = await ok(p, { op: 'card.edit', at: at(s, 'planned', 0), fields: { title: c.title, details: c.details, size: c.size ?? '', milestone: 'Q3', links: c.links } });
      expect(s.board.planned[0].milestone, label).toBe('Q3');
    }
    await ok(p, { op: 'card.move', at: at(s, 'planned', 0), to: 'idea', index });
    expect(JSON.stringify(fs.readFileSync(ideasOf(p), 'utf8')), label).toBe(JSON.stringify(bytes));
  };
  const entries = Object.entries(SHAPES).map(([t, l]): [string, string[]] => [t.replace(/[^a-z ]/gi, ''), l]);
  const sugg = Object.entries(SUGGESTED);

  for (const [name, eol] of Object.entries(EOLS)) {
    for (const extra of [{}, { bom: true }, { noFinal: true }, { bom: true, noFinal: true }]) {
      const label = `${name}${'bom' in extra ? ', BOM' : ''}${'noFinal' in extra ? ', no final newline' : ''}`;
      it(`${label}: every shape, with and without a milestone on the way`, async () => {
        const bytes = fileOf(entries, sugg, { eol, ...extra });
        const p = project({ '.codeworks/ideas.md': bytes, '.codeworks/plan/board.md': SAMPLE_BOARD });
        for (let i = 0; i < entries.length; i++) {
          for (const m of [false, true]) await trip(p, bytes, 'mine', i, m, `${label}: ${entries[i][0]}${m ? ', milestone' : ''}`);
        }
        for (let i = 0; i < sugg.length; i++) {
          for (const m of [false, true]) await trip(p, bytes, 'suggested', i, m, `${label}: ${sugg[i][0]}${m ? ', milestone' : ''}`);
        }
      });
    }
  }

  it('the last idea of a file with nothing after it, and the only idea in a list', async () => {
    for (const eol of Object.values(EOLS)) {
      for (const noFinal of [false, true]) {
        const end = noFinal ? '' : eol;
        const p = project({ '.codeworks/ideas.md': 'x' });
        await trip(p, ['## A', 'a', '', '## B', 'b'].join(eol) + end, 'mine', 1, true, `last, ${JSON.stringify(eol)}, ${noFinal}`);
        await trip(p, ['# Future ideas', '', '## Only', 'o'].join(eol) + end, 'mine', 0, true, `only, ${JSON.stringify(eol)}, ${noFinal}`);
      }
    }
  });

  it('mixed line endings: an idea keeps its own, in a file that mostly uses others, whichever way round', async () => {
    const list: Array<[string, string[]]> = [['Before', ['_Added 2026-10-29 by Sam_', '', 'Details.']], ['Moved', ['_Added 2026-10-29 by Sam_', '', 'Line one.', 'Line two.']], ['After', ['Details.']]];
    const heading = (t: string) => t === '## Moved';
    for (const [usual, own] of [['\n', '\r\n'], ['\r\n', '\n'], ['\n', '\r'], ['\r', '\n'], ['\r\n', '\r'], ['\r', '\r\n']]) {
      // Every line of the idea in its own ending; everything else in the file's.
      let inMoved = false;
      const whole = fileOf(list, sugg, { eol: usual, idea: (_i, t) => { if (t.startsWith('## ')) inMoved = heading(t); return inMoved ? own : usual; } });
      inMoved = false;
      // Only some lines of it: a file edited on two machines.
      let k = 0;
      const some = fileOf(list, sugg, { eol: usual, idea: (_i, t) => { if (t.startsWith('## ')) { inMoved = heading(t); k = 0; } return inMoved && k++ % 2 ? own : usual; } });
      for (const bytes of [whole, some]) {
        const p = project({ '.codeworks/ideas.md': bytes });
        for (const m of [false, true]) await trip(p, bytes, 'mine', 1, m, `usual ${JSON.stringify(usual)}, own ${JSON.stringify(own)}${m ? ', milestone' : ''}`);
      }
    }
  });

  it('a seeded fuzz over the shapes: any order, any place, any endings, board or no board', async () => {
    // mulberry32: the same run every time, and a failure says which seed.
    const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const eols = Object.values(EOLS);
    const names = Object.keys(SHAPES);
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed);
      const pick = <T>(l: readonly T[]) => l[Math.floor(r() * l.length)];
      const ideas = Array.from({ length: 1 + Math.floor(r() * 5) }, (_, i): [string, string[]] => [`Idea ${i}`, SHAPES[pick(names)]]);
      const suggs = Array.from({ length: Math.floor(r() * 3) }, (_, i): [string, string[]] => [`Suggestion ${i}`, pick(Object.values(SUGGESTED))]);
      const eol = pick(eols);
      const own = r() < 0.3 ? pick(eols) : null;
      const index = Math.floor(r() * ideas.length);
      let cur = -1;
      const bytes = fileOf(ideas, suggs, { eol, bom: r() < 0.3, noFinal: r() < 0.3, idea: (_i, t) => { if (t.startsWith("# Claude's")) cur = -1000; if (/^## Idea \d/.test(t)) cur += 1; return own && cur === index && r() < 0.7 ? own : eol; } });
      const p = project({ '.codeworks/ideas.md': bytes, ...(r() < 0.5 ? { '.codeworks/plan/board.md': SAMPLE_BOARD } : {}) });
      await trip(p, bytes, 'mine', index, r() < 0.5, `seed ${seed}`);
      if (suggs.length) await trip(p, bytes, 'suggested', Math.floor(r() * suggs.length), r() < 0.5, `seed ${seed}, suggestion`);
    }
  }, 120_000);

  it('the blank lines after an idea go with it and come back as one: the idea\'s own text is still exact', async () => {
    const section = '## B\n_Added 2026-10-29 by Sam_\n\nDetails.\n';
    for (const bytes of [
      `# Future ideas\n\n## A\n\n\n\n${section}\n\n\n## C\n`, // a wider gap
      `# Future ideas\n\n## A\n\r\n${section}\r\n## C\n`, // a blank line ending unlike the line before it
      `# Future ideas\n\n## A\n\n${section}\n\n`, // blank lines at the end of the file
    ]) {
      const p = project({ '.codeworks/ideas.md': bytes });
      let s = await get(p);
      s = await ok(p, { op: 'card.move', at: at(s, 'idea', 1), to: 'planned', index: 0 });
      await ok(p, { op: 'card.move', at: at(s, 'planned', 0), to: 'idea', index: 1 });
      const back = (await get(p)).ideas.mine;
      expect(fs.readFileSync(ideasOf(p), 'utf8'), JSON.stringify(bytes)).toContain(section);
      expect(titles(back).slice(0, 2)).toEqual(['A', 'B']);
      expect(back[1]).toMatchObject({ note: 'Added 2026-10-29 by Sam', details: 'Details.' });
    }
  });

  it('an idea whose first line would read as the card\'s milestone stays put: 400 naming the line, nothing written', async () => {
    const ideas = '# Future ideas\n\n## Launch\nMilestone: Q3 launch\n\nMore.\n';
    const p = project({ '.codeworks/ideas.md': ideas, '.codeworks/plan/board.md': SAMPLE_BOARD });
    const s = await get(p);
    const r = await change(p, { op: 'card.move', at: at(s, 'idea', 0), to: 'planned', index: 0 });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('"Launch" can\'t move to the board as it is: its line "Milestone: Q3 launch" would read as the card\'s milestone, and that text would be lost when the card moves back. Reword that line, then move it.');
    expect(fs.readFileSync(ideasOf(p), 'utf8')).toBe(ideas);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toBe(SAMPLE_BOARD);
    expect(fs.existsSync(path.join(p, '.codeworks', 'plan', 'history'))).toBe(false);
  });
});

describe('load and download', () => {
  it('load replaces the file with one the user chose, after keeping the current version; refuses one that isn\'t a plan file', async () => {
    const p = project({ '.codeworks/plan/board.md': '# Planned\n\n## Mine\n' });
    const r = await call('POST', '/api/plan/load', { project: p, file: 'board', text: SAMPLE_BOARD });
    expect(r.statusCode).toBe(200);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toBe(SAMPLE_BOARD);
    expect(r.json().undo).toMatchObject({ file: 'board' });
    expect(fs.readFileSync(path.join(p, '.codeworks', 'plan', 'history', `board-${r.json().undo.version}.md`), 'utf8')).toBe('# Planned\n\n## Mine\n');
    const u = await call('POST', '/api/plan/undo', { project: p, ...r.json().undo });
    expect(u.statusCode).toBe(200);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toBe('# Planned\n\n## Mine\n');
    const lr = await call('POST', '/api/plan/load', { project: p, file: 'requirements', text: SAMPLE_REQS });
    expect(lr.statusCode).toBe(200);
    expect(lr.json().undo).toBeUndefined();
    expect(lr.json().requirements.items).toHaveLength(5);
    for (const [file, text, why] of [
      ['board', '# Shopping list\n\n- milk\n', /none of the sections/],
      ['board', '# Planned\n\n## A\n```\ncode\n', /opened and never closed at line 4/],
      ['requirements', SAMPLE_BOARD, /no # Requirements section/],
    ] as const) {
      const bad = await call('POST', '/api/plan/load', { project: p, file, text });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toMatch(why);
    }
    expect((await call('POST', '/api/plan/load', { project: p, file: 'ideas', text: IDEAS })).statusCode).toBe(400);
    expect((await call('POST', '/api/plan/load', { project: p, file: 'board' })).statusCode).toBe(400);
    expect((await call('POST', '/api/plan/load', { project: p, file: 'board', text: '# Planned\n' + 'x'.repeat(MAX_PLAN_BYTES) })).statusCode).toBe(413);
    expect(fs.readFileSync(boardOf(p), 'utf8')).toBe('# Planned\n\n## Mine\n');
  });

  it('download answers the file as Markdown, named for the project; 404 when there is none', async () => {
    const p = project({ '.codeworks/plan/board.md': SAMPLE_BOARD });
    const r = await call('GET', `/api/plan/download?${q({ project: p, file: 'board' })}`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(r.headers['content-disposition']).toBe(`attachment; filename="${path.basename(p)}-board.md"`);
    expect(r.body).toBe(SAMPLE_BOARD);
    expect((await call('GET', `/api/plan/download?${q({ project: p, file: 'requirements' })}`)).statusCode).toBe(404);
    expect((await call('GET', `/api/plan/download?${q({ project: p, file: 'ideas' })}`)).statusCode).toBe(400);
  });
});
