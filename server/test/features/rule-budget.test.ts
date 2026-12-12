import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadFeatures, stopFeatures, featureProblems } from '../../src/features/loader.js';
import { buildBudget, dupKey, importsOf, npmScriptsOf, pathCandidate, readUnder } from '../../src/features/rule-budget/budget.js';
import { makeCtx, type TestCtx } from '../testctx.js';
import { browserHeaders } from '../helpers/featureSwitch.js';
import { expectFast } from '../helpers/timing.js';

// Rule budget: the files it counts, the memory index cut-off, duplicates, the two stale-line checks, sections that say they spread to every folder (no different from any other since 2026-12-05),
// the reading refusals (links, huge files, imports that leave the folder), a 1 MB timing check, and the route's gates.
// cd server && NODE_ENV=test npx vitest run test/features/rule-budget.test.ts

const KEY = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('-');
const PROTECTED = '## Hard rule\n\nThis rule spreads to every folder and must be kept word for word.\nNever do the forbidden thing under any circumstance.\n';

let tmp: string;
let proj: string;
let home: string;
let prevHome: string | undefined;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrb-')));
  proj = path.join(tmp, 'work', 'shop');
  home = path.join(tmp, 'home');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME;
  process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
});
afterEach(() => {
  if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
  fs.rmSync(tmp, { recursive: true, force: true });
});
const put = (rel: string, text: string) => { fs.mkdirSync(path.dirname(rel), { recursive: true }); fs.writeFileSync(rel, text); };
const budget = () => buildBudget(proj, { stopAt: tmp });
const memDir = () => path.join(home, '.claude', 'projects', proj.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');

describe('the file list and the cost', () => {
  it('lists the project, local, rules, ancestor and global files with lines, bytes and about-tokens', () => {
    put(path.join(proj, 'CLAUDE.md'), 'a'.repeat(399) + '\nline two is here\n');
    put(path.join(proj, 'CLAUDE.local.md'), 'local note for this machine\n');
    put(path.join(proj, '.claude', 'rules', 'style.md'), 'Use two spaces for indents everywhere.\n');
    put(path.join(proj, '.claude', 'rules', 'ui.md'), '---\npaths:\n  - "web/**"\n---\nOnly for the web folder files.\n');
    put(path.join(tmp, 'work', 'CLAUDE.md'), 'ancestor rule text here\n');
    put(path.join(home, '.claude', 'CLAUDE.md'), 'global rule text\n');
    const r = buildBudget(proj, { stopAt: tmp, globalMd: path.join(home, '.claude', 'CLAUDE.md') });
    const by = Object.fromEntries(r.files.map((f) => [f.label, f]));
    expect(by['CLAUDE.md']).toMatchObject({ kind: 'project', load: 'always', lines: 2, editor: 'claude-md' });
    expect(by['CLAUDE.md'].tokens).toBe(Math.ceil(by['CLAUDE.md'].bytes / 4));
    expect(by['CLAUDE.local.md']).toMatchObject({ kind: 'local', load: 'always' });
    expect(by['.claude/rules/style.md']).toMatchObject({ kind: 'rule', load: 'always' });
    expect(by['.claude/rules/ui.md']).toMatchObject({ kind: 'rule', load: 'on demand' });
    expect(by[path.join(tmp, 'work', 'CLAUDE.md')].kind).toBe('ancestor');
    expect(by['~/.claude/CLAUDE.md'].kind).toBe('global');
    const always = r.files.filter((f) => f.load === 'always');
    expect(r.total.tokens).toBe(always.reduce((a, f) => a + f.tokens, 0));
    expect(r.onDemand.files).toBe(1);
    expect(r.formula).toContain('÷ 4');
  });

  it('follows @ imports up to four hops, only inside the folder, and says what it did not count', () => {
    put(path.join(proj, 'CLAUDE.md'), 'See @docs/a.md for more.\nOutside: @../../secret.md and @/etc/hosts and `@docs/code.md`\n');
    put(path.join(proj, 'docs', 'a.md'), 'level one imports @b.md\n');
    put(path.join(proj, 'docs', 'b.md'), '@c.md\n');
    put(path.join(proj, 'docs', 'c.md'), '@d.md\n');
    put(path.join(proj, 'docs', 'd.md'), '@e.md\n');
    put(path.join(proj, 'docs', 'e.md'), 'too deep\n');
    put(path.join(proj, 'docs', 'code.md'), 'in code span, not an import\n');
    put(path.join(tmp, 'secret.md'), 'must not be read');
    const r = budget();
    const labels = r.files.map((f) => f.label);
    expect(labels).toEqual(expect.arrayContaining(['docs/a.md', 'docs/b.md', 'docs/c.md', 'docs/d.md']));
    expect(labels).not.toContain('docs/e.md');
    expect(labels).not.toContain('docs/code.md');
    expect(labels.some((l) => l.includes('secret'))).toBe(false);
    expect(r.notes.join(' ')).toContain('leaves its folder');
    expect(r.notes.join(' ')).toContain('/etc/hosts');
  });
});

describe('reading refusals', () => {
  it('never opens a link, a folder where a file should be, or a file over the size read; a huge file still counts by size', () => {
    put(path.join(tmp, 'elsewhere.md'), 'secret target\n');
    fs.symlinkSync(path.join(tmp, 'elsewhere.md'), path.join(proj, 'CLAUDE.md'));
    put(path.join(proj, 'CLAUDE.local.md'), 'x'.repeat(300 * 1024));
    fs.mkdirSync(path.join(proj, '.claude', 'CLAUDE.md'), { recursive: true });
    const r = budget();
    const link = r.files.find((f) => f.label === 'CLAUDE.md')!;
    expect(link.lines).toBe(0);
    expect(link.note).toContain('link');
    const big = r.files.find((f) => f.label === 'CLAUDE.local.md')!;
    expect(big.note).toContain('KB');
    expect(big.tokens).toBe(Math.ceil(300 * 1024 / 4));
    expect(r.files.find((f) => f.label === '.claude/CLAUDE.md')!.note).toContain('not a plain file');
    expect(JSON.stringify(r)).not.toContain('secret target');
  });
  it('a link in the middle of a path is refused (readUnder)', () => {
    fs.mkdirSync(path.join(tmp, 'real'));
    put(path.join(tmp, 'real', 'x.md'), 'hi');
    fs.symlinkSync(path.join(tmp, 'real'), path.join(proj, 'linked'));
    expect(readUnder(proj, ['linked', 'x.md'], 1000)).toMatchObject({ why: expect.stringContaining('link') });
    expect(readUnder(proj, ['nothing.md'], 1000)).toBeNull();
  });
  it('a rules folder that is a link is not walked', () => {
    put(path.join(tmp, 'outside', 'r.md'), 'outside rule text\n');
    fs.mkdirSync(path.join(proj, '.claude'));
    fs.symlinkSync(path.join(tmp, 'outside'), path.join(proj, '.claude', 'rules'));
    expect(budget().files.some((f) => f.label.includes('r.md'))).toBe(false);
  });
});

describe('the memory index cut-off', () => {
  it('counts only the first 200 lines and lists the entries past the cut', () => {
    const lines = Array.from({ length: 230 }, (_, i) => `- [Entry ${i + 1}](entry-${i + 1}.md) — hook ${i + 1}`);
    put(path.join(memDir(), 'MEMORY.md'), lines.join('\n') + '\n');
    put(path.join(memDir(), 'entry-1.md'), 'topic');
    const r = budget();
    expect(r.memoryIndex).toMatchObject({ lines: 230, loadedLines: 200, cut: true, pastCut: 30 });
    const past = r.findings.filter((f) => f.kind === 'past-cut');
    expect(past).toHaveLength(30);
    expect(past[0]).toMatchObject({ line: 201, open: { where: 'memory', file: 'entry-201.md' } });
    const idx = r.files.find((f) => f.kind === 'memory-index')!;
    expect(idx.tokens).toBeLessThan(Math.ceil(r.memoryIndex!.bytes / 4));
    // The row and "Total per request" count the part that loads, not the whole file (that stays in memoryIndex).
    expect(idx).toMatchObject({ lines: r.memoryIndex!.loadedLines, bytes: r.memoryIndex!.loadedBytes });
    expect(r.total.lines).toBe(r.files.filter((f) => f.load === 'always').reduce((a, f) => a + f.lines, 0));
    expect(r.memoryIndex!.bytes).toBeGreaterThan(idx.bytes);
    expect(r.files.find((f) => f.kind === 'memory-topics')).toMatchObject({ load: 'on demand' });
  });
  it('cuts at 25 KB when the lines are long', () => {
    const lines = Array.from({ length: 100 }, (_, i) => `- [E${i}](e${i}.md) — ${'w'.repeat(500)}`);
    put(path.join(memDir(), 'MEMORY.md'), lines.join('\n') + '\n');
    const r = budget();
    expect(r.memoryIndex!.loadedBytes).toBeLessThanOrEqual(25 * 1024);
    expect(r.memoryIndex!.loadedLines).toBeLessThan(100);
    expect(r.memoryIndex!.cut).toBe(true);
  });
  it('no cut for a short index, and none when there is no memory', () => {
    put(path.join(memDir(), 'MEMORY.md'), '- [A](a.md) — one\n');
    expect(budget().memoryIndex).toMatchObject({ cut: false, pastCut: 0 });
    fs.rmSync(path.join(home, '.claude', 'projects'), { recursive: true });
    expect(budget().memoryIndex).toBeNull();
  });
});

describe('duplicates', () => {
  it('lists a repeated line across files (case and spacing ignored) with where else it is', () => {
    put(path.join(proj, 'CLAUDE.md'), 'Always run the full test suite before you commit.\nSome other unique line about the project.\n');
    put(path.join(tmp, 'work', 'CLAUDE.md'), '  always RUN the full   test suite before you commit.  \n');
    const d = budget().findings.filter((f) => f.kind === 'duplicate');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ file: 'CLAUDE.md', line: 1, open: { where: 'claude-md', line: 1 } });
    expect(d[0].also).toEqual([{ file: path.join(tmp, 'work', 'CLAUDE.md'), line: 1 }]);
  });
  it('ignores short lines, headings, fences and code blocks', () => {
    put(path.join(proj, 'CLAUDE.md'), '# A heading that repeats here\nshort\n```\nnpm run build the whole thing now\n```\n');
    put(path.join(tmp, 'work', 'CLAUDE.md'), '# A heading that repeats here\nshort\n```\nnpm run build the whole thing now\n```\n');
    expect(budget().findings.filter((f) => f.kind === 'duplicate')).toEqual([]);
  });
  it('a section that says it spreads to every folder is no different any more: its repeats are listed like any other', () => {
    put(path.join(proj, 'CLAUDE.md'), `# shop\n\n${PROTECTED}`);
    put(path.join(tmp, 'work', 'CLAUDE.md'), `# work\n\n${PROTECTED}`);
    const r = budget();
    expect(r.findings.filter((f) => f.kind === 'duplicate').length).toBeGreaterThanOrEqual(2);
    expect(r.protectedRepeats).toEqual({ lines: 0, files: [] }); // kept, always empty, for tabs loaded before the deploy
  });
  it('a key on a flagged line is masked in what is shown', () => {
    put(path.join(proj, 'CLAUDE.md'), `Use the key ${KEY} for the calls here.\n`);
    put(path.join(tmp, 'work', 'CLAUDE.md'), `Use the key ${KEY} for the calls here.\n`);
    const out = JSON.stringify(budget());
    expect(out).not.toContain(KEY);
    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });
});

