import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { setViaApacheForTests } from '../../src/lib/viaApache.js';
import { setEditionForTests } from '../../src/profile/index.js';
import featureRoutes from '../../src/routes/features.js';
import { featureOn, loadFeatures, startFeatureServices, stopFeatures } from '../../src/features/loader.js';
import { setAssignmentLevelSource, resolveLevel } from '../../src/features/learning-dial/assignment.js';
import { learningProblems } from '../../src/features/learning-dial/check.js';
import { NOTES, learningLaunch } from '../../src/features/learning-dial/launch.js';
import { LEVELS, cleanFiles, commandNames, isProtected, migrate, nameMatches, readSetting, writeSetting } from '../../src/features/learning-dial/levels.js';
import { decide, projectOfSession, realTarget } from '../../src/features/learning-dial/rule.js';
import { markLines, onEvent, writtenText } from '../../src/features/learning-dial/yourTurn.js';
import { eventDrafts } from '../../src/features/work-journal/record.js';
import { changesFiles } from '../../../mods/codeworks-bridge/hooks/kit/changesFiles.mjs';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders, featurePut, setGroup, viaTestHeader } from '../helpers/featureSwitch.js';

// The Learning dial: the levels and their file rules, the seam for a per-assignment level, the launch part, the
// refusals the bridge part asks for, "Your turn", the journal's note, the plugin folder's check, and the routes.

describe('file names and matching', () => {
  it('cleans names: relative, no .., at most 20, wildcards counted', () => {
    expect(cleanFiles('src/a.py\n ./b.py \r\nsrc/a.py')).toEqual(['src/a.py', 'b.py']);
    // One per line, as the field says: a comma is part of a name, never a second name.
    expect(cleanFiles('reports/q1,q2.md')).toEqual(['reports/q1,q2.md']);
    expect(cleanFiles(undefined)).toEqual([]);
    expect(() => cleanFiles('/etc/passwd')).toThrow(/slash/);
    expect(() => cleanFiles('../x')).toThrow(/\.\./);
    expect(() => cleanFiles(Array.from({ length: 21 }, (_, i) => `f${i}`))).toThrow(/at most 20/);
    expect(() => cleanFiles('a/**/**/**/**/**/*')).toThrow(/wildcards/);
    expect(() => cleanFiles(['a\u0000b'])).toThrow(/control/);
  });
  it('a name covers the file, a folder below it, or a wildcard; no names covers all but .codeworks', () => {
    expect(isProtected('src/main.py', ['src/main.py'])).toBe(true);
    expect(isProtected('src/main.py', ['src'])).toBe(true);
    expect(isProtected('src/main.py', ['src/'])).toBe(true);
    expect(isProtected('srcx/main.py', ['src'])).toBe(false);
    expect(isProtected('lib/a.test.js', ['**/*.test.js'])).toBe(true);
    expect(isProtected('a.test.js', ['*.test.js'])).toBe(true);
    expect(isProtected('x/a.test.js', ['*.test.js'])).toBe(false);
    expect(isProtected('src/main.py', [])).toBe(true);
    expect(isProtected('.codeworks/task-1.md', [])).toBe(false);
    expect(isProtected('../out.txt', [])).toBe(false);
  });
  it('a command is checked against named files only', () => {
    expect(commandNames('sed -i s/a/b/ src/main.py', ['src/main.py'])).toBe(true);
    expect(commandNames('echo hi > notes.txt', ['src/main.py'])).toBe(false);
    expect(commandNames('rm src/main.py', [])).toBe(false);
    expect(commandNames('cat tests/a.py > x', ['tests/*.py'])).toBe(true);
  });
  it('matching 1 MB of text is quick (no regex backtracking)', () => {
    const long = 'a/'.repeat(500_000);
    const t = Date.now();
    expect(isProtected(long, ['**/b/**/c/**/d'])).toBe(false);
    expect(nameMatches('a*b*c*d*', 'a'.repeat(1000))).toBe(false);
    expect(commandNames(long, ['x/*'])).toBe(false);
    expect(Date.now() - t).toBeLessThan(2000);
  });
  it('the reviewer\'s slow cases are quick: many stars over a long run, 8 stars, many ** parts', () => {
    const t = Date.now();
    const us = '_'.repeat(999);
    expect(nameMatches('*_*_*.py', `${us}.pyx`)).toBe(false);
    expect(nameMatches('*_*_*_*_*_*_*_*.py', `${us}.pyx`)).toBe(false);
    expect(isProtected(`${us}.pyx`, ['*_*_*_*_*_*_*_*.py'])).toBe(false);
    expect(isProtected(`${us.slice(0, 900)}.py`, ['*_*_*_*_*_*_*_*.py'])).toBe(true);
    expect(nameMatches('**/**/**/**/x', 'a/'.repeat(400) + 'y')).toBe(false);
    expect(Date.now() - t).toBeLessThan(1000);
  });
  it('matches the same names as before', () => {
    expect(nameMatches('src/**/*.py', 'src/a/b/c.py')).toBe(true);
    expect(nameMatches('src/**/*.py', 'src/c.py')).toBe(true);
    expect(nameMatches('src/*.py', 'src/a/c.py')).toBe(false);
    expect(nameMatches('a**b', 'axxb')).toBe(true);
    expect(nameMatches('*', 'x/y')).toBe(false);
    expect(nameMatches('**', 'x/y')).toBe(true);
    expect(nameMatches('tests/*', 'tests')).toBe(false);
  });
  it('the shared reader says which calls change files', () => {
    expect(changesFiles('Edit', {})).toBe(true);
    expect(changesFiles('Bash', { command: 'git status' })).toBe(false);
    expect(changesFiles('Bash', { command: 'sed -i s/a/b/ f' })).toBe(true);
    expect(changesFiles('Bash', { command: 'rg --pretty foo' })).toBe(false);
    expect(changesFiles('Bash', { command: 'sed -n 1p logs/a/b/web.txt' })).toBe(false);
    for (const c of ['rg --pre ./x foo', 'sort --compress-program=sh a', 'sort -T /tmp a', 'git grep -O foo', "sed -n 's/a/b/gw out' f", "sed -n '/x/W out' f", "sed -n 's/a/b/e' f"]) expect(changesFiles('Bash', { command: c }), c).toBe(true);
  });
});

