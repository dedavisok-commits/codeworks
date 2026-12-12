import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { existsAt, listAt, openDirInside, readFileAt, readFileInside, removeAt, tryReadFileAt, withDirInside, writeFileAt } from '../src/lib/safeFs.js';

// lib/safeFs.ts: a folder is opened once, link-free, and everything after goes through the open folder, so a path swapped for
// a link between the check and the write sends nothing outside the project.
// cd server && NODE_ENV=test npx vitest run test/safeFs.test.ts

const made: string[] = [];
const tmp = (p: string) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p))); made.push(d); return d; };
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

describe('openDirInside', () => {
  it('opens nested folders, says null for a missing one, makes folders on request, and refuses ways out', () => {
    const root = tmp('cwsf-');
    fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
    const d = openDirInside(root, path.join('a', 'b'))!;
    expect(d.real).toBe(path.join(root, 'a', 'b'));
    d.close();
    expect(openDirInside(root, 'a/missing')).toBeNull();
    const made1 = openDirInside(root, 'x/y/z', { create: true })!;
    expect(fs.statSync(path.join(root, 'x', 'y', 'z')).isDirectory()).toBe(true);
    made1.close();
    expect(openDirInside(root, '')!.real).toBe(root);
    for (const bad of ['../x', '/etc', 'a/../..', 'a//b']) expect(() => openDirInside(root, bad), bad).toThrow(/Not a path inside the project/);
  });

  it('refuses a link or a file on the way, and a link to outside, without making or writing anything', () => {
    const root = tmp('cwsf-'); const away = tmp('cwsfaway-');
    fs.symlinkSync(away, path.join(root, 'docs'));
    expect(() => openDirInside(root, 'docs/decisions', { create: true })).toThrow(expect.objectContaining({ statusCode: 400, message: expect.stringMatching(/link or a file/) }));
    expect(fs.readdirSync(away)).toEqual([]);
    fs.mkdirSync(path.join(root, 'real')); fs.symlinkSync(path.join(root, 'real'), path.join(root, 'inner')); // a link to a folder inside the project is a link too
    expect(() => openDirInside(root, 'inner')).toThrow(/link or a file/);
    fs.writeFileSync(path.join(root, 'file'), 'x');
    expect(() => openDirInside(root, 'file/sub', { create: true })).toThrow(/link or a file/);
    fs.symlinkSync(path.join(root, 'nothing-here'), path.join(root, 'dangling'));
    expect(() => openDirInside(root, 'dangling', { create: true })).toThrow(/link or a file/);
  });
});

describe('a folder swapped for a link after it was opened', () => {
  it('still writes into the folder that was opened, and nothing reaches the place the link points at', () => {
    const root = tmp('cwsf-'); const away = tmp('cwsfaway-');
    fs.mkdirSync(path.join(root, 'docs', 'decisions'), { recursive: true });
    const dir = openDirInside(root, 'docs/decisions')!;
    // The swap: docs is moved aside and a link to the outside takes its place.
    fs.renameSync(path.join(root, 'docs'), path.join(root, 'docs-moved'));
    fs.symlinkSync(away, path.join(root, 'docs'));
    fs.mkdirSync(path.join(away, 'decisions'));
    writeFileAt(dir, 'a.md', 'one');
    expect(writeFileAt(dir, 'README.md', 'index', { replace: true })).toBe(true);
    expect(fs.readdirSync(path.join(away, 'decisions'))).toEqual([]);
    expect(fs.readdirSync(away)).toEqual(['decisions']);
    expect(fs.readFileSync(path.join(root, 'docs-moved', 'decisions', 'a.md'), 'utf8')).toBe('one');
    expect(listAt(dir).sort()).toEqual(['README.md', 'a.md']);
    expect(readFileAt(dir, 'a.md', 100)?.toString()).toBe('one');
    removeAt(dir, 'a.md');
    expect(existsAt(dir, 'a.md')).toBe(false);
    dir.close();
    // And a swap BEFORE the open is refused outright.
    expect(() => openDirInside(root, 'docs/decisions')).toThrow(/link or a file/);
  });

  it('a file name swapped for a link is not written through, and the swap of a name is not followed on replace', () => {
    const root = tmp('cwsf-'); const away = tmp('cwsfaway-');
    const dir = openDirInside(root, 'd', { create: true })!;
    fs.symlinkSync(path.join(away, 'planted.md'), path.join(root, 'd', 'a.md'));
    expect(() => writeFileAt(dir, 'a.md', 'x')).toThrow(expect.objectContaining({ code: 'EEXIST' }));
    expect(writeFileAt(dir, 'a.md', 'x', { replace: true })).toBe(false); // a link with that name is left alone
    expect(fs.existsSync(path.join(away, 'planted.md'))).toBe(false);
    expect(fs.readdirSync(path.join(root, 'd'))).toEqual(['a.md']); // and no temporary file is left
    removeAt(dir, 'a.md'); // removes the link itself
    expect(fs.readdirSync(path.join(root, 'd'))).toEqual([]);
    dir.close();
  });
});

