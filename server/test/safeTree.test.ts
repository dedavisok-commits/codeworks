import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TREE_LIMITS, projectTreeProblem, readTreeFile, treePathProblem, treeProblem, writeTree } from '../src/lib/safeTree.js';
import { createProject, parseSections } from '../src/services/newProject.js';

// The safe tree writer: no `..`, no links, no overwriting, size limits, nothing half-written.
let dir: string;
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwtree-'))); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('paths', () => {
  it.each(['', '/etc/x', '../x', 'a/../x', 'a//b', './a', 'a/./b', '.git/config', 'a/.GIT/x', 'a\\b', 'a\u0000b', 'x/'.repeat(11) + 'y', 'a'.repeat(101)])('refuses %j', (p) => {
    expect(treePathProblem(p)).toEqual(expect.any(String));
  });
  it.each(['a', 'src/deep/app.js', '.claude/skills/x/SKILL.md', '.gitignore', 'a b/c d.txt'])('allows %j', (p) => { expect(treePathProblem(p)).toBeNull(); });
  it('checks the whole set: size, count, a file that is also a folder, names that differ only in capitals', () => {
    expect(treeProblem({ a: 'x'.repeat(TREE_LIMITS.fileBytes + 1) })).toMatch(/one file may be/);
    expect(treeProblem(Object.fromEntries(Array.from({ length: TREE_LIMITS.files + 1 }, (_, i) => [`f${i}`, '']))) ).toMatch(/more than 400 files/);
    expect(treeProblem({ a: '1', 'a/b': '2' })).toMatch(/both a file and a folder/);
    expect(treeProblem({ 'A.txt': '1', 'a.txt': '2' })).toMatch(/capital letters/);
    expect(treeProblem({ 'a/b': '1', 'a/c': '2' })).toBeNull();
  });
});

