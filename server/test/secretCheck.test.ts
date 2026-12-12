import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkPackageSecrets, main, secretHitsIn, secretsInLine } from '../../scripts/secret-check.ts';

// The secret-shape check (scripts/secret-check.ts): what pack-clean.sh runs on the package in a copy of the source without the
// full cleanliness check. Every key here is made up, and built at run time so no file holds a key-shaped literal.
const fakeKey = () => ['sk', 'ant', 'api03', 'Zk3qWm9RtLp2Hx7Vb'].join('-');
const fakeGh = () => 'ghp' + '_' + 'a1B2c3D4e5F6g7H8i9J0k1L2';

describe('the secret-shape check', () => {
  it('finds a key in a line, masked, and passes plain words and a password sentence', () => {
    expect(secretsInLine(`key = ${fakeKey()}`)).toEqual(['an Anthropic key: sk-a[masked, 30 characters]']);
    expect(secretsInLine('Password: "enter it here"')).toEqual([]);
    expect(secretsInLine('plain words')).toEqual([]);
  });

  it('reads a text file by line and a binary file by its printable runs', () => {
    expect(secretHitsIn('a.js', Buffer.from(`one\nconst t = "${fakeGh()}";\n`))).toEqual(['a.js:2: a GitHub token: ghp_[masked, 28 characters]']);
    const bin = Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(fakeKey()), Buffer.from([0])]);
    expect(secretHitsIn('x.png', bin)).toEqual(['x.png (byte 3): an Anthropic key: sk-a[masked, 30 characters]']);
  });

  it('a package folder: refuses a link and a node_modules folder, finds a key, and passes a clean one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-check-'));
    try {
      fs.mkdirSync(path.join(dir, 'pkg/web'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'pkg/web/app.js'), 'console.log("hello");\n');
      expect(checkPackageSecrets(path.join(dir, 'pkg'))).toEqual({ lines: [], files: 1 });
      expect(main(['--package', path.join(dir, 'pkg')])).toBe(0);
      fs.writeFileSync(path.join(dir, 'pkg/web/key.txt'), fakeKey());
      fs.mkdirSync(path.join(dir, 'pkg/node_modules'));
      fs.symlinkSync('/etc/hostname', path.join(dir, 'pkg/link'));
      const r = checkPackageSecrets(path.join(dir, 'pkg'));
      expect(r.lines).toEqual([
        'link: refused: a link (a package holds plain files only)',
        'node_modules: refused: a node_modules folder (installed packages never ship)',
        'web/key.txt:1: an Anthropic key: sk-a[masked, 30 characters]',
      ]);
      const run = spawnSync('npx', ['tsx', path.resolve(__dirname, '../../scripts/secret-check.ts'), '--package', path.join(dir, 'pkg')], { encoding: 'utf8' });
      expect(run.status).toBe(1);
      expect(run.stdout).not.toContain(fakeKey());
      expect(spawnSync('npx', ['tsx', path.resolve(__dirname, '../../scripts/secret-check.ts')], { encoding: 'utf8' }).status).toBe(2);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