describe('writeFileAt', () => {
  it('creates new files exclusively, replaces a regular file through a new one, and leaves a folder or a FIFO alone', () => {
    const root = tmp('cwsf-');
    const dir = openDirInside(root, 'd', { create: true })!;
    writeFileAt(dir, 'a.md', 'one');
    expect(() => writeFileAt(dir, 'a.md', 'two')).toThrow(expect.objectContaining({ code: 'EEXIST' }));
    expect(writeFileAt(dir, 'a.md', 'two', { replace: true })).toBe(true);
    expect(fs.readFileSync(path.join(root, 'd', 'a.md'), 'utf8')).toBe('two');
    expect(writeFileAt(dir, 'new.md', 'n', { replace: true })).toBe(true);
    fs.mkdirSync(path.join(root, 'd', 'folder'));
    expect(writeFileAt(dir, 'folder', 'x', { replace: true })).toBe(false);
    execFileSync('mkfifo', [path.join(root, 'd', 'pipe')]);
    expect(writeFileAt(dir, 'pipe', 'x', { replace: true })).toBe(false); // never opened for writing: that would wait for a reader
    expect(fs.readdirSync(path.join(root, 'd')).sort()).toEqual(['a.md', 'folder', 'new.md', 'pipe']);
    expect(() => writeFileAt(dir, '../x', 'x')).toThrow(/Not a plain file name/);
    expect(() => writeFileAt(dir, 'a/b', 'x')).toThrow(/Not a plain file name/);
    expect((fs.statSync(path.join(root, 'd', 'a.md')).mode & 0o777)).toBe(0o644 & ~process.umask());
    dir.close();
  });
});

describe('reading', () => {
  it('reads a regular file, and gives null for a link, a hard link, a FIFO, a big file, or a missing one', () => {
    const root = tmp('cwsf-'); const other = tmp('cwsfother-');
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(root, 'd', 'ok.md'), 'hello');
    fs.writeFileSync(path.join(root, 'd', 'big.md'), 'x'.repeat(500));
    fs.writeFileSync(path.join(other, 'secret.md'), 'SECRET');
    fs.symlinkSync(path.join(other, 'secret.md'), path.join(root, 'd', 'link.md'));
    fs.symlinkSync(path.join(root, 'd', 'ok.md'), path.join(root, 'd', 'inlink.md'));
    try { fs.linkSync(path.join(other, 'secret.md'), path.join(root, 'd', 'hard.md')); } catch { /* another device: no hard link to test */ }
    execFileSync('mkfifo', [path.join(root, 'd', 'pipe.md')]);
    const dir = openDirInside(root, 'd')!;
    expect(readFileAt(dir, 'ok.md', 100)?.toString()).toBe('hello');
    for (const n of ['link.md', 'inlink.md', 'hard.md', 'pipe.md', 'big.md', 'missing.md']) expect(readFileAt(dir, n, 100), n).toBeNull();
    dir.close();
    expect(readFileInside(root, 'd/ok.md', 100)?.toString()).toBe('hello');
    expect(readFileInside(root, 'd/pipe.md', 100)).toBeNull();
    expect(readFileInside(root, 'd/hard.md', 100)).toBeNull();
    expect(readFileInside(root, 'top-missing.md', 100)).toBeNull();
    fs.writeFileSync(path.join(root, 'top.md'), 'top');
    expect(readFileInside(root, 'top.md', 100)?.toString()).toBe('top');
  });

  it('reads nothing through a linked folder', () => {
    const root = tmp('cwsf-'); const away = tmp('cwsfaway-');
    fs.writeFileSync(path.join(away, 'a.md'), 'OUT');
    fs.symlinkSync(away, path.join(root, 'd'));
    expect(readFileInside(root, 'd/a.md', 100)).toBeNull();
  });
});