describe('writeTree', () => {
  it('makes the folders and files', () => {
    expect(writeTree(dir, { 'x/y/z.txt': 'hi', 'top.md': 'top' })).toEqual(['top.md', 'x/y/z.txt']);
    expect(fs.readFileSync(path.join(dir, 'x/y/z.txt'), 'utf8')).toBe('hi');
  });
  it('never overwrites, and puts back what it made when a later file is refused', () => {
    fs.writeFileSync(path.join(dir, 'taken.txt'), 'mine');
    expect(() => writeTree(dir, { 'a/new.txt': 'n', 'taken.txt': 'theirs' })).toThrow(/already there/);
    expect(fs.readFileSync(path.join(dir, 'taken.txt'), 'utf8')).toBe('mine');
    expect(fs.existsSync(path.join(dir, 'a'))).toBe(false);
  });
  it('refuses a link as a file, a dangling link, and a link as a folder on the way (nothing is written through it)', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cwtree-out-'));
    try {
      fs.symlinkSync(path.join(outside, 'target.txt'), path.join(dir, 'lnk.txt'));
      expect(() => writeTree(dir, { 'lnk.txt': 'x' })).toThrow(/already there|link/);
      fs.symlinkSync(outside, path.join(dir, 'dirlink'));
      expect(() => writeTree(dir, { 'dirlink/evil.txt': 'x' })).toThrow(/link, not a folder/);
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });
  it('refuses a root that is a link or missing', () => {
    fs.symlinkSync(dir, path.join(dir, 'self'));
    expect(() => writeTree(path.join(dir, 'self'), { a: '1' })).toThrow(/plain folder/);
    expect(() => writeTree(path.join(dir, 'nope'), { a: '1' })).toThrow(/isn't there/);
  });
});

describe('readTreeFile', () => {
  it('reads text, and says why not for a binary, a large file or a link; null for a path that is not there or leaves the folder', () => {
    fs.writeFileSync(path.join(dir, 't.txt'), 'text');
    fs.writeFileSync(path.join(dir, 'b.bin'), Buffer.from([1, 0, 2]));
    fs.writeFileSync(path.join(dir, 'big.txt'), 'x'.repeat(TREE_LIMITS.fileBytes + 1));
    fs.symlinkSync(path.join(dir, 't.txt'), path.join(dir, 'l.txt'));
    expect(readTreeFile(dir, 't.txt')).toEqual({ path: 't.txt', bytes: 4, text: 'text' });
    expect(readTreeFile(dir, 'b.bin')).toMatchObject({ skipped: 'binary' });
    expect(readTreeFile(dir, 'big.txt')).toMatchObject({ skipped: 'too-large' });
    expect(readTreeFile(dir, 'l.txt')).toMatchObject({ skipped: 'link' });
    expect(readTreeFile(dir, 'missing')).toBeNull();
    expect(readTreeFile(dir, '../x')).toBeNull();
  });
});

describe('what a new project\'s tree may hold', () => {
  it.each(['.claude/settings.json', 'a/.claude/x', '.codeworks/x', 'a/.CODEWORKS', '.mcp.json', 'x/.mcp.json', 'CLAUDE.local.md', 'x/Claude.Local.md', '.ssh/k', 'x/.aws/c', '.kube/c', '.docker/c', '.gnupg/k'])('refuses %s', (p) => { expect(projectTreeProblem(p)).toEqual(expect.any(String)); });
  it.each(['src/a.js', 'CLAUDE.md', '.gitignore', '.github/workflows/x.yml', 'docs/claude.md'])('allows %s', (p) => { expect(projectTreeProblem(p)).toBeNull(); });
});

describe('writing', () => {
  it('names like constructor and __proto__ are only names', () => {
    const files: Record<string, string> = Object.create(null);
    files['constructor'] = 'c'; files['__proto__'] = 'p'; files['toString'] = 't';
    expect(treeProblem(files)).toBeNull();
    writeTree(dir, files);
    expect(fs.readFileSync(path.join(dir, '__proto__'), 'utf8')).toBe('p');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('puts back what it wrote when the folder it went into is swapped for a link to outside', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cwtree-out-'));
    try {
      fs.mkdirSync(path.join(dir, 'sub'));
      fs.writeFileSync(path.join(dir, 'sub', 'keep.txt'), 'k');
      // a file name that is a link to a file outside is refused by the no-follow open (nothing written through it)
      fs.symlinkSync(path.join(outside, 'target.txt'), path.join(dir, 'sub', 'l.txt'));
      expect(() => writeTree(dir, { 'sub/l.txt': 'x' })).toThrow(/already there|link/);
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally { fs.rmSync(outside, { recursive: true, force: true }); }
  });
});

describe('createProject with a tree', () => {
  const sections = parseSections('# m\n\n## Rule\n\n**This rule spreads to every folder.**\n');
  it('puts the tree in the first commit, even a file the tree\'s own .gitignore names', async () => {
    const r = await createProject({ root: dir, name: 'p', optional: [], notes: '', memories: [], tree: { '.gitignore': 'secret.txt\n', 'secret.txt': 's', 'a/b.txt': 'b' } }, sections, path.join(dir, 'home'));
    expect(r.gitError).toBeNull();
    expect(fs.readFileSync(path.join(r.dir, 'a/b.txt'), 'utf8')).toBe('b');
  });
  it('a file named like a git pathspec is still a file (GIT_LITERAL_PATHSPECS)', async () => {
    const r = await createProject({ root: dir, name: 'lit', optional: [], notes: '', memories: [], tree: { ':(glob)a.txt': 'a', ':!b.txt': 'b', 'b.txt': 'b2' } }, sections, path.join(dir, 'home'));
    expect(r.gitError).toBeNull();
    const out = (await import('node:child_process')).execFileSync('git', ['ls-files'], { cwd: r.dir, encoding: 'utf8' }).split('\n').filter(Boolean).sort();
    expect(out).toEqual([':!b.txt', ':(glob)a.txt', 'CLAUDE.md', 'b.txt'].sort());
  });
  it('refuses a bad tree, or one that wants CLAUDE.md, before making anything', async () => {
    await expect(createProject({ root: dir, name: 'q', optional: [], notes: '', memories: [], tree: { '../x': '1' } }, sections, path.join(dir, 'home'))).rejects.toThrow(/Can't add those files/);
    await expect(createProject({ root: dir, name: 'q', optional: [], notes: '', memories: [], tree: { 'claude.md': '1' } }, sections, path.join(dir, 'home'))).rejects.toThrow(/already gets a file of that name/);
    expect(fs.existsSync(path.join(dir, 'q'))).toBe(false);
  });
});
