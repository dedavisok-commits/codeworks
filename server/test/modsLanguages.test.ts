import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectLangs, LIMITS } from '../src/lib/projectLangs.js';
import { FolderProbe } from '../src/lib/folderSafety.js';
import { PACKS, installCommand, nodeAtLeast, onPath, pinnedState, languageHelp, forgetLanguageHelp } from '../src/services/mods/langPack.js';

// Language help: detection from names only, the PATH looked at and never run, a pinned install read from its lock file.

let root: string;
beforeEach(() => { forgetLanguageHelp(); root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlang-'))); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
const touch = (rel: string, text = '') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

describe('detectLangs', () => {
  it('finds languages by their files, most files first, and reads no content', async () => {
    touch('a.py'); touch('b.py'); touch('src/c.ts'); touch('pyproject.toml');
    const r = await detectLangs(root);
    expect(r.found.map((f) => [f.id, f.files])).toEqual([['python', 2], ['typescript', 1]]);
    expect(r.found[0]!.markers).toEqual(['pyproject.toml']);
  });
  it('a package.json or a Makefile alone does not make a language, but composer.json, go.mod and Cargo.toml do', async () => {
    touch('package.json'); touch('Makefile');
    expect((await detectLangs(root)).found).toEqual([]);
    touch('composer.json'); touch('go.mod');
    expect((await detectLangs(root)).found.map((f) => f.id).sort()).toEqual(['go', 'php']);
  });
  it('skips other people\'s code and links, and stops at the limit', async () => {
    touch('node_modules/x/index.js'); touch('vendor/a.php'); touch('.git/a.py');
    fs.symlinkSync('/etc', path.join(root, 'linkdir'));
    fs.symlinkSync('/etc/hostname', path.join(root, 'link.py'));
    expect((await detectLangs(root)).found).toEqual([]);
    for (let i = 0; i < LIMITS.entries + 50; i++) touch(`many/f${i}.go`);
    const r = await detectLangs(root);
    expect(r.truncated).toBe(true);
    expect(r.found[0]!.files).toBeLessThanOrEqual(LIMITS.entries);
  });
});

describe('detectLangs on awkward folders', () => {
  it('skips dot folders, the extra build and upload folders, and a folder the safety checks lock', async () => {
    touch('.ssh/a.py'); touch('.tox/b.py'); touch('storage/c.py'); touch('uploads/d.py'); touch('.mypy_cache/e.py'); touch('.gradle/f.py');
    expect((await detectLangs(root)).found).toEqual([]);
    touch('real/ok.py');
    const probe = new FolderProbe();
    const orig = probe.lockedWhy.bind(probe);
    probe.lockedWhy = (p: string) => (p.endsWith('locked') ? 'a login folder' : orig(p));
    touch('locked/g.py');
    expect((await detectLangs(root, probe)).found.map((f) => [f.id, f.files])).toEqual([['python', 1]]);
  });
  it('reads a huge folder one entry at a time and stops at the limit quickly', async () => {
    const d = path.join(root, 'huge'); fs.mkdirSync(d);
    for (let i = 0; i < LIMITS.entries * 3; i++) fs.writeFileSync(path.join(d, `f${i}.py`), '');
    const t0 = Date.now();
    const r = await detectLangs(root);
    expect(r.truncated).toBe(true);
    expect(r.found[0]!.files).toBeLessThanOrEqual(LIMITS.entries);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it('the answer is kept about a minute per project, and fresh asks again', async () => {
    touch('a.py');
    const a = await languageHelp(root, { now: 1000 });
    touch('b.php');
    expect((await languageHelp(root, { now: 30_000 })).languages.map((l) => l.id)).toEqual(a.languages.map((l) => l.id));
    expect((await languageHelp(root, { now: 70_000 })).languages.map((l) => l.id).sort()).toEqual(['php', 'python']);
    touch('c.go');
    expect((await languageHelp(root, { now: 70_001, fresh: true })).languages.map((l) => l.id)).toContain('go');
  });
});

describe('the language packs', () => {
  it('every pinned package has an exact version and a sha512 integrity; the others say why', () => {
    for (const p of PACKS) {
      if (p.pins) for (const x of p.pins) { expect(x.version).toMatch(/^\d+\.\d+\.\d+$/); expect(x.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/); }
      else expect(p.otherWay.length, p.id).toBeGreaterThan(10);
    }
    expect(installCommand(PACKS.find((p) => p.id === 'python')!, '/x/y')).toBe("npm install --ignore-scripts --no-audit --no-fund --save-exact --prefix '/x/y' basedpyright@1.40.2");
    expect(installCommand(PACKS.find((p) => p.id === 'php')!)).toBeNull();
  });
  it('the shown command quotes a folder with a quote in it', () => {
    expect(installCommand(PACKS[1]!, "/a'b")).toContain("--prefix '/a'\\''b'");
  });
  it('onPath looks for an executable file and never runs it; odd names are refused', () => {
    const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'clangd'), '#!/bin/sh\ntouch RAN\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'noexec'), 'x', { mode: 0o644 });
    expect(onPath('clangd', `${bin}:relative`)).toBe(path.join(bin, 'clangd'));
    expect(onPath('noexec', bin)).toBeNull();
    expect(onPath('../clangd', bin)).toBeNull();
    expect(fs.existsSync(path.join(root, 'RAN'))).toBe(false);
  });
  it('pinnedState reads the lock file: absent, matches, differs', () => {
    const p = PACKS.find((x) => x.id === 'python')!; const pin = p.pins![0]!;
    expect(pinnedState(p, root)).toBe('absent');
    const lock = (version: string, integrity: string) => fs.writeFileSync(path.join(root, 'package-lock.json'), JSON.stringify({ packages: { [`node_modules/${pin.name}`]: { version, integrity } } }));
    lock(pin.version, pin.integrity); expect(pinnedState(p, root)).toBe('matches');
    lock(pin.version, 'sha512-other'); expect(pinnedState(p, root)).toBe('differs');
    lock('9.9.9', pin.integrity); expect(pinnedState(p, root)).toBe('differs');
    fs.writeFileSync(path.join(root, 'package-lock.json'), 'not json'); expect(pinnedState(p, root)).toBe('absent');
  });
  it('nodeAtLeast compares dotted numbers and refuses odd text', () => {
    expect(nodeAtLeast('22.22.1', '22.22.2')).toBe(false);
    expect(nodeAtLeast('22.22.2', '22.22.2')).toBe(true);
    expect(nodeAtLeast('24.0.0', '22.22.2')).toBe(true);
    expect(nodeAtLeast('v22', '22.22.2')).toBe(false);
  });
  it('languageHelp reports each detected language, memory "not measured", and nothing is installed', async () => {
    touch('a.py'); touch('b.php');
    const r = await languageHelp(root);
    expect(r.languages.map((l) => l.id).sort()).toEqual(['php', 'python']);
    const php = r.languages.find((l) => l.id === 'php')!;
    expect(php).toMatchObject({ command: null, pinned: 'none', memory: 'not measured' });
    expect(php.otherWay).toMatch(/Left out/);
    expect(r.languages.find((l) => l.id === 'python')!.command).toMatch(/^npm install --ignore-scripts/);
  });
});