describe('stale lines', () => {
  it('flags a backticked path that is not in the project and an npm script package.json lacks; leaves the rest alone', () => {
    put(path.join(proj, 'package.json'), JSON.stringify({ scripts: { build: 'x', 'test:unit': 'y' } }));
    put(path.join(proj, 'src', 'real.ts'), '');
    put(path.join(proj, 'CLAUDE.md'), [
      'Code is in `src/real.ts` and `src/gone.ts`.',
      'Run `npm run build` then `npm run deploy` and `npm run test:unit`.',
      'Placeholders `src/<name>.ts`, `*.md`, `example.com`, `/abs/path.ts`, `../up/x.md`, `a b.ts` are skipped.',
      '```',
      'see `src/in-fence.ts`',
      '```',
    ].join('\n') + '\n');
    const f = budget().findings;
    expect(f.filter((x) => x.kind === 'missing-path').map((x) => x.why)).toEqual(['src/gone.ts was not found in this project.']);
    expect(f.filter((x) => x.kind === 'missing-script').map((x) => x.why)).toEqual(['package.json has no script named deploy.']);
    expect(f.find((x) => x.kind === 'missing-path')).toMatchObject({ line: 1, open: { where: 'claude-md', line: 1 } });
  });
  it('does not follow a link on the way: a path through a linked folder is not judged', () => {
    fs.mkdirSync(path.join(tmp, 'real'));
    fs.symlinkSync(path.join(tmp, 'real'), path.join(proj, 'lnk'));
    put(path.join(proj, 'CLAUDE.md'), 'See `lnk/missing.ts` here.\n');
    expect(budget().findings).toEqual([]);
  });
  it('no package.json means no script check; a path in a section that says it spreads to every folder is checked like any other', () => {
    put(path.join(proj, 'CLAUDE.md'), `Run \`npm run nothing\` now.\n\n${PROTECTED.replace('forbidden thing', 'thing in `src/missing.ts`')}`);
    expect(budget().findings.map((f) => f.kind)).toEqual(['missing-path']);
  });
});

