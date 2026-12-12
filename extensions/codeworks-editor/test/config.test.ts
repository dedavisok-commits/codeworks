import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_URL, dataDirOf, keyFiles, readKey, resolveUrl } from '../src/core/config';
import { isSecretPath } from '../src/core/secretPath';

describe('resolveUrl', () => {
  it('takes the setting, then $CODEWORKS_URL, then the default', () => {
    expect(resolveUrl('http://127.0.0.1:7850', { CODEWORKS_URL: 'http://127.0.0.1:9' })).toEqual({ ok: true, url: 'http://127.0.0.1:7850' });
    expect(resolveUrl('', { CODEWORKS_URL: 'http://127.0.0.1:9/' })).toEqual({ ok: true, url: 'http://127.0.0.1:9' });
    expect(resolveUrl(undefined, {})).toEqual({ ok: true, url: DEFAULT_URL });
  });
  it('refuses anything but plain http on the loopback name with a port', () => {
    for (const bad of ['https://127.0.0.1:7600', 'http://127.0.0.1', 'http://127.0.0.2:7600', 'http://example.com:7600', 'http://localhost.evil.com:80',
      'http://user@127.0.0.1:7600', 'http://127.0.0.1:7600/api', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:07600', 'http://[::1]:7600', 'ftp://localhost:21', 'http://localhost:7600', 'http://LOCALHOST:7600']) {
      expect(resolveUrl(bad, {}).ok, bad).toBe(false);
    }
    expect(resolveUrl('', { CODEWORKS_URL: 'http://10.0.0.5:7600' }).ok).toBe(false);
  });
});

describe('readKey', () => {
  const home = '/home/u';
  it('looks in $CODEWORKS_DATA_DIR/editor-token, then ~/.codeworks/editor-token, never in an environment variable', () => {
    expect(keyFiles({ CODEWORKS_DATA_DIR: '/d' }, home)).toEqual(['/d/editor-token', '/home/u/.codeworks/editor-token']);
    const files: Record<string, string> = { '/d/editor-token': 'from-data\n', '/home/u/.codeworks/editor-token': 'from-home' };
    const read = (p: string) => { if (p in files) return files[p]; throw new Error('ENOENT'); };
    expect(readKey({ CODEWORKS_EDITOR_TOKEN: 'from-env', CODEWORKS_DATA_DIR: '/d' }, home, read)).toEqual({ ok: true, key: 'from-data' });
    expect(readKey({ CODEWORKS_EDITOR_TOKEN: 'from-env' }, '/nobody', read).ok).toBe(false);
    expect(readKey({ CODEWORKS_DATA_DIR: '/d' }, home, read)).toEqual({ ok: true, key: 'from-data' });
    expect(readKey({ CODEWORKS_DATA_DIR: '/missing' }, home, read)).toEqual({ ok: true, key: 'from-home' });
    expect(readKey({}, '/nobody', read).ok).toBe(false);
  });
  it('refuses a key that could not go in a header', () => {
    expect(readKey({}, home, () => 'a b').ok).toBe(false);
    expect(readKey({}, home, () => 'bad\r\nX-Evil: 1').ok).toBe(false);
  });
  it('reads the file again each time', () => {
    let n = 0;
    const read = () => `k${++n}`;
    expect(readKey({}, home, read)).toEqual({ ok: true, key: 'k1' });
    expect(readKey({}, home, read)).toEqual({ ok: true, key: 'k2' });
  });
  it('dataDirOf', () => {
    expect(dataDirOf({}, home)).toBe('/home/u/.codeworks');
    expect(dataDirOf({ CODEWORKS_DATA_DIR: '/d/' }, home)).toBe('/d');
  });
});

describe('isSecretPath', () => {
  const opts = { home: '/home/u', dataDir: '/srv/cw-data', realpath: (p: string) => p };
  it('finds key files, env files and the secret folders', () => {
    for (const p of ['/a/.env', '/a/.ENV', '/a/.Env.Production', '/a/.env.production', '/a/x.PEM', '/a/x.key', '/a/id_rsa', '/a/id_dsa', '/a/putty.ppk', '/a/.npmrc', '/a/.pgpass', '/a/.my.cnf',
      '/a/credentials', '/a/credentials.json', '/a/.credentials.json', '/home/u/.aws/config', '/home/u/.kube/config', '/home/u/.docker/config.json', '/home/u/.gnupg/x',
      '/home/u/.ssh/known_hosts', '/home/u/.config/rclone/rclone.conf', '/srv/cw-data/hook-token', '/srv/cw-data']) {
      expect(isSecretPath(p, opts), p).toBe(true);
    }
  });
  it('leaves ordinary files alone', () => {
    for (const p of ['/a/env.ts', '/a/.envrc.md.ts', '/a/keys.ts', '/home/u/.sshx/a', '/srv/cw-data2/x', 'relative/.ssh/x', '/home/u/.docker/other.json', '/a/my-credentials.md', '']) {
      expect(isSecretPath(p, opts), p).toBe(false);
    }
  });
  it('follows links to the real path', () => {
    const real = (p: string) => (p === '/w/proj/link.txt' ? '/home/u/.ssh/id_x' : p);
    expect(isSecretPath('/w/proj/link.txt', { ...opts, realpath: real })).toBe(true);
  });
  it('uses the real file system by default', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-ext-'));
    try {
      const dir = path.join(scratch, 'home', '.ssh');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'conf'), 'x');
      fs.symlinkSync(path.join(dir, 'conf'), path.join(scratch, 'innocent.txt'));
      expect(isSecretPath(path.join(scratch, 'innocent.txt'), { home: path.join(scratch, 'home') })).toBe(true);
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  });
});
