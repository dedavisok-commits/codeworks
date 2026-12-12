import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DATA_DIR } from '../src/config.js';
import { ensureKey, hostKeyFingerprint, keyPath, knownHostsName, knownHostsPath, publicKey, sh, SSH_DIR } from '../src/services/remote/keys.js';

// vitest.config.ts points CODEWORKS_DATA_DIR at a throwaway folder (in the run's temp folder), so the key made here is
// never the real one.
describe('CodeWorks\' SSH key', () => {
  it('lives in the test data folder, never the real ~/.codeworks', () => {
    expect(process.env.CODEWORKS_TEST_TMP_ROOT).toBeTruthy();
    expect(DATA_DIR.startsWith(process.env.CODEWORKS_TEST_TMP_ROOT + path.sep)).toBe(true);
    expect(DATA_DIR.startsWith(path.join(os.homedir(), '.codeworks'))).toBe(false);
    expect(keyPath()).toBe(path.join(DATA_DIR, 'ssh', 'id_ed25519'));
    expect(knownHostsPath()).toBe(path.join(DATA_DIR, 'ssh', 'known_hosts'));
  });

  it('is made once when missing: ed25519, folder 0700, private key 0600, commented codeworks@<host>', async () => {
    fs.rmSync(SSH_DIR, { recursive: true, force: true });
    const [a, b] = await Promise.all([ensureKey(), ensureKey()]);
    expect(a).toBe(keyPath());
    expect(b).toBe(keyPath());
    expect(fs.statSync(SSH_DIR).mode & 0o777).toBe(0o700);
    expect(fs.statSync(keyPath()).mode & 0o777).toBe(0o600);
    const pub = await publicKey();
    expect(pub).toMatch(/^ssh-ed25519 \S+ codeworks@/);
    expect(pub.endsWith(`codeworks@${os.hostname()}`)).toBe(true);
    // A second call keeps the same key rather than making a new one.
    await ensureKey();
    expect(await publicKey()).toBe(pub);
  });

  it('rebuilds a missing .pub from the private key (0644), never replacing the private key', async () => {
    await ensureKey();
    const before = fs.readFileSync(keyPath());
    const pub = fs.readFileSync(`${keyPath()}.pub`, 'utf8').trim().split(' ').slice(0, 2).join(' ');
    fs.rmSync(`${keyPath()}.pub`);
    await ensureKey();
    expect(fs.readFileSync(keyPath()).equals(before)).toBe(true);
    expect(fs.statSync(keyPath()).mode & 0o777).toBe(0o600);
    expect(fs.statSync(`${keyPath()}.pub`).mode & 0o777).toBe(0o644);
    const rebuilt = await publicKey();
    expect(rebuilt.split(' ').slice(0, 2).join(' ')).toBe(pub);
    // It is the public half of that very key.
    expect(execFileSync('ssh-keygen', ['-y', '-f', keyPath()], { encoding: 'utf8' }).trim().split(' ').slice(0, 2).join(' ')).toBe(pub);
  });

  it('makes a fresh pair when only the .pub is there', async () => {
    await ensureKey();
    const oldPub = await publicKey();
    fs.rmSync(keyPath());
    await ensureKey();
    expect(fs.existsSync(keyPath())).toBe(true);
    expect(fs.statSync(keyPath()).mode & 0o777).toBe(0o600);
    const pub = await publicKey();
    expect(pub).toMatch(/^ssh-ed25519 /);
    expect(pub).not.toBe(oldPub);
  });
});

describe('a box\'s learned host key', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-kh-'));
  const hostKey = path.join(dir, 'hostkey');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', hostKey]);
  const pub = fs.readFileSync(`${hostKey}.pub`, 'utf8').trim().split(' ').slice(0, 2).join(' ');
  const expected = /(SHA256:\S+)/.exec(execFileSync('ssh-keygen', ['-l', '-f', `${hostKey}.pub`], { encoding: 'utf8' }))![1];

  it('writes port 22 as the bare address and other ports as [address]:port', () => {
    expect(knownHostsName('192.168.200.102')).toBe('192.168.200.102');
    expect(knownHostsName('192.168.200.102', 2222)).toBe('[192.168.200.102]:2222');
  });

  it('is null before the first connect (no file, or no line for the box)', async () => {
    expect(await hostKeyFingerprint({ address: '192.168.200.102' }, path.join(dir, 'none'))).toBeNull();
    const kh = path.join(dir, 'kh-other');
    fs.writeFileSync(kh, `192.168.200.107 ${pub}\n`);
    expect(await hostKeyFingerprint({ address: '192.168.200.102' }, kh)).toBeNull();
  });

  it('reads the fingerprint on port 22 and on another port', async () => {
    const kh = path.join(dir, 'kh');
    fs.writeFileSync(kh, `192.168.200.102 ${pub}\n[192.168.200.104]:2222 ${pub}\n`);
    expect(await hostKeyFingerprint({ address: '192.168.200.102', sshPort: 22 }, kh)).toBe(`ED25519 ${expected}`);
    expect(await hostKeyFingerprint({ address: '192.168.200.104', sshPort: 2222 }, kh)).toBe(`ED25519 ${expected}`);
    expect(await hostKeyFingerprint({ address: '192.168.200.104', sshPort: 22 }, kh)).toBeNull();
  });

  it('reads a hashed known_hosts line too', async () => {
    const kh = path.join(dir, 'kh-hashed');
    fs.writeFileSync(kh, `[192.168.200.108]:2200 ${pub}\n`);
    execFileSync('ssh-keygen', ['-H', '-f', kh], { stdio: 'ignore' });
    expect(fs.readFileSync(kh, 'utf8')).not.toContain('192.168.200.108');
    expect(await hostKeyFingerprint({ address: '192.168.200.108', sshPort: 2200 }, kh)).toBe(`ED25519 ${expected}`);
  });
});

describe('running ssh-keygen and other local tools', () => {
  it('survives a program that exits before reading its input (EPIPE), and a missing program, without an uncaught error', async () => {
    const uncaught: unknown[] = [];
    const catcher = (e: unknown) => { uncaught.push(e); };
    process.on('uncaughtException', catcher);
    try {
      // Far more than a pipe holds, so the write is still going when `true` has exited without reading any of it.
      const big = 'x'.repeat(8 * 1024 * 1024);
      expect((await sh('true', [], big)).code).toBe(0);
      expect((await sh('false', [], big)).code).toBe(1);
      expect((await sh('cw-no-such-program', [], big)).code).toBe(-1);
      await new Promise((r) => setTimeout(r, 100));
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', catcher);
    }
  });
});