describe('imports are held to the lock lists', () => {
  it('never reads dot folders or files through @ imports (project, subfolder, ancestor, global)', () => {
    put(path.join(proj, '.ssh', 'k.md'), 'TOPSECRET-ssh\n');
    put(path.join(proj, 'sub', '.ssh', 'k.md'), 'TOPSECRET-sub\n');
    put(path.join(home, '.claude', '.credentials.json'), 'TOPSECRET-cred\n');
    put(path.join(home, '.claude', 'nested', 'n.md'), 'TOPSECRET-nested\n');
    put(path.join(tmp, 'work', 'deeper', 'd.md'), 'TOPSECRET-deeper\n');
    put(path.join(proj, 'CLAUDE.md'), 'Keys @.ssh/k.md and @sub/.ssh/k.md and @sub/CLAUDE.md here\n');
    put(path.join(proj, 'sub', 'CLAUDE.md'), 'Up @../.ssh/k.md\n');
    put(path.join(proj, '.claude', 'CLAUDE.md'), 'Up @../.ssh/k.md and @rules/ok.md\n');
    put(path.join(proj, '.claude', 'rules', 'ok.md'), 'an allowed project claude import line\n');
    put(path.join(tmp, 'work', 'CLAUDE.md'), 'Deeper @deeper/d.md\n');
    put(path.join(home, '.claude', 'CLAUDE.md'), 'Cred @~/.claude/.credentials.json and @nested/n.md and @~/.claude/.credentials.json\n');
    const r = buildBudget(proj, { stopAt: tmp, globalMd: path.join(home, '.claude', 'CLAUDE.md') });
    const out = JSON.stringify(r);
    expect(out).not.toContain('TOPSECRET');
    const labels = r.files.map((f) => f.label);
    expect(labels).toContain('sub/CLAUDE.md');
    expect(labels).toContain('.claude/rules/ok.md');
    expect(labels.some((l) => l.includes('.ssh') || l.includes('credentials') || l.includes('nested') || l.includes('deeper'))).toBe(false);
    const notes = r.notes.join('\n');
    expect(notes).toContain('hidden files and folders are not followed');
    expect(notes).toContain('only top-level .md files of ~/.claude are followed');
    expect(notes).toContain('only files directly in that folder are followed');
  });
  it('a path in a file outside the project is not judged missing; the project\'s own is', () => {
    put(path.join(tmp, 'work', 'CLAUDE.md'), 'See `src/nowhere.ts` for this.\n');
    put(path.join(proj, 'CLAUDE.md'), 'See `src/nowhere.ts` for that.\n');
    const f = budget().findings.filter((x) => x.kind === 'missing-path');
    expect(f.map((x) => x.file)).toEqual(['CLAUDE.md']);
  });
  it('notes are masked', () => {
    put(path.join(proj, 'CLAUDE.md'), `Take @/${KEY}/x.md now\n`);
    expect(JSON.stringify(budget())).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });
});

