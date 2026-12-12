import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APACHE_USER, apacheUidNow, cameViaApache, peerRowFromProc, socketRow, uidOfUser } from '../src/lib/viaApache.js';
import { findCallingPane } from '../src/services/callerProcess.js';

// Did a request come through Apache? By who owns the other end of its connection (/proc/net/tcp), never by a header.
const proc = fs.mkdtempSync(path.join(os.tmpdir(), 'cwvia-'));
afterAll(() => { fs.rmSync(proc, { recursive: true, force: true }); });
fs.mkdirSync(path.join(proc, 'net'));

const HEAD = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n';
// A row: the caller's end has local port `from`, remote port 7600 (CodeWorks), owned by `uid`.
const row = (n: number, from: number, uid: number, inode: number, st = '01') => `   ${n}: 0100007F:${from.toString(16).toUpperCase().padStart(4, '0')} 0100007F:1DB0 ${st} 00000000:00000000 00:00000000 00000000  ${uid}        0 ${inode} 1 0000000000000000 20 4 30 10 -1\n`;
const write = (tcp: string, tcp6 = '') => { fs.writeFileSync(path.join(proc, 'net', 'tcp'), HEAD + tcp); fs.writeFileSync(path.join(proc, 'net', 'tcp6'), HEAD + tcp6); };
const req = (remotePort: number, remoteAddress = '127.0.0.1') => ({ socket: { remoteAddress, remotePort, localPort: 7600 } });
const PASSWD = 'root:x:0:0:root:/root:/bin/bash\nwww-data:x:33:33:www-data:/var/www:/usr/sbin/nologin\nowner:x:1000:1000::/home/owner:/bin/bash\n';
const passwdFile = path.join(proc, 'passwd');
fs.writeFileSync(passwdFile, PASSWD);

describe('uidOfUser', () => {
  it('looks a user up by name, never assuming a number', () => {
    expect(uidOfUser(APACHE_USER, PASSWD)).toBe(33);
    expect(uidOfUser(APACHE_USER, PASSWD.replace('www-data:x:33', 'www-data:x:48'))).toBe(48);
    expect(uidOfUser(APACHE_USER, 'root:x:0:0::/root:/bin/bash\n')).toBeNull();
    expect(uidOfUser(APACHE_USER, 'www-data:x:abc:1::/:/bin/false\n')).toBeNull();
  });
});

describe('the other end of the connection', () => {
  it('socketRow gives the inode and the owner uid of the one matching row, and nothing when there are none or two', () => {
    const t = HEAD + row(0, 41000, 33, 111) + row(1, 41002, 1000, 222);
    expect(socketRow([t], 41000, 7600)).toEqual({ inode: '111', uid: 33 });
    expect(socketRow([t], 41002, 7600)).toEqual({ inode: '222', uid: 1000 });
    expect(socketRow([t], 41999, 7600)).toBeNull();
    expect(socketRow([HEAD + row(0, 41000, 33, 111) + row(1, 41000, 1000, 222)], 41000, 7600)).toBeNull();
  });

  it('is Apache\'s only when www-data owns it; anything else, or a connection it cannot find, is not', () => {
    write(row(0, 41000, 33, 111) + row(1, 41002, 1000, 222) + row(2, 41004, 0, 333), row(3, 41006, 33, 444));
    const via = (r: ReturnType<typeof req>) => cameViaApache(r, { proc, passwd: passwdFile });
    expect(via(req(41000))).toBe(true);
    expect(via(req(41006, '::1'))).toBe(true); // tcp6
    expect(via(req(41006, '::ffff:127.0.0.1'))).toBe(true); // an IPv4 caller seen on a dual-stack socket
    expect(via(req(41006, '::ffff:192.168.200.103'))).toBe(false);
    expect(via(req(41002))).toBe(false); // a program of the server's own user
    expect(via(req(41004))).toBe(false); // root's is not www-data's either
    expect(via(req(49999))).toBe(false); // not found
    expect(via(req(41000, '192.168.200.103'))).toBe(false); // not loopback
    expect(via({ socket: {} })).toBe(false);
    expect(peerRowFromProc(req(41000), proc)).toEqual({ inode: '111', uid: 33 });
  });

  it('a failed /etc/passwd read is not remembered: the next ask reads it again', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwpasswd-'));
    try {
      const f = path.join(dir, 'passwd');
      expect(apacheUidNow(f)).toBeNull();
      fs.writeFileSync(f, PASSWD);
      expect(apacheUidNow(f)).toBe(33);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('with no www-data user, or an unreadable /proc, it is false', () => {
    write(row(0, 41000, 33, 111));
    fs.writeFileSync(path.join(proc, 'nobody'), 'root:x:0:0::/root:/bin/bash\n');
    expect(cameViaApache(req(41000), { proc, passwd: path.join(proc, 'nobody') })).toBe(false);
    expect(cameViaApache(req(41000), { proc: path.join(proc, 'missing'), passwd: passwdFile })).toBe(false);
  });
});

describe('X-Forwarded-For in findCallingPane', () => {
  const pane = { tmux: 'cw-a-1', id: 'A', pid: async () => 10 };
  const deps = (via: boolean) => ({ peerInode: () => '555', childrenOf: () => [], holds: (pid: number) => pid === 10, viaApache: () => via });
  const r = { socket: { remoteAddress: '127.0.0.1', remotePort: 1, localPort: 7600 }, headers: { 'x-forwarded-for': '192.168.200.103' } };

  it('is believed (a browser, so no session) only when the connection is Apache\'s; from anything else the header is ignored and the search goes on', async () => {
    expect(await findCallingPane(r, [pane], deps(true))).toBeNull();
    expect(await findCallingPane(r, [pane], deps(false))).toEqual({ tmux: 'cw-a-1', id: 'A' }); // a session\'s curl with a header added
  });
  it('without a viaApache check the header is believed, as before (older callers)', async () => {
    const { viaApache: _v, ...old } = deps(false);
    expect(await findCallingPane(r, [pane], old)).toBeNull();
  });
});
