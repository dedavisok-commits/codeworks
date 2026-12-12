import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import newProjectRoutes from '../src/routes/newProject.js';
import {
  addMemories, buildClaudeMd, createProject, ensureGitIdentity, fallbackGitIdentity, frontmatterValue, memoryDirFor, memoryFileText, parseSections, projectNameProblem, readClaudeMd, readMemories,
  saveClaudeMd, validateEntry,
} from '../src/services/newProject.js';
import { listProjectDirs } from '../src/services/projects.js';
import { setEditionForTests } from '../src/profile/index.js';
import { setRefreshRunnerForTests, setRulesIndexForTests } from '../src/services/rulesIndex.js';
import { makeCtx, type TestCtx } from './testctx.js';

// A main CLAUDE.md shaped like the owner's: a title, a section about an off-limits place, ordinary sections, a sub-heading
// and a fenced block with a "## " line inside it (not a section).
const MAIN = `# this server — Standing Instructions

Intro text that is not a section.

## HARD RULE: Off limits (Sam, 2026-10-11)

Never touch the thing.

**This rule spreads to every folder.** Every folder Claude runs a session in must carry this section in its
CLAUDE.md, word for word.

## Snapshot before you start

    sudo snap

\`\`\`
## not a heading (inside a fence)
\`\`\`

### A sub-part
More snapshot text.

## Working style

- Verify first.
`;