describe('small parts', () => {
  it('helpers', () => {
    expect(importsOf('see @docs/a.md and (@b.md) and me@x.com and `@c.md`')).toEqual(['docs/a.md', 'b.md']);
    expect(pathCandidate('./src/a.ts')).toEqual(['src', 'a.ts']);
    expect(pathCandidate('src/a.exe')).toBeNull();
    expect(npmScriptsOf('npm run build -- --x')).toEqual(['build']);
    expect(dupKey('too short')).toBeNull();
    expect(dupKey('  Hello   WORLD this is a long enough line  ')).toBe('hello world this is a long enough line');
  });
  it('1 MB of text is quick (no quadratic pattern)', () => {
    const line = 'Run `npm run build` and see `src/a.ts` @docs/x.md and a long ordinary sentence of text goes here ok.\n';
    const text = line.repeat(Math.ceil((1024 * 1024) / line.length)).slice(0, 250 * 1024);
    put(path.join(proj, 'CLAUDE.md'), text);
    put(path.join(proj, 'CLAUDE.local.md'), text);
    put(path.join(proj, '.claude', 'CLAUDE.md'), text);
    put(path.join(proj, 'package.json'), '{"scripts":{"build":"x"}}');
    expectFast('budget over about 750 KB', () => budget(), 3000);
    const longLine = '`' + 'a'.repeat(200000) + '` ' + '@'.repeat(100000) + '\n';
    put(path.join(proj, 'CLAUDE.md'), longLine.repeat(1));
    expectFast('budget over very long lines', () => budget(), 1500);
  });
});