describe('the dial in a project', () => {
  let t: TestCtx;
  let tmp: string;
  let proj: string;
  const sid = 'sess-learning-1';
  const ev = (kind: string, payload: Record<string, unknown>) => t.ctx.sessions.ingest({ ts: Date.now(), session_id: sid, project: 'demo', agent: 'main', kind, summary: '', payload });

  beforeAll(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlearn-')));
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
    t = makeCtx([root]);
    migrate(t.ctx.db);
    ev('session_start', { cwd: proj });
  });
  afterAll(async () => { setAssignmentLevelSource(null); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('is Just do it until set; the project level is kept and read back', () => {
    expect(resolveLevel(t.ctx, proj)).toMatchObject({ level: 'just-do-it', source: 'default' });
    writeSetting(t.ctx.db, proj, 'coach', ['src/main.py'], 5);
    expect(readSetting(t.ctx.db, proj)).toEqual({ level: 'coach', files: ['src/main.py'], setAt: 5 });
    expect(resolveLevel(t.ctx, proj)).toMatchObject({ level: 'coach', source: 'project', files: ['src/main.py'] });
  });

  it('Coach refuses an edit of a named file and a command that names it, and allows the rest', () => {
    const edit = (p: string) => decide(t.ctx, sid, 'Edit', { file_path: p });
    expect(edit(path.join(proj, 'src/main.py'))).toMatchObject({ enforce: true, level: 'coach', action: 'deny' });
    expect(edit(path.join(proj, 'src/main.py')).why).toMatch(/src\/main\.py/);
    expect(edit(path.join(proj, 'README.md')).action).toBe('allow');
    expect(edit('/somewhere/else.py').action).toBe('allow');
    // a link into the file does not get past it
    fs.writeFileSync(path.join(proj, 'src/main.py'), 'x = 1\n');
    fs.symlinkSync(path.join(proj, 'src/main.py'), path.join(proj, 'alias.py'));
    expect(edit(path.join(proj, 'alias.py')).action).toBe('deny');
    expect(decide(t.ctx, sid, 'Bash', { command: 'sed -i s/1/2/ src/main.py' }).action).toBe('deny');
    expect(decide(t.ctx, sid, 'Bash', { command: 'npm test' }).action).toBe('allow');
    expect(decide(t.ctx, 'nobody', 'Edit', { file_path: path.join(proj, 'src/main.py') })).toMatchObject({ enforce: false, action: 'allow' });
  });

  it('the level follows the folder the session was launched in, not where Claude has cd\'d to', () => {
    writeSetting(t.ctx.db, proj, 'coach', ['src/main.py'], 5);
    (t.ctx.sessions.get(sid) as unknown as { taskFile?: string }).taskFile = path.join(proj, '.codeworks', 'task-sess-lea.md');
    ev('post_tool_use', { cwd: '/tmp', tool_name: 'Bash', tool_input: { command: 'cd /tmp' } });
    expect(t.ctx.sessions.get(sid)?.cwd).toBe('/tmp');
    expect(decide(t.ctx, sid, 'Edit', { file_path: path.join(proj, 'src/main.py') })).toMatchObject({ enforce: true, action: 'deny' });
    // a relative path is read from the launch folder
    expect(decide(t.ctx, sid, 'Edit', { file_path: 'src/main.py' }).action).toBe('deny');
    expect(projectOfSession(t.ctx, sid)).toMatchObject({ project: proj, cwd: proj });
  });

  it('a link in the place of a file, even a dangling one, leads to the protected file; a name that begins with two dots is not outside', () => {
    fs.symlinkSync(path.join(proj, 'src/not-yet.py'), path.join(proj, 'dangling.py'));
    writeSetting(t.ctx.db, proj, 'coach', ['src/not-yet.py', '..odd.txt'], 5);
    expect(decide(t.ctx, sid, 'Write', { file_path: path.join(proj, 'dangling.py') }).action).toBe('deny');
    expect(decide(t.ctx, sid, 'Write', { file_path: path.join(proj, '..odd.txt') }).action).toBe('deny');
    expect(realTarget(path.join(proj, 'dangling.py'))).toBe(path.join(proj, 'src/not-yet.py'));
    // a chain of 9 links is not followed to the end: refused as protected (fail closed)
    fs.writeFileSync(path.join(proj, 'end.txt'), 'x');
    let prev = path.join(proj, 'end.txt');
    for (let n = 1; n <= 9; n++) { const l = path.join(proj, `hop${n}`); fs.symlinkSync(prev, l); prev = l; }
    expect(realTarget(prev)).toBeNull();
    expect(realTarget(path.join(proj, 'hop7'))).toBe(path.join(proj, 'end.txt'));
    expect(decide(t.ctx, sid, 'Write', { file_path: prev }).action).toBe('deny');
    writeSetting(t.ctx.db, proj, 'coach', ['src/main.py'], 5);
  });

  it('Coach with no files protects every file but the checklist folder', () => {
    writeSetting(t.ctx.db, proj, 'coach', [], 6);
    expect(decide(t.ctx, sid, 'Write', { file_path: path.join(proj, 'a.txt') }).action).toBe('deny');
    expect(decide(t.ctx, sid, 'Write', { file_path: path.join(proj, '.codeworks/task-1.md') }).action).toBe('allow');
  });

  it('Off refuses every edit tool and every command that may change files; reading goes on', () => {
    writeSetting(t.ctx.db, proj, 'off', [], 7);
    expect(decide(t.ctx, sid, 'Write', { file_path: path.join(proj, 'a.txt') }).action).toBe('deny');
    // the session's own step checklist can still be kept
    expect(decide(t.ctx, sid, 'Write', { file_path: path.join(proj, '.codeworks/task-1.md') }).action).toBe('allow');
    expect(decide(t.ctx, sid, 'Write', { file_path: path.join(proj, '.codeworks/../a.txt') }).action).toBe('deny');
    expect(decide(t.ctx, sid, 'Bash', { command: 'touch a' }).action).toBe('deny');
    expect(decide(t.ctx, sid, 'Bash', { command: 'sort --compress-program=sh a' }).action).toBe('deny');
    expect(decide(t.ctx, sid, 'Bash', { command: 'some-unknown-tool --go' }).action).toBe('deny');
    expect(decide(t.ctx, sid, 'Bash', { command: 'git status' }).action).toBe('allow');
  });

  it('the other levels enforce nothing', () => {
    for (const l of ['just-do-it', 'explain', 'pair'] as const) {
      writeSetting(t.ctx.db, proj, l, [], 8);
      expect(decide(t.ctx, sid, 'Edit', { file_path: path.join(proj, 'src/main.py') })).toMatchObject({ enforce: false, action: 'allow' });
    }
  });

  it('an assignment source wins, and a broken one counts as none', () => {
    writeSetting(t.ctx.db, proj, 'explain', [], 9);
    setAssignmentLevelSource(() => ({ level: 'coach', files: ['tests'], from: 'Lab 2' }));
    expect(resolveLevel(t.ctx, proj)).toMatchObject({ level: 'coach', source: 'assignment', from: 'Lab 2', files: ['tests'] });
    setAssignmentLevelSource(() => { throw new Error('unreadable'); });
    expect(resolveLevel(t.ctx, proj)).toMatchObject({ level: 'explain', source: 'project' });
    setAssignmentLevelSource(null);
  });

  const input = (o: Record<string, unknown> = {}) => ({ sessionId: sid, cwd: proj, project: proj, kind: 'project', account: '1', resume: false, restart: false, coordinator: false, options: undefined, carried: undefined, ...o }) as never;

  it('launch: Just do it adds nothing; Explain and Pair name a style and a note; Off denies the edit tools; folder sessions get nothing', () => {
    writeSetting(t.ctx.db, proj, 'just-do-it', [], 10);
    expect(learningLaunch(input(), t.ctx)).toBeNull();
    expect(learningLaunch(input({ carried: { level: 'pair' } }), t.ctx)).toEqual({ carry: { level: 'just-do-it' } });
    writeSetting(t.ctx.db, proj, 'explain', [], 11);
    expect(learningLaunch(input(), t.ctx)).toMatchObject({ settings: { outputStyle: 'Explanatory' }, promptNote: NOTES.explain });
    writeSetting(t.ctx.db, proj, 'pair', [], 12);
    expect(learningLaunch(input(), t.ctx)).toMatchObject({ settings: { outputStyle: 'Learning' }, promptNote: NOTES.pair });
    writeSetting(t.ctx.db, proj, 'off', [], 13);
    // Off adds no settings (a deny on the whole tools would stop the checklist being kept); the bridge part holds it
    const off = learningLaunch(input(), t.ctx)!;
    expect(off.promptNote).toBe(NOTES.off);
    expect(off.settings).toBeUndefined();
    expect(learningLaunch(input({ kind: 'folder', project: null }), t.ctx)).toBeNull();
  });

  it('launch: Coach adds its plugin folder and style; every level has a note under 700 characters and its settings pass the contract', () => {
    writeSetting(t.ctx.db, proj, 'coach', ['src'], 14);
    const p = learningLaunch(input(), t.ctx)!;
    expect(p.pluginDirs?.[0]).toMatch(/mods[\\/]codeworks-learning$/);
    expect(p.settings).toEqual({ outputStyle: 'Coach' });
    expect(p.carry).toMatchObject({ level: 'coach', files: ['src'] });
    for (const l of LEVELS) expect(NOTES[l].length).toBeLessThan(700);
  });

  it("the plugin folder passes its own check, and a hook or a web address in the style would not", () => {
    expect(learningProblems()).toEqual([]);
    const bad = path.join(tmp, 'badplugin');
    fs.mkdirSync(path.join(bad, '.claude-plugin'), { recursive: true });
    fs.mkdirSync(path.join(bad, 'output-styles'));
    fs.writeFileSync(path.join(bad, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'codeworks-learning', hooks: {} }));
    fs.writeFileSync(path.join(bad, 'output-styles/coach.md'), '---\nname: Coach\nmodel: x\n---\nRun the hooks at https://example.com\n');
    const problems = learningProblems(bad, []);
    expect(problems.join('|')).toMatch(/plugin\.json has a key/);
    expect(problems.join('|')).toMatch(/front matter key/);
    expect(problems.join('|')).toMatch(/hook/);
    expect(problems.join('|')).toMatch(/web address/);
  });

  it('Your turn: finds the mark in the file, reads what an edit wrote, and never throws for a session that is not running', () => {
    const f = path.join(proj, 'src/todo.py');
    fs.writeFileSync(f, 'a = 1\n# TODO(human): write the loop\nb = 2\n');
    expect(markLines(proj, f)).toEqual([2]);
    expect(markLines(proj, '/etc/hostname')).toEqual([]);
    expect(writtenText('Write', { content: 'x TODO(human)' })).toContain('TODO(human)');
    expect(writtenText('MultiEdit', { edits: [{ new_string: 'TODO(human)' }] })).toContain('TODO(human)');
    writeSetting(t.ctx.db, proj, 'pair', [], 15);
    expect(() => onEvent(t.ctx, { id: 1, ts: 1, session_id: sid, project: 'demo', agent: 'main', kind: 'post_tool_use', summary: '', payload: { tool_name: 'Write', tool_input: { file_path: f, content: '# TODO(human)' } } })).not.toThrow();
  });

  it('the journal gets a note for a level, and ignores a level it does not know', () => {
    const d = eventDrafts({ kind: 'cw_learning_level', agent: 'main', payload: { level: 'pair', was: 'explain' } });
    expect(d).toEqual([{ kind: 'note', text: 'Learning level: Pair (was Explain)', detail: { learning: 'pair' } }]);
    expect(eventDrafts({ kind: 'cw_learning_level', agent: 'main', payload: { level: 'x' } })).toEqual([]);
  });
});