let tmp: string;
/** Run fn with these environment variables set (undefined: unset), then put them back. */
async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const put = (v: Record<string, string | undefined>) => { for (const [k, x] of Object.entries(v)) { if (x === undefined) delete process.env[k]; else process.env[k] = x; } };
  put(vars);
  try { return await fn(); } finally { put(prev); }
}
/** Environment that makes every commit fail (a date git refuses), with no global config touched. */
// The first commit is made with signing off and hooks skipped (a new project's git config is never trusted), so the way to make
// it fail is a date git refuses.
const FAILING_COMMIT = { GIT_AUTHOR_DATE: 'not a date', GIT_COMMITTER_DATE: 'not a date' };
const noAccess = process.getuid?.() === 0; // root reads a 0000 file, so the unreadable case can't be made
beforeAll(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwnewproj-'))); });
afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('the main CLAUDE.md, in sections', () => {
  it('"## " sections with their sub-parts; fenced lines and the intro are not sections; none is required or copied on its own', () => {
    const s = parseSections(MAIN);
    expect(s[0].title).toMatch(/^HARD RULE: Off limits \(/);
    expect(s.slice(1).map((x) => x.title)).toEqual(['Snapshot before you start', 'Working style']);
    expect(s.map((x) => x.required)).toEqual([false, false, false]);
    expect(s[1].text).toContain('### A sub-part');
    expect(s[1].text).toContain('## not a heading (inside a fence)');
    expect(s[0].text.startsWith('## HARD RULE')).toBe(true);
    expect(s[0].id).toBe('hard-rule-off-limits-sam-2026-10-11');
  });

  it('the new CLAUDE.md: a title, the sections word for word, then Project notes', () => {
    const s = parseSections(MAIN);
    const md = buildClaudeMd('partsapp', [s[0], s[2]], '  Parts for the shop floor.  ');
    expect(md).toBe(`# partsapp\n\n${s[0].text.trimEnd()}\n\n${s[2].text.trimEnd()}\n\n## Project notes\n\nParts for the shop floor.\n`);
    expect(buildClaudeMd('x', [], '  ')).toBe('# x\n');
  });
});

describe('memory', () => {
  it("lives where Claude Code keeps a folder's memory", () => {
    expect(memoryDirFor('/srv/www/parts.app', '/home/u')).toBe('/home/u/.claude/projects/-srv-www-parts-app/memory');
  });

  it('entries are files with frontmatter and a line each in MEMORY.md; a taken name gets a number; nothing goes through a link', () => {
    const dir = path.join(tmp, 'mem', 'projects', '-x', 'memory');
    const files = addMemories(dir, [
      { name: 'Billing', description: 'Customers billed monthly', type: 'project', body: 'Monthly, net 30.' },
      { name: 'Billing', description: '', type: 'feedback', body: 'Ask before changing invoices.\nAlways.' },
    ]);
    expect(files).toEqual(['billing.md', 'billing-2.md']);
    expect(fs.readFileSync(path.join(dir, 'billing.md'), 'utf8')).toBe('---\nname: billing\ndescription: "Customers billed monthly"\nmetadata:\n  type: project\n---\n\nMonthly, net 30.\n');
    expect(fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8')).toBe('- [Billing](billing.md) — Customers billed monthly\n- [Billing](billing-2.md) — Ask before changing invoices. Always.\n');
    const back = readMemories(dir);
    expect(back.entries.map((e) => [e.file, e.name, e.type])).toEqual([['billing-2.md', 'billing', 'feedback'], ['billing.md', 'billing', 'project']]);
    expect(back.entries[1].description).toBe('Customers billed monthly');
    expect(back.entries.map((e) => e.title)).toEqual(['Billing', 'Billing']); // the titles from MEMORY.md, not the file slugs
    fs.symlinkSync('/etc/hostname', path.join(dir, 'evil.md'));
    expect(readMemories(dir).entries.map((e) => e.file)).not.toContain('evil.md');
    fs.rmSync(path.join(dir, 'MEMORY.md'));
    fs.symlinkSync(path.join(tmp, 'elsewhere.md'), path.join(dir, 'MEMORY.md'));
    expect(() => addMemories(dir, [{ name: 'x', description: '', type: 'project', body: 'y' }])).toThrow(/link/);
    expect(fs.existsSync(path.join(tmp, 'elsewhere.md'))).toBe(false);
  });

  it('entries are checked: title and text needed, kind defaults to project, a newline cannot break the frontmatter', () => {
    expect(validateEntry({ name: ' ', body: 'x' })).toBe('Each memory entry needs a title');
    expect(validateEntry({ name: 'A', body: '  ' })).toBe('"A" needs some text');
    expect(validateEntry({ name: 'A', body: 'x', type: 'weird' })).toMatchObject({ type: 'project' });
  });

  it('quoted frontmatter reads back unescaped (descriptions are written JSON-quoted)', () => {
    const dir = path.join(tmp, 'quoted');
    addMemories(dir, [{ name: 'Say "hi" now', description: 'Never use the word "guess" \\ ever', type: 'feedback', body: 'x' }]);
    expect(readMemories(dir).entries[0]).toMatchObject({ description: 'Never use the word "guess" \\ ever', title: 'Say "hi" now' });
    expect(frontmatterValue('"say \\"hi\\""')).toBe('say "hi"');
    expect(frontmatterValue("'it''s'")).toBe("it's");
    expect(frontmatterValue('  plain words  ')).toBe('plain words');
    expect(frontmatterValue('"not \\x json"')).toBe('not \\x json'); // a bad escape: just the quotes off
    expect(frontmatterValue('"')).toBe('"');
    expect(memoryFileText({ name: 'A', description: 'line\n---\nname: evil', type: 'user', body: 'x' })).toContain('description: "line --- name: evil"');
  });
});

describe('making a project', () => {
  it('folder, CLAUDE.md, git with a first commit, and memory (only the ticked section; no automatic memory); an existing folder is refused', async () => {
    const root = path.join(tmp, 'www'); fs.mkdirSync(root);
    const home = path.join(tmp, 'home');
    const sections = parseSections(MAIN);
    const r = await createProject({ root, name: 'partsapp', optional: ['working-style'], notes: 'Parts.', memories: [{ name: 'Bins', description: '', type: 'project', body: 'Bins are numbered.' }] }, sections, home);
    expect(r.dir).toBe(path.join(root, 'partsapp'));
    const md = fs.readFileSync(path.join(r.dir, 'CLAUDE.md'), 'utf8');
    expect(md).toBe(r.claudeMd);
    expect(md).toContain(sections[2].text.trimEnd()); // word for word
    expect(md).not.toContain('## HARD RULE'); // nothing is copied on its own
    expect(md).not.toContain('## Snapshot before you start');
    expect(md).toMatch(/## Project notes\n\nParts\.\n$/);
    expect(r.memory).toEqual(['bins.md']); // only the entry that was typed
    expect(fs.readdirSync(memoryDirFor(r.dir, home)).sort()).toEqual(['MEMORY.md', 'bins.md']);
    if (r.commit) {
      expect(execFileSync('git', ['log', '--format=%s'], { cwd: r.dir, encoding: 'utf8' }).trim()).toBe('New project: CLAUDE.md');
      expect(execFileSync('git', ['status', '--porcelain'], { cwd: r.dir, encoding: 'utf8' })).toBe('');
    }
    await expect(createProject({ root, name: 'partsapp', optional: [], notes: '', memories: [] }, sections, home)).rejects.toThrow(/already exists/);
    await expect(createProject({ root, name: '../etc', optional: [], notes: '', memories: [] }, sections, home)).rejects.toThrow(/letters, numbers/);
    await expect(createProject({ root, name: '.hidden', optional: [], notes: '', memories: [] }, sections, home)).rejects.toThrow(/letters, numbers/);
    expect(r.gitError).toBe(r.commit ? null : expect.any(String));
  });

  it('names the project list skips (vendor, node_modules) are refused, so a made project always shows', async () => {
    const root = path.join(tmp, 'skipnames'); fs.mkdirSync(root);
    for (const name of ['vendor', 'node_modules']) {
      expect(projectNameProblem(name)).toMatch(/project list skips/);
      await expect(createProject({ root, name, optional: [], notes: '', memories: [] }, [], path.join(tmp, 'skiphome'))).rejects.toThrow(/project list skips/);
      expect(fs.existsSync(path.join(root, name))).toBe(false);
    }
    // Checked against the scanner itself: every name it skips is refused (so every allowed name shows in the list).
    const names = ['vendor', 'node_modules', 'lost+found', 'Vendor', 'partsapp', 'parts.app', 'a_b-c', '.hidden', '-x'];
    for (const n of names) fs.mkdirSync(path.join(root, n));
    const listed = listProjectDirs([root]).map((x) => x.name);
    expect(names.filter((n) => !listed.includes(n)).sort()).toEqual(['.hidden', 'lost+found', 'node_modules', 'vendor']);
    for (const n of names) if (!listed.includes(n)) expect([n, projectNameProblem(n)]).toEqual([n, expect.any(String)]);
  });

  it("the memory folder is never shared: a folder beside it with the same memory name, or memory already there, is refused before anything is made", async () => {
    const root = path.join(tmp, 'clash'); fs.mkdirSync(root);
    const home = path.join(tmp, 'clashhome');
    const sections = parseSections(MAIN);
    const first = await createProject({ root, name: 'parts-app', optional: [], notes: '', memories: [{ name: 'Bins', description: '', type: 'project', body: 'Bins.' }] }, sections, home);
    const mem = memoryDirFor(first.dir, home);
    const before = fs.readFileSync(path.join(mem, 'MEMORY.md'), 'utf8');
    for (const name of ['parts_app', 'parts.app']) {
      await expect(createProject({ root, name, optional: [], notes: '', memories: [{ name: 'Mine', description: '', type: 'project', body: 'x' }] }, sections, home))
        .rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining(`${first.dir} already uses it`) });
      expect(fs.existsSync(path.join(root, name))).toBe(false);
    }
    expect(fs.readFileSync(path.join(mem, 'MEMORY.md'), 'utf8')).toBe(before);
    expect(fs.readdirSync(mem).sort()).toEqual(['MEMORY.md', 'bins.md']);
    // A folder beside it with no memory yet: its sessions would load what the new project adds.
    fs.mkdirSync(path.join(root, 'bin-tool'));
    await expect(createProject({ root, name: 'bin_tool', optional: [], notes: '', memories: [] }, sections, home)).rejects.toThrow(`${path.join(root, 'bin-tool')} already uses it`);
    expect(fs.existsSync(memoryDirFor(path.join(root, 'bin-tool'), home))).toBe(false);
    // Memory left behind by a removed project (or a folder elsewhere with the same name there).
    const left = memoryDirFor(path.join(root, 'gone'), home); fs.mkdirSync(left, { recursive: true }); fs.writeFileSync(path.join(left, 'MEMORY.md'), '- old\n');
    await expect(createProject({ root, name: 'gone', optional: [], notes: '', memories: [] }, sections, home)).rejects.toThrow(/already exists/);
    expect(fs.existsSync(path.join(root, 'gone'))).toBe(false);
    expect(fs.readFileSync(path.join(left, 'MEMORY.md'), 'utf8')).toBe('- old\n');
    // A folder that has had sessions (transcripts) but no memory/ yet: its ~/.claude/projects folder is there.
    const talked = path.dirname(memoryDirFor(path.join(root, 'talked'), home)); fs.mkdirSync(talked, { recursive: true }); fs.writeFileSync(path.join(talked, 's.jsonl'), '{}\n');
    await expect(createProject({ root, name: 'talked', optional: [], notes: '', memories: [] }, sections, home)).rejects.toThrow(`memory and transcripts in ${talked}, and it already exists`);
    expect(fs.readdirSync(talked)).toEqual(['s.jsonl']);
  });

  it("an app one folder down never shares memory with a folder beside its parent (apphub/parts and apphub-parts)", async () => {
    const root = path.join(tmp, 'nested'); fs.mkdirSync(path.join(root, 'apphub'), { recursive: true });
    const home = path.join(tmp, 'nestedhome');
    for (const twin of ['apphub-parts', 'apphub.tools']) {
      fs.mkdirSync(path.join(root, twin)); // no sessions and no memory yet
      const name = twin.slice('apphub'.length + 1);
      await expect(createProject({ root: path.join(root, 'apphub'), name, optional: [], notes: '', memories: [] }, parseSections(MAIN), home))
        .rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining(`${path.join(root, twin)} already uses it`) });
      expect(fs.existsSync(path.join(root, 'apphub', name))).toBe(false);
    }
    expect(fs.existsSync(path.join(home, '.claude', 'projects'))).toBe(false);
    const ok = await createProject({ root: path.join(root, 'apphub'), name: 'other', optional: [], notes: '', memories: [] }, parseSections(MAIN), home);
    expect(ok.dir).toBe(path.join(root, 'apphub', 'other'));
  });

  it('a link in the memory path is refused before the folder is made; a failure after it removes only what this call made', async () => {
    const root = path.join(tmp, 'rollback'); fs.mkdirSync(root);
    const sections = parseSections(MAIN);
    // ~/.claude/projects is a link: refused before mkdir.
    const linkHome = path.join(tmp, 'linkhome'); fs.mkdirSync(path.join(linkHome, '.claude'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'elsewhere-projects'));
    fs.symlinkSync(path.join(tmp, 'elsewhere-projects'), path.join(linkHome, '.claude', 'projects'));
    await expect(createProject({ root, name: 'linked', optional: [], notes: '', memories: [] }, sections, linkHome)).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/is a link/) });
    expect(fs.existsSync(path.join(root, 'linked'))).toBe(false);
    expect(fs.readdirSync(path.join(tmp, 'elsewhere-projects'))).toEqual([]);
    // ~/.claude/projects is a plain file, so making the memory folder fails after the project folder is made.
    const fileHome = path.join(tmp, 'filehome'); fs.mkdirSync(path.join(fileHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(fileHome, '.claude', 'projects'), 'not a folder');
    await expect(createProject({ root, name: 'half', optional: [], notes: '', memories: [{ name: 'Bins', description: '', type: 'project', body: 'Bins.' }] }, sections, fileHome)).rejects.toThrow(/ENOTDIR|EEXIST/);
    expect(fs.existsSync(path.join(root, 'half'))).toBe(false);
    expect(fs.readFileSync(path.join(fileHome, '.claude', 'projects'), 'utf8')).toBe('not a folder');
    // MEMORY.md can't be written: the project folder and the memory folders this call made are removed, nothing else.
    const home = path.join(tmp, 'rbhome'); fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'projects', 'keep.txt'), 'keep');
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((a, b) => { if (String(b).endsWith('MEMORY.md')) throw Object.assign(new Error('EIO: disk said no'), { code: 'EIO' }); rename(a, b); });
    try {
      await expect(createProject({ root, name: 'again', optional: [], notes: '', memories: [{ name: 'Bins', description: '', type: 'project', body: 'Bins.' }] }, sections, home)).rejects.toThrow(/disk said no/);
    } finally { spy.mockRestore(); }
    expect(fs.existsSync(path.join(root, 'again'))).toBe(false);
    expect(fs.readdirSync(path.join(home, '.claude', 'projects'))).toEqual(['keep.txt']);
    // Nothing is left to block a second try.
    const ok = await createProject({ root, name: 'again', optional: [], notes: '', memories: [{ name: 'Bins', description: '', type: 'project', body: 'Bins.' }] }, sections, home);
    expect(ok.memory).toEqual(['bins.md']);
  });

  it('a failed git step leaves the project made and says why in gitError', async () => {
    const root = path.join(tmp, 'gitfail'); fs.mkdirSync(root);
    const home = path.join(tmp, 'gitfailhome');
    const r = await withEnv(FAILING_COMMIT, () => createProject({ root, name: 'nosign', optional: [], notes: '', memories: [] }, parseSections(MAIN), home));
    expect(r.commit).toBeNull();
    expect(r.gitError).toMatch(/^git commit failed: /);
    expect(fs.readFileSync(path.join(r.dir, 'CLAUDE.md'), 'utf8')).toBe(r.claudeMd);
    expect(r.memory).toEqual([]);
    const nogit = await withEnv({ PATH: path.join(tmp, 'no-such-bin') }, () => createProject({ root, name: 'nogit', optional: [], notes: '', memories: [] }, [], home));
    expect(nogit).toMatchObject({ commit: null, gitError: 'git init failed: git is not installed (or not on the PATH)' });
    expect(fs.existsSync(path.join(nogit.dir, 'CLAUDE.md'))).toBe(true);
  });

  it('CLAUDE.md saves never overwrite a change made on disk meanwhile', () => {
    const dir = path.join(tmp, 'save'); fs.mkdirSync(dir);
    const first = saveClaudeMd(dir, '# a', null);
    expect('hash' in first && readClaudeMd(dir).text).toBe('# a\n');
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# changed by someone else\n');
    const second = saveClaudeMd(dir, '# mine', 'hash' in first ? first.hash : null);
    expect(second).toEqual({ conflict: { state: 'ok', text: '# changed by someone else\n', hash: readClaudeMd(dir).hash } });
    expect(readClaudeMd(dir).text).toBe('# changed by someone else\n');
    expect(saveClaudeMd(dir, '# made as new', null)).toMatchObject({ conflict: { state: 'ok' } }); // "make it" never replaces one that is there
    fs.rmSync(path.join(dir, 'CLAUDE.md'));
    expect(saveClaudeMd(dir, '# mine', 'an-old-hash')).toEqual({ conflict: { state: 'missing', text: null, hash: null } }); // deleted meanwhile
    expect(fs.existsSync(path.join(dir, 'CLAUDE.md'))).toBe(false);
  });

  it('CLAUDE.md states: missing only when it is not there; too large, not a plain file or unreadable is never saved over', () => {
    const dir = path.join(tmp, 'states'); fs.mkdirSync(dir);
    const p = path.join(dir, 'CLAUDE.md');
    expect(readClaudeMd(dir)).toEqual({ state: 'missing', text: null, hash: null });
    const saved = saveClaudeMd(dir, '# new', null);
    expect(saved).toEqual({ hash: readClaudeMd(dir).hash });
    expect(readClaudeMd(dir)).toMatchObject({ state: 'ok', text: '# new\n' });
    expect(fs.readdirSync(dir)).toEqual(['CLAUDE.md']); // no temporary file left behind
    // A save the window could not open again (counted in bytes, as readClaudeMd does) is refused, and nothing changes.
    const okHash = readClaudeMd(dir).hash;
    expect(() => saveClaudeMd(dir, 'é'.repeat(140 * 1024), okHash)).toThrow(/too long/);
    expect(readClaudeMd(dir)).toMatchObject({ state: 'ok', text: '# new\n' });
    // A failed rename leaves the file as it was and no temporary file behind.
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw Object.assign(new Error('EIO: disk said no'), { code: 'EIO' }); });
    try { expect(() => saveClaudeMd(dir, '# other', okHash)).toThrow(/disk said no/); } finally { spy.mockRestore(); }
    expect(fs.readdirSync(dir)).toEqual(['CLAUDE.md']);
    expect(readClaudeMd(dir).text).toBe('# new\n');
    // Over 256 KB: there, but not shown; a save with no base (what the window sends for a file it couldn't show) is refused.
    const big = `# big\n${'x'.repeat(300 * 1024)}\n`;
    fs.writeFileSync(p, big);
    const tooBig = readClaudeMd(dir);
    expect(tooBig).toMatchObject({ state: 'too-large', text: null, hash: null });
    expect(tooBig.error).toMatch(/301 KB, more than the 256 KB/);
    expect(saveClaudeMd(dir, '# oops', null)).toEqual({ conflict: tooBig });
    expect(fs.readFileSync(p, 'utf8')).toBe(big);
    // A folder or a link named CLAUDE.md.
    fs.rmSync(p); fs.mkdirSync(p);
    expect(readClaudeMd(dir)).toMatchObject({ state: 'not-a-file', error: expect.stringMatching(/not a plain file/) });
    expect(saveClaudeMd(dir, '# oops', null)).toMatchObject({ conflict: { state: 'not-a-file' } });
    fs.rmSync(p, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'target.md'), 'elsewhere\n');
    fs.symlinkSync(path.join(tmp, 'target.md'), p);
    expect(readClaudeMd(dir)).toMatchObject({ state: 'not-a-file', error: expect.stringMatching(/link/) });
    expect(saveClaudeMd(dir, '# oops', null)).toMatchObject({ conflict: { state: 'not-a-file' } });
    expect(fs.readFileSync(path.join(tmp, 'target.md'), 'utf8')).toBe('elsewhere\n');
    fs.rmSync(p);
    if (!noAccess) { // unreadable (say root-owned 0600): there, so never treated as missing
      fs.writeFileSync(p, '# secret\n'); fs.chmodSync(p, 0o000);
      try {
        expect(readClaudeMd(dir)).toMatchObject({ state: 'unreadable', error: expect.stringMatching(/EACCES/) });
        expect(saveClaudeMd(dir, '# oops', null)).toMatchObject({ conflict: { state: 'unreadable' } });
      } finally { fs.chmodSync(p, 0o644); }
      expect(fs.readFileSync(p, 'utf8')).toBe('# secret\n');
    }
  });
});

