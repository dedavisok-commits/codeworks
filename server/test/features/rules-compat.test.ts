import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadFeatures, stopFeatures, featureProblems } from '../../src/features/loader.js';
import { compatReport } from '../../src/features/rules-compat/service.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders } from '../helpers/featureSwitch.js';

// Rules-file compatibility: AGENTS.md read only, which file Claude loads by default, the import line, the save trap, links,
// and the route's gates.   cd server && NODE_ENV=test npx vitest run test/features/rules-compat.test.ts

const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
let tmp: string; let proj: string; let home: string; let prev: string | undefined;
const put = (p: string, t: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrc-')));
  proj = path.join(tmp, 'work', 'shop'); home = path.join(tmp, 'home');
  fs.mkdirSync(proj, { recursive: true }); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  prev = process.env.CODEWORKS_TEST_CLAUDE_HOME; process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
});
afterEach(() => { if (prev === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prev; fs.rmSync(tmp, { recursive: true, force: true }); });
const rep = () => compatReport(proj, { stopAt: tmp });

describe('which file Claude loads', () => {
  it('AGENTS.md alone: read by default, and a new CLAUDE.md would hide it (the save trap)', () => {
    put(path.join(proj, 'AGENTS.md'), '# Shared\nRun the tests.\n');
    const r = rep();
    expect(r.loads.reads).toBe('AGENTS.md');
    expect(r.trap).toBe(true);
    expect(r.agents).toMatchObject({ state: 'ok', text: expect.stringContaining('Run the tests.') });
    expect(r.loads.line).toContain('2.1.277');
  });
  it('a CLAUDE.md hides AGENTS.md unless it imports it', () => {
    put(path.join(proj, 'AGENTS.md'), 'shared\n');
    put(path.join(proj, 'CLAUDE.md'), '# mine\n');
    let r = rep();
    expect(r).toMatchObject({ imports: false, trap: false, loads: { reads: 'CLAUDE.md' } });
    expect(r.loads.line).toContain('not AGENTS.md');
    put(path.join(proj, 'CLAUDE.md'), '# mine\n\n@AGENTS.md\n');
    r = rep();
    expect(r).toMatchObject({ imports: true, loads: { reads: 'both' } });
  });
  it('a CLAUDE.md in a folder above, .claude/CLAUDE.md or CLAUDE.local.md also hides it', () => {
    put(path.join(proj, 'AGENTS.md'), 'shared\n');
    put(path.join(tmp, 'work', 'CLAUDE.md'), 'above\n');
    expect(rep()).toMatchObject({ loads: { reads: 'CLAUDE.md' }, trap: false });
    fs.rmSync(path.join(tmp, 'work', 'CLAUDE.md'));
    expect(rep().loads.reads).toBe('AGENTS.md');
    put(path.join(proj, '.claude', 'CLAUDE.md'), 'x\n');
    expect(rep().loads.reads).toBe('CLAUDE.md');
    fs.rmSync(path.join(proj, '.claude'), { recursive: true });
    put(path.join(proj, 'CLAUDE.local.md'), 'x\n');
    expect(rep().loads.reads).toBe('CLAUDE.md');
  });
  it('the global ~/.claude/CLAUDE.md (and the second account\'s) is not a CLAUDE.md in or above the project', () => {
    const under = path.join(home, 'code', 'shop');
    put(path.join(under, 'AGENTS.md'), 'shared\n');
    put(path.join(home, '.claude', 'CLAUDE.md'), 'global rules\n');
    put(path.join(home, '.claude2', 'CLAUDE.md'), 'other account\n');
    let r = compatReport(under, { stopAt: tmp });
    expect(r.claudeFiles).toEqual([]);
    expect(r).toMatchObject({ loads: { reads: 'AGENTS.md' }, trap: true });
    // a CLAUDE.md of the project's own folders above it still counts
    put(path.join(home, 'code', 'CLAUDE.md'), 'above\n');
    r = compatReport(under, { stopAt: tmp });
    expect(r.claudeFiles).toEqual([path.join(home, 'code', 'CLAUDE.md')]);
    expect(r.loads.reads).toBe('CLAUDE.md');
    // and a CLAUDE.md right in the home folder is an ordinary ancestor file (only the config folder's is the global one)
    fs.rmSync(path.join(home, 'code', 'CLAUDE.md'));
    put(path.join(home, 'CLAUDE.md'), 'home level\n');
    expect(compatReport(under, { stopAt: tmp }).claudeFiles).toEqual([path.join(home, 'CLAUDE.md')]);
  });
  it('an @AGENTS.md line in .claude/CLAUDE.md or CLAUDE.local.md counts as the import', () => {
    put(path.join(proj, 'AGENTS.md'), 'shared\n');
    put(path.join(proj, '.claude', 'CLAUDE.md'), '@AGENTS.md\n');
    expect(rep()).toMatchObject({ imports: true, loads: { reads: 'both' } });
    fs.rmSync(path.join(proj, '.claude'), { recursive: true });
    put(path.join(proj, 'CLAUDE.local.md'), 'x\n@AGENTS.md\n');
    expect(rep().imports).toBe(true);
  });
  it('AGENTS.md and CLAUDE.md as one file get a line of their own', () => {
    put(path.join(proj, 'CLAUDE.md'), 'one\n');
    fs.symlinkSync('CLAUDE.md', path.join(proj, 'AGENTS.md'));
    const r = rep();
    expect(r.agents.state).toBe('same-file');
    expect(r.loads.line).toContain('one file');
    expect(r.trap).toBe(false);
  });
  it('neither file; the import in a code span is not an import', () => {
    expect(rep().loads.reads).toBe('neither');
    put(path.join(proj, 'AGENTS.md'), 'a\n'); put(path.join(proj, 'CLAUDE.md'), 'see `@AGENTS.md` for more\n');
    expect(rep().imports).toBe(false);
  });
  it('notes that a setting for the loader exists, without interpreting it', () => {
    put(path.join(proj, 'AGENTS.md'), 'a\n');
    put(path.join(home, '.claude', 'settings.json'), JSON.stringify({ pluginConfigs: { 'cc-plugin-agents-md@builtin': { x: 1 } } }));
    const r = rep();
    expect(r.settingPresent).toBe(true);
    expect(r.loads.line).toContain('not read here');
  });
});

describe('reading AGENTS.md', () => {
  it('masks a key, refuses a link elsewhere, a huge file, and says same file for a link between the two', () => {
    put(path.join(proj, 'AGENTS.md'), `use ${KEY} here\n`);
    expect(JSON.stringify(rep())).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    fs.rmSync(path.join(proj, 'AGENTS.md'));
    put(path.join(tmp, 'other.md'), 'PRIVATE');
    fs.symlinkSync(path.join(tmp, 'other.md'), path.join(proj, 'AGENTS.md'));
    const r = rep();
    expect(r.agents.state).toBe('not-a-file');
    expect(JSON.stringify(r)).not.toContain('PRIVATE');
    fs.rmSync(path.join(proj, 'AGENTS.md'));
    put(path.join(proj, 'CLAUDE.md'), 'one file\n');
    fs.symlinkSync('CLAUDE.md', path.join(proj, 'AGENTS.md'));
    expect(rep().agents.state).toBe('same-file');
    fs.rmSync(path.join(proj, 'AGENTS.md')); fs.rmSync(path.join(proj, 'CLAUDE.md'));
    put(path.join(proj, 'AGENTS.md'), 'one file\n');
    fs.symlinkSync('AGENTS.md', path.join(proj, 'CLAUDE.md'));
    expect(rep().agents.state).toBe('same-file');
    fs.rmSync(path.join(proj, 'CLAUDE.md')); fs.rmSync(path.join(proj, 'AGENTS.md'));
    put(path.join(proj, 'AGENTS.md'), 'x'.repeat(300 * 1024));
    expect(rep().agents).toMatchObject({ state: 'too-large', text: null });
  });
});

describe('the route', () => {
  let t: TestCtx; let app: FastifyInstance; let root: string; let p: string;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrcr-')));
    p = path.join(root, 'shop'); put(path.join(p, 'AGENTS.md'), 'shared\n'); fs.mkdirSync(path.join(p, '.git'));
    t = makeCtx([root]);
    const f = await loadFeatures(t.ctx);
    expect(featureProblems().filter((x) => x.includes('rules-compat'))).toEqual([]);
    app = await buildApp(t.ctx, [f.routes]);
  });
  afterAll(async () => { await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const get = (q: string, h = true) => app.inject({ method: 'GET', url: `/api/rules-compat${q}`, ...(h ? { headers: browserHeaders(t) } : {}) });
  it('answers for a project folder; refuses relative, outside and root folders; needs the login', async () => {
    const ok = await get(`?project=${encodeURIComponent(p)}`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().agents.text).toContain('shared');
    for (const q of ['', '?project=rel', `?project=${encodeURIComponent(os.tmpdir())}`, `?project=${encodeURIComponent(root)}`]) expect((await get(q)).statusCode).toBe(400);
    expect([401, 403]).toContain((await get(`?project=${encodeURIComponent(p)}`, false)).statusCode);
  });
});