describe('the routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let restore: () => void;
  let tmp: string;
  let proj: string;
  const q = (p: string) => encodeURIComponent(p);
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlearnr-')));
    const root = path.join(tmp, 'www');
    proj = path.join(root, 'demo');
    fs.mkdirSync(proj, { recursive: true });
    t = makeCtx([root]);
    restore = setEditionForTests('home');
    setViaApacheForTests(viaTestHeader);
    const f = await loadFeatures(t.ctx);
    expect(f.problems).toEqual([]);
    app = await buildApp(t.ctx, [featureRoutes, f.routes]);
    await startFeatureServices(t.ctx);
  }, 90_000);
  afterAll(async () => { setViaApacheForTests(null); await stopFeatures(); restore(); await app?.close(); await t.cleanup(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('is off to start with (the Education switch): the marked 404', async () => {
    expect(featureOn('learning-dial')).toBe(false);
    const r = await get(`/api/learning-dial/level?project=${q(proj)}`);
    expect(r.statusCode).toBe(404);
    expect(r.headers['x-codeworks-feature-off']).toBe('learning-dial');
  });

  it('on: reads the level, sets it only for the person, refuses bad input, and an assignment locks it', async () => {
    expect((await setGroup(app, t, 'edu', true)).statusCode).toBe(200);
    expect((await get(`/api/learning-dial/level?project=${q(proj)}`)).json()).toMatchObject({ level: 'just-do-it', source: 'default', files: [] });
    // a plain call with the login and CSRF token (not the person's browser) is refused
    const plain = await app.inject({ method: 'PUT', url: '/api/learning-dial/level', headers: { cookie: t.cookie, 'x-csrf-token': t.csrf }, payload: { project: proj, level: 'off' } });
    expect(plain.statusCode).toBe(403);
    expect((await get(`/api/learning-dial/level?project=${q(proj)}`)).json().level).toBe('just-do-it');
    expect((await featurePut(app, t, '/api/learning-dial/level', { project: proj, level: 'bogus' })).statusCode).toBe(400);
    expect((await featurePut(app, t, '/api/learning-dial/level', { project: proj, level: 'coach', files: '../x' })).statusCode).toBe(400);
    expect((await featurePut(app, t, '/api/learning-dial/level', { project: '/etc', level: 'coach' })).statusCode).toBe(400);
    const ok = await featurePut(app, t, '/api/learning-dial/level', { project: proj, level: 'coach', files: 'src/main.py\ntests/' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ level: 'coach', label: 'Coach', files: ['src/main.py', 'tests/'], source: 'project' });
    expect(ok.json().levels).toHaveLength(5);
    setAssignmentLevelSource(() => ({ level: 'off', files: [], from: 'Lab 2' }));
    expect((await featurePut(app, t, '/api/learning-dial/level', { project: proj, level: 'explain' })).statusCode).toBe(409);
    expect((await get(`/api/learning-dial/level?project=${q(proj)}`)).json()).toMatchObject({ level: 'off', source: 'assignment', from: 'Lab 2' });
    setAssignmentLevelSource(null);
  });

  it('the bridge route is not a window route: it needs the hook key', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/mod/learning-dial/check', headers: browserHeaders(t), payload: { sessionId: 'x', tool: 'Edit' } });
    expect([401, 403]).toContain(r.statusCode);
  });

  it('erases and exports the level with the project (Delete project, Take everything with me)', async () => {
    const { feature } = await import('../../src/features/learning-dial/index.js');
    const st = feature.stores![0];
    if (!st.perProject) throw new Error('per project');
    const files = await st.exportProject(t.ctx, proj);
    expect(files[0].path).toBe('learning-level.json');
    expect(JSON.parse(String(files[0].data))).toMatchObject({ level: 'coach' });
    await st.eraseProject(t.ctx, proj);
    expect(await st.exportProject(t.ctx, proj)).toEqual([]);
  });
});
