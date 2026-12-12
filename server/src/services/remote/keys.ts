import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA_DIR } from '../../config.js';

/**
 * CodeWorks' own SSH identity for reaching boxes (build contracts). It is CodeWorks' key, not
 * the owner's ~/.ssh one: Settings shows its public half for him to add on a box, and taking it off a box cuts CodeWorks off
 * without touching his own logins. It lives in DATA_DIR/ssh (0700) beside CodeWorks' other secrets, the private key 0600.
 * known_hosts there too: a box's host key is learned on its first connect (accept-new) and a changed key is refused after.
 */
export const SSH_DIR = path.join(DATA_DIR, 'ssh');

export function keyPath(): string { return path.join(SSH_DIR, 'id_ed25519'); }
export function knownHostsPath(): string { return path.join(SSH_DIR, 'known_hosts'); }

/** Run a local tool (ssh-keygen) with `input` on its stdin; never throws. Exported for its test. */
export function sh(bin: string, args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(bin, args, { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      // execFile's error carries the exit code as a number, or a string such as ENOENT when the program is missing.
      const c = (err as { code?: unknown } | null)?.code;
      const code = !err ? 0 : typeof c === 'number' ? c : -1;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
    // A program that exits before reading all its input (or one that is missing) makes the write fail with EPIPE; with
    // no listener that error would be thrown out of the event loop and end CodeWorks. Its exit code still comes above.
    child.stdin?.on('error', () => { /* the program ended before reading it all */ });
    child.stdin?.end(input ?? '');
  });
}

let making: Promise<string> | null = null;

/**
 * The private key's path, making the key pair first when it is missing (ed25519, no passphrase: CodeWorks runs unattended,
 * and the folder's 0700 plus the file's 0600 are what guard it, as for the other secrets in DATA_DIR). Two callers at once
 * share one ssh-keygen run, since a second run would stop at its "overwrite?" question. An existing private key is never
 * deleted or replaced: boxes already trust it, so when only its .pub is missing the .pub is rebuilt from it
 * (`ssh-keygen -y`). Only a .pub left without its private key is removed, to make a fresh pair.
 */
export function ensureKey(): Promise<string> {
  const key = keyPath();
  if (fs.existsSync(key) && fs.existsSync(`${key}.pub`)) return Promise.resolve(key);
  making ??= (async () => {
    fs.mkdirSync(SSH_DIR, { recursive: true, mode: 0o700 });
    fs.chmodSync(SSH_DIR, 0o700);
    if (fs.existsSync(key)) {
      const r = await sh('ssh-keygen', ['-y', '-f', key]);
      const line = r.stdout.trim();
      if (r.code !== 0 || !line) throw new Error(`ssh-keygen could not read CodeWorks' key to rebuild its public half: ${r.stderr.trim() || `exit ${r.code}`}`);
      fs.writeFileSync(`${key}.pub`, line + '\n', { mode: 0o644 });
      fs.chmodSync(`${key}.pub`, 0o644);
      return key;
    }
    // A public half with no private key can't be used, and ssh-keygen would stop at its "overwrite?" question.
    fs.rmSync(`${key}.pub`, { force: true });
    const r = await sh('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `codeworks@${os.hostname()}`, '-f', key]);
    if (r.code !== 0 || !fs.existsSync(key)) throw new Error(`ssh-keygen could not make CodeWorks' key: ${r.stderr.trim() || `exit ${r.code}`}`);
    fs.chmodSync(key, 0o600);
    return key;
  })().finally(() => { making = null; });
  return making;
}

/** The public key line to put in a box user's ~/.ssh/authorized_keys (made first when missing). */
export async function publicKey(): Promise<string> {
  const key = await ensureKey();
  return fs.readFileSync(`${key}.pub`, 'utf8').trim();
}

/** How ssh writes a host in known_hosts: the bare address on port 22, "[address]:port" on any other. */
export function knownHostsName(address: string, sshPort = 22): string {
  return sshPort === 22 ? address : `[${address}]:${sshPort}`;
}

/**
 * The fingerprint of the host key CodeWorks learned for this box ("ED25519 SHA256:..."), or null before its first connect.
 * ssh-keygen finds the line (hashed or not) with -F and prints its fingerprint with -l; Settings shows it so the owner can
 * compare it with the box's own (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the box).
 */
export async function hostKeyFingerprint(box: { address: string; sshPort?: number }, file = knownHostsPath()): Promise<string | null> {
  if (!fs.existsSync(file)) return null;
  const found = await sh('ssh-keygen', ['-F', knownHostsName(box.address, box.sshPort ?? 22), '-f', file]);
  const lines = found.stdout.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  if (found.code !== 0 || !lines.length) return null;
  const fp = await sh('ssh-keygen', ['-l', '-f', '-'], lines[0] + '\n');
  // "256 SHA256:abc... <host> (ED25519)"
  const m = /^\d+\s+(\S+)\s.*\(([^)]+)\)\s*$/m.exec(fp.stdout);
  return fp.code === 0 && m ? `${m[2]} ${m[1]}` : null;
}
