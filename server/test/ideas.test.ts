import { describe, it, expect, beforeAll, afterAll, beforeEach, onTestFinished, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import ideaRoutes, { KEEP_VERSIONS } from '../src/routes/ideas.js';
import { MAX_IDEAS_BYTES } from '../src/lib/ideasFile.js';
import { makeCtx, type TestCtx } from './testctx.js';

// The Future ideas window's routes: only <project>/.codeworks/ideas.md of a folder under
// the project roots; every change applied to the file as it is on disk; a stale one refused with 409; atomic writes.

let t: TestCtx;
let app: FastifyInstance;
let root: string;
let proj: string;
let outside: string;
let file: string;
const call = (method: 'GET' | 'POST', url: string, payload?: unknown, o: { login?: boolean; csrf?: boolean } = {}) =>
  app.inject({ method, url, payload: payload as object, headers: o.login === false ? {} : { cookie: t.cookie, ...(o.csrf === false ? {} : { 'x-csrf-token': t.csrf }) } });
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
const list = (project = proj) => call('GET', `/api/ideas?${q({ project })}`);
const post = (op: string, body: Record<string, unknown>) => call('POST', `/api/ideas/${op}`, { project: proj, ...body });
interface IdeaJson { key: string; title: string; note: string; size: string | null; details: string }
const at = async (group: 'mine' | 'suggested', index: number) => ({ group, index, key: ((await list()).json()[group] as IdeaJson[])[index].key });
const titles = async (group: 'mine' | 'suggested' = 'mine') => ((await list()).json()[group] as IdeaJson[]).map((i) => i.title);
const leftovers = () => fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.tmp'));

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwideas-')));
  proj = path.join(root, 'projects', 'demo');
  outside = path.join(root, 'outside');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(outside);
  file = path.join(proj, '.codeworks', 'ideas.md');
  t = makeCtx([path.join(root, 'projects')]);
  app = await buildApp(t.ctx, [ideaRoutes]);
});
afterAll(async () => { await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => { vi.restoreAllMocks(); });

describe('Future ideas routes', () => {
  it('need a login, and a CSRF token to change anything', async () => {
    expect((await call('GET', `/api/ideas?${q({ project: proj })}`, undefined, { login: false })).statusCode).toBe(401);
    expect((await call('POST', '/api/ideas/add', { project: proj, title: 'x' }, { login: false })).statusCode).toBe(401);
    expect((await call('POST', '/api/ideas/add', { project: proj, title: 'x' }, { csrf: false })).statusCode).toBe(403);
    expect(fs.existsSync(path.join(proj, '.codeworks'))).toBe(false);
  });

  it('a project without a list: nothing yet, and reading makes no folder', async () => {
    const r = (await list()).json();
    expect(r).toEqual({ path: file, exists: false, hash: null, mine: [], suggested: [], other: [], loose: null, stray: null });
    expect((await call('GET', `/api/ideas?${q({ project: proj, hashOnly: '1' })}`)).json()).toEqual({ hash: null });
    expect(fs.existsSync(path.join(proj, '.codeworks'))).toBe(false);
  });

  it('add makes .codeworks and ideas.md (as the Notepad makes its files) and answers with the new list', async () => {
    const r = await post('add', { title: 'Drag a window to the other monitor', details: 'Basic version first.', size: 'about 2 to 3 hours' });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({ path: file, exists: true, suggested: [], other: [] });
    expect(body.mine).toMatchObject([{ title: 'Drag a window to the other monitor', by: 'the owner', size: 'about 2 to 3 hours', details: 'Basic version first.' }]);
    expect(fs.statSync(path.join(proj, '.codeworks')).isDirectory()).toBe(true);
    expect(fs.statSync(file).mode & 0o777).toBe(0o644 & ~process.umask());
    const text = fs.readFileSync(file, 'utf8');
    expect(text).toMatch(/^<!--\n/);
    expect(text).toMatch(/\n## Drag a window to the other monitor\n_Added \d{4}-\d{2}-\d{2} by the owner · about 2 to 3 hours_\n\nBasic version first.\n/);
    expect((await list()).json()).toEqual(body);
    expect((await call('GET', `/api/ideas?${q({ project: proj, hashOnly: '1' })}`)).json()).toEqual({ hash: body.hash });
    expect(leftovers()).toEqual([]);
  });

  it('edit, move and remove change the file; each write replaces it whole (a new file renamed over it)', async () => {
    await post('add', { title: 'Second idea' });
    await post('add', { title: 'Third idea' });
    expect(await titles()).toEqual(['Drag a window to the other monitor', 'Second idea', 'Third idea']);
    const ino = fs.statSync(file).ino;
    const e = await post('edit', { at: await at('mine', 1), title: 'Second idea, reworded', details: 'Now with details.', size: 'small' });
    expect(e.statusCode).toBe(200);
    expect(e.json().mine[1]).toMatchObject({ title: 'Second idea, reworded', size: 'small', details: 'Now with details.' });
    expect(fs.statSync(file).ino).not.toBe(ino);
    expect((await post('move', { at: await at('mine', 2), dir: 'up' })).statusCode).toBe(200);
    expect(await titles()).toEqual(['Drag a window to the other monitor', 'Third idea', 'Second idea, reworded']);
    expect((await post('move', { at: await at('mine', 0), dir: 'down' })).statusCode).toBe(200);
    expect(await titles()).toEqual(['Third idea', 'Drag a window to the other monitor', 'Second idea, reworded']);
    expect((await post('remove', { at: await at('mine', 0) })).statusCode).toBe(200);
    expect(await titles()).toEqual(['Drag a window to the other monitor', 'Second idea, reworded']);
    expect(fs.readFileSync(file, 'utf8')).not.toContain('Third idea');
    expect(leftovers()).toEqual([]);
  });

  it("Claude's suggestions written by hand show up; keep moves one to the end of his list, drop takes one out", async () => {
    fs.appendFileSync(file, '\n## Shortcut for Add window\n_Suggested 2026-10-13 by Claude · about 30 minutes_\n\nCtrl+Shift+N.\n\n## Plan meter on the tab\n_Suggested 2026-10-13 by Claude_\n');
    expect(await titles('suggested')).toEqual(['Shortcut for Add window', 'Plan meter on the tab']);
    const k = await post('keep', { at: await at('suggested', 0) });
    expect(k.statusCode).toBe(200);
    expect(k.json().mine.map((i: IdeaJson) => i.title)).toEqual(['Drag a window to the other monitor', 'Second idea, reworded', 'Shortcut for Add window']);
    expect(k.json().mine[2].note).toMatch(/^Suggested 2026-10-13 by Claude, kept \d{4}-\d{2}-\d{2} · about 30 minutes$/);
    expect((await post('drop', { at: await at('suggested', 0) })).statusCode).toBe(200);
    expect(await titles('suggested')).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toContain("# Claude's suggestions");
  });

  it('a change aimed at an idea that changed on disk meanwhile is refused with 409 and the list as it is now; the file is untouched', async () => {
    const seen = await at('mine', 1);
    const handEdited = fs.readFileSync(file, 'utf8').replace('Now with details.', 'Now with details. Claude added a line.');
    fs.writeFileSync(file, handEdited);
    for (const [op, body] of [['edit', { at: seen, title: 'Mine' }], ['remove', { at: seen }], ['move', { at: seen, dir: 'up' }]] as const) {
      const r = await post(op, body);
      expect(r.statusCode, op).toBe(409);
      expect(r.json().error).toContain('changed or moved on disk meanwhile');
      expect(r.json().mine[1].details).toBe('Now with details. Claude added a line.');
      expect(fs.readFileSync(file, 'utf8')).toBe(handEdited);
    }
    // Aimed again at the idea as it is now, it goes through, and Claude's line stays in what is kept.
    expect((await post('move', { at: await at('mine', 1), dir: 'up' })).statusCode).toBe(200);
    expect(fs.readFileSync(file, 'utf8')).toContain('Claude added a line.');
  });

  it("Claude saving the file while a change is written: the change is applied again to Claude's version, so both stay", async () => {
    const real = fs.writeFileSync;
    let saved = false;
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((target: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, opts?: fs.WriteFileOptions) => {
      real(target, data, opts);
      // The route's temp file was just written (by its descriptor): Claude saves ideas.md at that very moment.
      if (typeof target === 'number' && !saved) {
        saved = true;
        real(file, fs.readFileSync(file, 'utf8') + '\n## Claude saved this meanwhile\n_Suggested 2026-10-13 by Claude_\n');
      }
    }) as typeof fs.writeFileSync);
    const r = await post('add', { title: 'Added while Claude saved' });
    expect(r.statusCode).toBe(200);
    vi.restoreAllMocks();
    expect(saved).toBe(true);
    expect(await titles()).toContain('Added while Claude saved');
    expect(await titles('suggested')).toEqual(['Claude saved this meanwhile']);
    expect(leftovers()).toEqual([]);
  });

  it('an existing file keeps its permissions', async () => {
    fs.chmodSync(file, 0o600);
    expect((await post('add', { title: 'Private' })).statusCode).toBe(200);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.chmodSync(file, 0o644);
  });

  it('refuses a bad change: no title, an idea not named properly, a bad direction, the wrong list', async () => {
    expect((await post('add', { title: '  ' })).statusCode).toBe(400);
    expect((await post('add', { title: 5 })).statusCode).toBe(400);
    expect((await post('edit', { at: { group: 'mine', index: 0 }, title: 'x' })).statusCode).toBe(400);
    expect((await post('edit', { at: { group: 'theirs', index: 0, key: '0123456789abcdef' }, title: 'x' })).statusCode).toBe(400);
    expect((await post('move', { at: await at('mine', 0), dir: 'sideways' })).statusCode).toBe(400);
    expect((await post('move', { at: await at('mine', 0), dir: 'up' })).statusCode).toBe(400); // already first
    expect((await post('drop', { at: await at('mine', 0) })).statusCode).toBe(400);
    expect((await post('remove', { at: { group: 'mine', index: 99, key: '0123456789abcdef' } })).statusCode).toBe(409);
  });

  it('only <project>/.codeworks/ideas.md of a folder under the project roots, never through a link', async () => {
    for (const project of [outside, 'relative/path', '', path.join(proj, '..', '..', '..', 'outside')]) {
      expect((await call('GET', `/api/ideas?${q({ project })}`)).statusCode, project).toBe(400);
      expect((await call('POST', '/api/ideas/add', { project, title: 'x' })).statusCode, project).toBe(400);
    }
    expect(fs.existsSync(path.join(outside, '.codeworks'))).toBe(false);
    // A .codeworks that links outside the project: refused, and nothing is written out there.
    const other = path.join(root, 'projects', 'linked');
    fs.mkdirSync(other);
    fs.symlinkSync(outside, path.join(other, '.codeworks'));
    expect((await call('GET', `/api/ideas?${q({ project: other })}`)).statusCode).toBe(400);
    expect((await call('POST', '/api/ideas/add', { project: other, title: 'x' })).statusCode).toBe(400);
    expect(fs.readdirSync(outside)).toEqual([]);
    // ideas.md as a link to a file elsewhere, or a second name of one: never read or replaced.
    const third = path.join(root, 'projects', 'third');
    fs.mkdirSync(path.join(third, '.codeworks'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.md'), '## secret\n');
    fs.symlinkSync(path.join(outside, 'secret.md'), path.join(third, '.codeworks', 'ideas.md'));
    expect((await call('GET', `/api/ideas?${q({ project: third })}`)).statusCode).toBe(400);
    expect((await call('POST', '/api/ideas/add', { project: third, title: 'x' })).statusCode).toBe(400);
    fs.rmSync(path.join(third, '.codeworks', 'ideas.md'));
    fs.linkSync(path.join(outside, 'secret.md'), path.join(third, '.codeworks', 'ideas.md'));
    expect((await call('GET', `/api/ideas?${q({ project: third })}`)).statusCode).toBe(413);
    expect((await call('POST', '/api/ideas/add', { project: third, title: 'x' })).statusCode).toBe(413);
    expect(fs.readFileSync(path.join(outside, 'secret.md'), 'utf8')).toBe('## secret\n');
  });

  it('each change keeps the version it replaced (with the list\'s permissions); Undo puts it back only while the list is as that change left it', async () => {
    const history = path.join(proj, '.codeworks', 'ideas-history');
    const versions = () => fs.readdirSync(history).filter((f) => f.endsWith('.md')).sort();
    const was = fs.readFileSync(file);
    fs.chmodSync(file, 0o600);
    const r = await post('remove', { at: await at('mine', 0) });
    expect(r.statusCode).toBe(200);
    const { undo, hash } = r.json() as { undo: string; hash: string };
    expect(undo).toMatch(/^\d{8}T\d{9}Z-[0-9a-f]{8}$/);
    expect(versions()).toContain(`${undo}.md`);
    expect(fs.readFileSync(path.join(history, `${undo}.md`)).equals(was)).toBe(true);
    expect(fs.statSync(path.join(history, `${undo}.md`)).mode & 0o777).toBe(0o600);
    // Not while the list changed since (Claude edited it): nothing is put back, and the version stays.
    const after = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, `${after}\n## Claude added this meanwhile\n`);
    const stale = await post('undo', { version: undo, hash });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toContain("so that wasn't undone");
    expect([...stale.json().mine, ...stale.json().suggested].map((i: IdeaJson) => i.title)).toContain('Claude added this meanwhile');
    expect(versions()).toContain(`${undo}.md`);
    fs.writeFileSync(file, after);
    // As the change left it: the earlier version comes back whole, and the undo can itself be undone.
    const u = await post('undo', { version: undo, hash });
    expect(u.statusCode).toBe(200);
    expect(fs.readFileSync(file).equals(was)).toBe(true);
    expect(u.json().hash).toBe(createHash('sha1').update(was).digest('hex'));
    expect(fs.readFileSync(path.join(history, `${u.json().undo}.md`), 'utf8')).toBe(after);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.chmodSync(file, 0o644);
    // A version that isn't kept, or isn't named properly.
    expect((await post('undo', { version: '20261013T000000000Z-00000000', hash: u.json().hash })).statusCode).toBe(409);
    for (const bad of [{ version: '../ideas', hash: u.json().hash }, { version: undo }, { version: undo, hash: 'x' }]) expect((await post('undo', bad)).statusCode).toBe(400);
    expect(leftovers()).toEqual([]);
  });

  it(`only the newest ${KEEP_VERSIONS} versions stay (other files there are left alone); an edit that changes nothing writes nothing`, async () => {
    const history = path.join(proj, '.codeworks', 'ideas-history');
    fs.writeFileSync(path.join(history, 'notes.md'), 'not a version');
    for (let i = 0; i < KEEP_VERSIONS + 3; i++) expect((await post('add', { title: `Filler ${i}` })).statusCode).toBe(200);
    const names = fs.readdirSync(history).sort();
    expect(names.filter((f) => f !== 'notes.md')).toHaveLength(KEEP_VERSIONS);
    expect(names).toContain('notes.md');
    // The newest version is the list as it was before the last change.
    expect(fs.readFileSync(path.join(history, names.filter((f) => f !== 'notes.md').pop()!), 'utf8')).not.toContain(`Filler ${KEEP_VERSIONS + 2}`);
    const ino = fs.statSync(file).ino;
    const same = (await list()).json().mine[0] as IdeaJson & { by: string };
    const r = await post('edit', { at: await at('mine', 0), title: same.title, details: same.details, size: same.size ?? '' });
    expect(r.statusCode).toBe(200);
    expect(r.json().undo).toBeUndefined();
    expect(fs.statSync(file).ino).toBe(ino);
    expect(fs.readdirSync(history).sort()).toEqual(names);
  });

  it('a history folder that is a link is refused: the list is not changed, and nothing is written where it points', async () => {
    const other = path.join(root, 'projects', 'histlink');
    fs.mkdirSync(path.join(other, '.codeworks'), { recursive: true });
    fs.writeFileSync(path.join(other, '.codeworks', 'ideas.md'), '## One\n');
    const elsewhere = fs.mkdtempSync(path.join(outside, 'hist-'));
    fs.symlinkSync(elsewhere, path.join(other, '.codeworks', 'ideas-history'));
    const r = await call('POST', '/api/ideas/add', { project: other, title: 'Two' });
    expect(r.statusCode).toBe(400);
    expect(fs.readFileSync(path.join(other, '.codeworks', 'ideas.md'), 'utf8')).toBe('## One\n');
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it('a change that would hide other ideas (a block opened by hand and never closed) is refused with 400: the file untouched, no version kept, so nothing to undo; GET says where the block is', async () => {
    const other = path.join(root, 'projects', 'stray');
    fs.mkdirSync(path.join(other, '.codeworks'), { recursive: true });
    const f = path.join(other, '.codeworks', 'ideas.md');
    const text = '# Future ideas\n\n## A\n```sh\nnpm test\n\n## B\nb\n';
    fs.writeFileSync(f, text);
    const got = (await call('GET', `/api/ideas?${q({ project: other })}`)).json();
    expect((got.mine as IdeaJson[]).map((i) => i.title)).toEqual(['A', 'B']);
    expect(got.stray).toEqual({ line: 4, idea: 'A', kind: 'code', text: '```sh', count: 1 });
    const r = await call('POST', '/api/ideas/add', { project: other, title: 'New', details: 'Command:\n```\nnpm test\n```' });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toEqual({ error: 'That change would hide other ideas, so nothing was changed: a code block (```) in the file was opened by hand and never closed, at line 4, in the idea "A" ("```sh"). Close it in the file (or ask Claude to), then try again.' });
    expect(fs.readFileSync(f, 'utf8')).toBe(text);
    expect(fs.existsSync(path.join(other, '.codeworks', 'ideas-history'))).toBe(false);
    // A change that closes nothing goes through, and the block is still read as text.
    const ok = await call('POST', '/api/ideas/move', { project: other, at: { group: 'mine', index: 1, key: got.mine[1].key }, dir: 'up' });
    expect(ok.statusCode).toBe(200);
    expect([(ok.json().mine as IdeaJson[]).map((i) => i.title), ok.json().stray]).toEqual([['B', 'A'], { line: 7, idea: 'A', kind: 'code', text: '```sh', count: 1 }]);
  });

  it('a list of full write-ups, past the old 1 MB, is read, changed and undone; the limit itself still refuses', async () => {
    const section = (n: number) => `## Safety · ${n}. Idea ${n}\n_Added 2026-10-31 by the owner · about 2-5 hours (Claude)_\n\n- **What it is:** ${'Plain words in short sentences. '.repeat(380)}\n`;
    const text = `# Future ideas\n\n${Array.from({ length: 300 }, (_, i) => section(i + 1)).join('\n')}`;
    expect(Buffer.byteLength(text)).toBeGreaterThan(3 * 1024 * 1024);
    fs.writeFileSync(file, text);
    expect(await titles()).toHaveLength(300);
    const removed = await post('remove', { at: await at('mine', 150) });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(await titles()).toHaveLength(299);
    expect(fs.statSync(file).size).toBeLessThan(Buffer.byteLength(text));
    const undo = await post('undo', { version: removed.json().undo, hash: removed.json().hash });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);

    const nearly = `# Future ideas\n\n## Big\n\n${'x'.repeat(MAX_IDEAS_BYTES - 40)}\n`;
    fs.writeFileSync(file, nearly);
    expect((await list()).statusCode).toBe(200);
    const over = await post('add', { title: 'One too many', details: 'y'.repeat(200) });
    expect(over.statusCode).toBe(413);
    expect(over.json().error ?? over.body).toMatch(/over 4 MB/);
    expect(fs.readFileSync(file, 'utf8')).toBe(nearly);
    fs.writeFileSync(file, `# Future ideas\n\n## Big\n\n${'x'.repeat(MAX_IDEAS_BYTES)}\n`);
    const tooBig = await list();
    expect(tooBig.statusCode).toBe(413);
    expect(tooBig.body).toMatch(/over 4 MB/);
  });

  it('a change far larger than any list is refused before it is read', async () => {
    const r = await post('add', { title: 'Huge', details: 'x'.repeat(4 * MAX_IDEAS_BYTES + 1) });
    expect(r.statusCode).toBe(413);
  });

  it("a file that isn't UTF-8 text is shown but never changed", async () => {
    const odd = path.join(root, 'projects', 'latin1');
    fs.mkdirSync(path.join(odd, '.codeworks'), { recursive: true });
    const bytes = Buffer.from([...Buffer.from('## Caf'), 0xe9, 0x0a]);
    fs.writeFileSync(path.join(odd, '.codeworks', 'ideas.md'), bytes);
    const r = await call('GET', `/api/ideas?${q({ project: odd })}`);
    expect(r.statusCode).toBe(200);
    expect(r.json().mine).toHaveLength(1);
    expect((await call('POST', '/api/ideas/add', { project: odd, title: 'x' })).statusCode).toBe(400);
    expect(fs.readFileSync(path.join(odd, '.codeworks', 'ideas.md')).equals(bytes)).toBe(true);
  });
});

describe('the list’s folder is readable only by the owner’s account', () => {
  it('a change makes .codeworks private, and ideas-history once a version is kept; reading changes nothing', async () => {
    const modeOf = (p: string) => fs.lstatSync(p).mode & 0o7777;
    const umask = process.umask(0o022); // not the server's 077 (config.ts), which would make new folders private by itself
    onTestFinished(() => { process.umask(umask); });
    const p2 = path.join(root, 'projects', 'private');
    fs.mkdirSync(path.join(p2, '.codeworks'), { recursive: true });
    fs.chmodSync(path.join(p2, '.codeworks'), 0o755);
    expect((await list(p2)).statusCode).toBe(200);
    expect(modeOf(path.join(p2, '.codeworks'))).toBe(0o755);
    expect((await call('POST', '/api/ideas/add', { project: p2, title: 'First' })).statusCode).toBe(200);
    expect(modeOf(path.join(p2, '.codeworks'))).toBe(0o700);
    fs.chmodSync(path.join(p2, '.codeworks'), 0o755);
    expect((await call('POST', '/api/ideas/add', { project: p2, title: 'Second' })).statusCode).toBe(200);
    expect(modeOf(path.join(p2, '.codeworks'))).toBe(0o700);
    expect(modeOf(path.join(p2, '.codeworks', 'ideas-history'))).toBe(0o700);
  });
});

describe('an edit\'s new title and the requirements\' links', () => {
  const req = () => path.join(proj, '.codeworks', 'plan', 'requirements.md');
  const write = (ideas: string, requirements: string | null) => {
    fs.mkdirSync(path.dirname(req()), { recursive: true });
    fs.writeFileSync(file, ideas);
    if (requirements === null) fs.rmSync(req(), { force: true }); else fs.writeFileSync(req(), requirements);
  };
  const LINKED = '# Requirements\n\n## R1. Stops in time\n- Feature: Hard fuel stop\n';
  const ideas = (...titles: string[]) => `# Future ideas\n\n${titles.map((t) => `## ${t}\n_Added 2026-10-31 by the owner_\n`).join('\n')}`;
  const edit = async (title: string) => post('edit', { at: await at('mine', 0), title, details: '', size: '' });

  it('a category picked for an idea takes the links with it, and says so', async () => {
    write(ideas('Hard fuel stop'), LINKED);
    const r = await edit('Safety · 4. Hard fuel stop');
    expect(r.statusCode).toBe(200);
    expect(r.json().note).toBe('Renamed the feature in 1 requirement too.');
    expect(fs.readFileSync(req(), 'utf8')).toContain('- Feature: Safety · 4. Hard fuel stop');
  });
  it('leaves them when another idea still has the old title, and says why', async () => {
    write(ideas('Hard fuel stop', 'Hard fuel stop'), LINKED);
    const r = await edit('Safety · 4. Hard fuel stop');
    expect(r.json().note).toContain('were left as they are');
    expect(fs.readFileSync(req(), 'utf8')).toBe(LINKED);
  });
  it('says nothing and makes nothing when no requirement links it, or there are no requirements', async () => {
    write(ideas('Hard fuel stop'), null);
    const r = await edit('Safety · 4. Hard fuel stop');
    expect(r.statusCode).toBe(200);
    expect(r.json().note).toBeUndefined();
    expect(fs.existsSync(req())).toBe(false);
  });
  it('an edit that keeps the title leaves requirements.md alone', async () => {
    write(ideas('Hard fuel stop'), LINKED);
    const r = await post('edit', { at: await at('mine', 0), title: 'Hard fuel stop', details: 'Now with details.', size: '' });
    expect(r.json().note).toBeUndefined();
    expect(fs.readFileSync(req(), 'utf8')).toBe(LINKED);
  });
});