describe('routes', () => {
  let t: TestCtx;
  let app: FastifyInstance;
  let root: string;
  const prevHome = process.env.CODEWORKS_TEST_CLAUDE_HOME;
  beforeAll(async () => {
    root = path.join(tmp, 'roots'); fs.mkdirSync(root);
    const home = path.join(tmp, 'rhome'); fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), MAIN);
    process.env.CODEWORKS_TEST_CLAUDE_HOME = home;
    t = makeCtx([root]);
    app = await buildApp(t.ctx, [newProjectRoutes]);
  });
  afterAll(async () => {
    await app.close(); await t.cleanup();
    if (prevHome === undefined) delete process.env.CODEWORKS_TEST_CLAUDE_HOME; else process.env.CODEWORKS_TEST_CLAUDE_HOME = prevHome;
  });
  const req = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown, more: Record<string, string> = {}) =>
    app.inject({ method, url, payload: payload as object, headers: { cookie: t.cookie, 'x-csrf-token': t.csrf, ...more } });

  it('template: the sections of the main CLAUDE.md and the project folders', async () => {
    const r = (await req('GET', '/api/projects/template')).json();
    expect(r.roots).toEqual([root]);
    expect(r.sections.map((s: { title: string; required: boolean }) => s.required)).toEqual([false, false, false]);
  });

  it("template: gives the rules index's pointer block a new CLAUDE.md gets near its top (null without an index)", async () => {
    expect((await req('GET', '/api/projects/template')).json().pointer).toBeNull();
    const block = '<!-- idxbox:pointer:start -->\nRules live in the index.\n<!-- idxbox:pointer:end -->';
    const f = path.join(tmp, 'route-index.md');
    fs.writeFileSync(f, `# Index\n\n${block}\n\nMore.\n`);
    setRulesIndexForTests({ pointerFile: f, marker: 'idxbox:pointer', refresh: ['/opt/idxbox/bin/idx', 'refresh'] });
    try { expect((await req('GET', '/api/projects/template')).json().pointer).toBe(block); } finally { setRulesIndexForTests(null); }
  });

  it("an e2e run's login: the template says no refresh will start, and none does for its project; another login's does", async () => {
    const f = path.join(tmp, 'route-index-run.md');
    fs.writeFileSync(f, '# Index\n\n<!-- idxbox:pointer:start -->\nRules live in the index.\n<!-- idxbox:pointer:end -->\n');
    const runs: string[][] = [];
    setRefreshRunnerForTests((_file, args) => { runs.push(args); });
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-x-1', sessionId: 'sid' });
    // A login CodeWorks' own sign-in didn't make, like the ones an e2e run mints (e2e/helpers.ts mintSessionId).
    const run = t.ctx.auth.createSession();
    t.ctx.db.prepare('UPDATE auth_sessions SET real_login = 0 WHERE id = ?').run(run.id);
    const marked = { cookie: `cw_sid=${run.id}`, 'x-csrf-token': run.csrf };
    try {
      expect((await req('GET', '/api/projects/template')).json().indexRefresh).toBe(false); // no index: nothing to refresh
      setRulesIndexForTests({ pointerFile: f, marker: 'idxbox:pointer', refresh: ['/opt/idxbox/bin/idx', 'refresh'] });
      expect((await req('GET', '/api/projects/template')).json().indexRefresh).toBe(true);
      expect((await req('GET', '/api/projects/template', undefined, marked)).json().indexRefresh).toBe(false);
      const made = await req('POST', '/api/projects/new', { root, name: 'runmarked', session: { snapshot: false } }, marked);
      expect(made.statusCode).toBe(200);
      expect(made.json().claudeMd).toContain('<!-- idxbox:pointer:start -->'); // it still gets the block
      expect(runs).toEqual([]);
      expect((await req('POST', '/api/projects/new', { root, name: 'notmarked', session: { snapshot: false } })).statusCode).toBe(200);
      expect(runs).toEqual([['/opt/idxbox/bin/idx', 'refresh']]);
    } finally { start.mockRestore(); setRulesIndexForTests(null); setRefreshRunnerForTests(null); }
  });

  it('new: makes the project and starts a session in it; refuses a folder outside the project folders or a bad name', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-demo-1', sessionId: 'sid' });
    try {
      expect((await req('POST', '/api/projects/new', { root: '/etc', name: 'demo' })).statusCode).toBe(400);
      expect((await req('POST', '/api/projects/new', { root, name: 'de mo' })).statusCode).toBe(400);
      expect((await req('POST', '/api/projects/new', { root, name: 'demo', memories: [{ name: '', body: 'x' }] })).statusCode).toBe(400);
      expect(fs.existsSync(path.join(root, 'demo'))).toBe(false); // nothing made when the request is refused
      const r = await req('POST', '/api/projects/new', { root, name: 'demo', optional: ['working-style'], notes: 'Hi', memories: [{ name: 'Rule', body: 'Be brief' }], session: { model: 'haiku', permissionMode: 'manual', snapshot: false } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ dir: path.join(root, 'demo'), tmux: 'cw-demo-1', sessionId: 'sid' });
      expect(r.json().gitError).toBe(r.json().commit ? null : expect.any(String));
      expect(start).toHaveBeenCalledWith(expect.objectContaining({ project: path.join(root, 'demo'), model: 'haiku', permissionMode: 'manual', snapshot: false }));
      expect((t.ctx.snapshot.projects as Array<{ path: string }>).some((p) => p.path === path.join(root, 'demo'))).toBe(true);
      // Rules & memory reads it back, saves CLAUDE.md with a base hash, adds memory.
      let rules = (await req('GET', `/api/projects/rules?project=${encodeURIComponent(path.join(root, 'demo'))}`)).json();
      expect(rules.claudeMd).toMatchObject({ state: 'ok', text: expect.stringContaining('## Project notes\n\nHi') });
      expect(rules.memory.entries.map((e: { name: string }) => e.name)).toEqual(['rule']);
      const saved = await req('PUT', '/api/projects/rules/claude-md', { project: path.join(root, 'demo'), text: `${rules.claudeMd.text}\nMore.`, baseHash: rules.claudeMd.hash });
      expect(saved.statusCode).toBe(200);
      expect((await req('PUT', '/api/projects/rules/claude-md', { project: path.join(root, 'demo'), text: 'stale', baseHash: rules.claudeMd.hash })).statusCode).toBe(409);
      expect((await req('POST', '/api/projects/rules/memory', { project: path.join(root, 'demo'), entries: [{ name: 'Later', body: 'Added later', type: 'reference' }] })).json()).toEqual({ files: ['later.md'] });
      rules = (await req('GET', `/api/projects/rules?project=${encodeURIComponent(path.join(root, 'demo'))}`)).json();
      expect(rules.memory.index).toContain('- [Later](later.md) — Added later');
      expect((await req('GET', `/api/projects/rules?project=${encodeURIComponent('/etc')}`)).statusCode).toBe(400);
    } finally { start.mockRestore(); }
  });

  it('new: a session that fails to start still leaves the project, and says so', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockRejectedValue(new Error('tmux is not there'));
    try {
      const r = (await req('POST', '/api/projects/new', { root, name: 'demo2' })).json();
      expect(r.dir).toBe(path.join(root, 'demo2'));
      expect(r.sessionError).toBe("The project was made, but the session didn't start: tmux is not there");
    } finally { start.mockRestore(); }
  });

  it('new: refuses a name the project list skips; reports a failed first commit in gitError', async () => {
    const start = vi.spyOn(t.ctx.sessions, 'start').mockResolvedValue({ tmux: 'cw-x-1', sessionId: 'sid' });
    try {
      const v = await req('POST', '/api/projects/new', { root, name: 'vendor' });
      expect(v.statusCode).toBe(400);
      expect(v.json().error).toMatch(/project list skips/);
      expect(fs.existsSync(path.join(root, 'vendor'))).toBe(false);
      const r = await withEnv(FAILING_COMMIT, () => req('POST', '/api/projects/new', { root, name: 'unsigned' }));
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ dir: path.join(root, 'unsigned'), commit: null, gitError: expect.stringMatching(/^git commit failed: /), sessionId: 'sid' });
    } finally { start.mockRestore(); }
  });

  it('rules: says why a CLAUDE.md is not shown, and a save over it is refused with that reason', async () => {
    const dir = path.join(root, 'bigmd'); fs.mkdirSync(dir);
    const big = `# big\n${'x'.repeat(300 * 1024)}\n`;
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), big);
    const rules = (await req('GET', `/api/projects/rules?project=${encodeURIComponent(dir)}`)).json();
    expect(rules.claudeMd).toMatchObject({ state: 'too-large', text: null, hash: null, error: expect.stringMatching(/KB/) });
    const put = await req('PUT', '/api/projects/rules/claude-md', { project: dir, text: '# small', baseHash: null });
    expect(put.statusCode).toBe(413);
    expect(put.json()).toMatchObject({ error: expect.stringMatching(/left alone\. Edit it some other way\. Nothing was saved\.$/), current: { state: 'too-large' } });
    expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')).toBe(big);
    fs.rmSync(path.join(dir, 'CLAUDE.md')); fs.mkdirSync(path.join(dir, 'CLAUDE.md'));
    const notFile = await req('PUT', '/api/projects/rules/claude-md', { project: dir, text: '# small', baseHash: null });
    expect(notFile.statusCode).toBe(409);
    expect(notFile.json()).toMatchObject({ error: expect.stringMatching(/not a plain file/), current: { state: 'not-a-file' } });
    fs.rmSync(path.join(dir, 'CLAUDE.md'), { recursive: true });
    expect((await req('GET', `/api/projects/rules?project=${encodeURIComponent(dir)}`)).json().claudeMd).toEqual({ state: 'missing', text: null, hash: null });
    expect((await req('PUT', '/api/projects/rules/claude-md', { project: dir, text: '# small', baseHash: null })).statusCode).toBe(200);
  });
});