describe('what the review asked for', () => {
  it('a replace keeps the old file\'s permissions', () => {
    const root = tmp('cwsf-');
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(root, 'd', 'a.md'), 'old');
    fs.chmodSync(path.join(root, 'd', 'a.md'), 0o600);
    fs.writeFileSync(path.join(root, 'd', 'b.md'), 'old');
    fs.chmodSync(path.join(root, 'd', 'b.md'), 0o640);
    withDirInside(root, 'd', (dir) => { writeFileAt(dir, 'a.md', 'new', { replace: true }); writeFileAt(dir, 'b.md', 'new', { replace: true }); });
    expect(fs.statSync(path.join(root, 'd', 'a.md')).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(root, 'd', 'b.md')).mode & 0o777).toBe(0o640);
    expect(fs.readFileSync(path.join(root, 'd', 'a.md'), 'utf8')).toBe('new');
  });

  it('a write that fails leaves nothing under the final name or the temporary one', () => {
    const root = tmp('cwsf-');
    const dir = openDirInside(root, 'd', { create: true })!;
    expect(() => writeFileAt(dir, 'half.md', { not: 'bytes' } as never)).toThrow();
    expect(fs.readdirSync(path.join(root, 'd'))).toEqual([]);
    fs.writeFileSync(path.join(root, 'd', 'keep.md'), 'old');
    expect(() => writeFileAt(dir, 'keep.md', { not: 'bytes' } as never, { replace: true })).toThrow();
    expect(fs.readdirSync(path.join(root, 'd'))).toEqual(['keep.md']);
    expect(fs.readFileSync(path.join(root, 'd', 'keep.md'), 'utf8')).toBe('old');
    dir.close();
  });

  it('a closed handle does nothing, even when its descriptor number is in use again; withDirInside always closes', () => {
    const root = tmp('cwsf-'); const other = tmp('cwsfother-');
    fs.mkdirSync(path.join(root, 'd'));
    const dir = openDirInside(root, 'd')!;
    dir.close();
    expect(dir.closed).toBe(true);
    const reused = fs.openSync(other, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY); // the next descriptor handed out is usually the one just freed
    try {
      for (const f of [() => writeFileAt(dir, 'a.md', 'x'), () => readFileAt(dir, 'a.md', 10), () => listAt(dir), () => existsAt(dir, 'a.md'), () => removeAt(dir, 'a.md')]) expect(f).toThrow(/was closed/);
      expect(fs.readdirSync(other)).toEqual([]);
    } finally { fs.closeSync(reused); }
    let held: ReturnType<typeof openDirInside> = null;
    expect(withDirInside(root, 'd', (d) => { held = d; return 7; })).toBe(7);
    expect(held!.closed).toBe(true);
    expect(() => withDirInside(root, 'd', () => { throw new Error('boom'); })).toThrow('boom');
    expect(withDirInside(root, 'nothing', () => 1)).toBeNull();
  });

  it('a folder moved out of the project is not written into', () => {
    const root = tmp('cwsf-'); const away = tmp('cwsfaway-');
    fs.mkdirSync(path.join(root, 'd'));
    const dir = openDirInside(root, 'd')!;
    fs.renameSync(path.join(root, 'd'), path.join(away, 'd'));
    expect(() => writeFileAt(dir, 'a.md', 'x')).toThrow(expect.objectContaining({ statusCode: 409, message: expect.stringMatching(/no longer inside the project/) }));
    expect(() => writeFileAt(dir, 'a.md', 'x', { replace: true })).toThrow(/no longer inside/);
    expect(fs.readdirSync(path.join(away, 'd'))).toEqual([]);
    dir.close();
  });

  it('a deleted folder is not written into either', () => {
    const root = tmp('cwsf-');
    fs.mkdirSync(path.join(root, 'd'));
    const dir = openDirInside(root, 'd')!;
    fs.rmdirSync(path.join(root, 'd'));
    expect(() => writeFileAt(dir, 'a.md', 'x')).toThrow(/no longer inside/);
    dir.close();
  });

  it('errors are plain words with a status and no path of this machine', () => {
    const root = tmp('cwsf-');
    const dir = openDirInside(root, 'd', { create: true })!;
    const long = 'n'.repeat(300);
    for (const f of [() => writeFileAt(dir, long, 'x'), () => writeFileAt(dir, 'a\0b', 'x'), () => openDirInside(root, 'a\0b'), () => readFileAt(dir, 'x\0y', 10)]) {
      try { f(); throw new Error('did not throw'); } catch (e) {
        expect((e as { statusCode?: number }).statusCode, String(e)).toBeGreaterThanOrEqual(400);
        expect((e as Error).message).not.toMatch(/\/proc|\/tmp|EACCES|ENAMETOOLONG/);
      }
    }
    if (process.getuid?.() !== 0) {
      fs.chmodSync(path.join(root, 'd'), 0o500);
      try {
        expect(() => writeFileAt(dir, 'a.md', 'x')).toThrow(expect.objectContaining({ statusCode: 403, message: expect.not.stringMatching(/\/proc|\/tmp/) }));
      } finally { fs.chmodSync(path.join(root, 'd'), 0o700); }
    }
    // removeAt and existsAt ignore only "not there": a folder cannot be unlinked as a file, and that says so.
    fs.mkdirSync(path.join(root, 'd', 'sub'));
    fs.writeFileSync(path.join(root, 'd', 'sub', 'x'), 'x');
    expect(() => removeAt(dir, 'sub')).toThrow(expect.objectContaining({ statusCode: expect.any(Number) }));
    expect(() => removeAt(dir, 'missing')).not.toThrow();
    expect(existsAt(dir, 'missing')).toBe(false);
    dir.close();
  });

  it('a refused read says why: a link, a hard link, a pipe, a big file, a folder or a missing file', () => {
    const root = tmp('cwsf-'); const other = tmp('cwsfother-');
    fs.mkdirSync(path.join(root, 'd'));
    fs.writeFileSync(path.join(other, 's.md'), 'S');
    fs.symlinkSync(path.join(other, 's.md'), path.join(root, 'd', 'link.md'));
    try { fs.linkSync(path.join(other, 's.md'), path.join(root, 'd', 'hard.md')); } catch { /* another device */ }
    execFileSync('mkfifo', [path.join(root, 'd', 'pipe.md')]);
    fs.writeFileSync(path.join(root, 'd', 'big.md'), 'x'.repeat(50));
    fs.mkdirSync(path.join(root, 'd', 'folder.md'));
    withDirInside(root, 'd', (dir) => {
      const why = (n: string) => { const r = tryReadFileAt(dir, n, 10); return r.ok ? 'ok' : r.reason; };
      expect(why('link.md')).toBe('link');
      if (fs.existsSync(path.join(root, 'd', 'hard.md'))) expect(why('hard.md')).toBe('hard-link');
      expect(why('pipe.md')).toBe('not-a-file');
      expect(why('big.md')).toBe('too-big');
      expect(why('folder.md')).toBe('not-a-file');
      expect(why('missing.md')).toBe('missing');
    });
  });
});