describe('the route', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  let p: string;
  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrbr-')));
    p = path.join(root, 'shop');
    fs.mkdirSync(path.join(p, '.git'), { recursive: true });
    fs.writeFileSync(path.join(p, 'CLAUDE.md'), 'Always run the tests before you commit anything.\n');
    t = makeCtx([root]);
    const f = await loadFeatures(t.ctx);
    expect(featureProblems().filter((x) => x.includes('rule-budget'))).toEqual([]);
    app = await buildApp(t.ctx, [f.routes]);
  });
  afterAll(async () => { await stopFeatures(); await app.close(); await t.cleanup(); fs.rmSync(root, { recursive: true, force: true }); });
  const get = (q: string) => app.inject({ method: 'GET', url: `/api/rule-budget${q}`, headers: browserHeaders(t) });

  it('answers for a project folder, and refuses a missing, relative, outside, root or locked folder', async () => {
    const ok = await get(`?project=${encodeURIComponent(p)}`);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().files[0]).toMatchObject({ label: 'CLAUDE.md' });
    expect((await get('')).statusCode).toBe(400);
    expect((await get('?project=relative/x')).statusCode).toBe(400);
    expect((await get(`?project=${encodeURIComponent(tmpdirOutside())}`)).statusCode).toBe(400);
    expect((await get(`?project=${encodeURIComponent(root)}`)).statusCode).toBe(400);
    // A folder inside the project is read as the project itself, never as that folder (.git is not looked into).
    const inner = await get(`?project=${encodeURIComponent(path.join(p, '.git'))}`);
    expect(inner.statusCode === 200 ? inner.json().project : 'refused').toBe(inner.statusCode === 200 ? p : 'refused');
  });
  it('needs the login', async () => {
    const r = await app.inject({ method: 'GET', url: `/api/rule-budget?project=${encodeURIComponent(p)}` });
    expect([401, 403]).toContain(r.statusCode);
  });
  it('a link to a folder outside the project roots is judged by its real path', async () => {
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwrbo-')));
    try {
      fs.symlinkSync(out, path.join(root, 'sneaky'));
      expect((await get(`?project=${encodeURIComponent(path.join(root, 'sneaky'))}`)).statusCode).toBe(400);
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  });
});
function tmpdirOutside(): string { return os.tmpdir(); }