describe("git's name and email for a new project (2026-10-29: \"Author identity unknown\" on a client server)", () => {
  /** A git that knows nobody: its own global config (that never guesses one from the host name), no system config, no
   * identity in the environment. */
  const NO_GUESS = '[user]\n\tuseConfigOnly = true\n';
  function noIdentity(dir: string, global = NO_GUESS) {
    const g = path.join(dir, 'gitconfig');
    fs.writeFileSync(g, global);
    return {
      env: { HOME: dir, GIT_CONFIG_GLOBAL: g, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_NAME: undefined, GIT_COMMITTER_EMAIL: undefined, EMAIL: undefined },
      global: g,
    };
  }
  const git = (dir: string, ...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  const local = (dir: string, key: string) => { try { return git(dir, 'config', '--local', '--get', key); } catch { return ''; } };

  it('with no identity anywhere the first commit still works: this repo gets one, the global config is left alone', async () => {
    const root = path.join(tmp, 'ident-none'); fs.mkdirSync(root);
    const home = path.join(tmp, 'ident-none-home'); fs.mkdirSync(home);
    const g = noIdentity(home);
    const id = fallbackGitIdentity();
    const r = await withEnv(g.env, async () => {
      const made = await createProject({ root, name: 'first', optional: [], notes: '', memories: [] }, [], path.join(tmp, 'ident-none-claude'));
      return { made, author: made.commit ? git(made.dir, 'log', '-1', '--format=%an <%ae>') : '' };
    });
    expect(r.made.gitError).toBeNull();
    expect(r.made.commit).toMatch(/^[0-9a-f]{4,}$/);
    expect(r.author).toBe(`${id.name} <${id.email}>`);
    expect(r.made.gitIdentity).toBe(`name ${id.name}, email ${id.email}`);
    expect(local(r.made.dir, 'user.name')).toBe(id.name);
    expect(fs.readFileSync(g.global, 'utf8')).toBe(NO_GUESS); // never --global
  });

  it('an identity git already has is kept exactly: nothing is set in the repo', async () => {
    const root = path.join(tmp, 'ident-have'); fs.mkdirSync(root);
    const home = path.join(tmp, 'ident-have-home'); fs.mkdirSync(home);
    const g = noIdentity(home, '[user]\n\tname = Pat Own\n\temail = pat@example.net\n');
    const r = await withEnv(g.env, async () => {
      const made = await createProject({ root, name: 'mine', optional: [], notes: '', memories: [] }, [], path.join(tmp, 'ident-have-claude'));
      return { made, author: git(made.dir, 'log', '-1', '--format=%an <%ae>') };
    });
    expect(r.made.gitIdentity).toBeNull();
    expect(r.author).toBe('Pat Own <pat@example.net>');
    expect(local(r.made.dir, 'user.name')).toBe('');
    expect(local(r.made.dir, 'user.email')).toBe('');
  });

  it('only the missing half is set: a name of their own stays theirs', async () => {
    const home = path.join(tmp, 'ident-half'); fs.mkdirSync(home);
    const repo = path.join(home, 'repo'); fs.mkdirSync(repo);
    const g = noIdentity(home, '[user]\n\tuseConfigOnly = true\n\tname = Pat Own\n');
    const set = await withEnv(g.env, async () => {
      git(repo, 'init', '-q');
      return ensureGitIdentity(repo, () => ({ name: 'Fallback Name', email: 'fallback@example.org' }));
    });
    expect(set).toBe('email fallback@example.org');
    expect(local(repo, 'user.name')).toBe('');
    expect(local(repo, 'user.email')).toBe('fallback@example.org');
  });

  it('the fallback on a client server: the name typed at setup and the email Access lets in; else neutral', () => {
    const undo = setEditionForTests('clean');
    try {
      const data = path.join(tmp, 'ident-data'); fs.mkdirSync(data);
      const none = fallbackGitIdentity(data);
      expect(none.name).toBe('CodeWorks user');
      expect(none.email).toBe(`${os.userInfo().username}@${os.hostname()}`.replace(/\s+/g, ''));
      fs.writeFileSync(path.join(data, 'owner.json'), JSON.stringify({ name: 'Sam <x>' }));
      fs.writeFileSync(path.join(data, 'access.json'), JSON.stringify({
        teamDomain: 'team.cloudflareaccess.com', email: 'Sam@Example.com',
        app: { hostname: 'sam.example.org', aud: 'a1'.repeat(32) }, preview: { hostname: 'sam-preview.example.org', aud: 'b2'.repeat(32) },
      }));
      expect(fallbackGitIdentity(data)).toEqual({ name: 'Sam x', email: 'sam@example.com' });
    } finally { undo(); }
  });
});
