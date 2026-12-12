import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FolderProbe, LOCKED, NEVER_OPENED, SKIPPED, chainOf, lockedSentence, lockedWhy, parseMountinfo, pathProblem, pickWhy, resetFolderSafetyCache, skippedWhy, type SafetyOptions,
} from '../src/lib/folderSafety.js';
import { IN_CLEAN_SOURCE } from './edition.js';
import { profile } from '../src/profile/index.js';

// The design notes: which folders the folder browser locks, never lists, and lets the owner pick. Everything here lives in a
// throwaway folder with a fake home, data folders, mount table and user list; the real home is never written.

let tmp: string;
let home: string;
let o: SafetyOptions;
const uid = process.getuid!();
/** mkdir -p under tmp, every level made 0755 (config.ts sets umask 077, which would make them private), the last one `mode`. */
const mk = (p: string, mode = 0o755) => {
  let cur = tmp;
  for (const part of path.relative(tmp, p).split(path.sep)) {
    cur = path.join(cur, part);
    if (!fs.existsSync(cur)) { fs.mkdirSync(cur); fs.chmodSync(cur, 0o755); }
  }
  fs.chmodSync(p, mode);
  return p;
};

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwsafety-')));
  home = mk(path.join(tmp, 'home', 'sam'));
  for (const d of ['.ssh', '.config/rclone', '.config/nvim', '.config/Bitwarden CLI', '.config/google-chrome-beta', '.local/share/keyrings', '.local/state/codeworks/folder-sessions']) mk(path.join(home, d));
  mk(path.join(home, '.private'), 0o700);
  mk(path.join(home, '.private', 'sub'));
  mk(path.join(home, '.shared'), 0o755);
  mk(path.join(home, '.config', 'someapp'), 0o700);
  mk(path.join(home, '.local', 'share', 'vitest'), 0o700);
  mk(path.join(home, 'wip'), 0o700); // not a dot-folder: the owner's own private folder is fine
  mk(path.join(tmp, 'data'));
  mk(path.join(tmp, 'state'));
  mk(path.join(tmp, 'claude'));
  for (const d of ['work', 'proj/.git/hooks', 'disk/vfat', 'nfs/x', 'fuse/y', 'img/z', 'a/lost+found', 'readonly']) mk(path.join(tmp, d));
  fs.chmodSync(path.join(tmp, 'readonly'), 0o500);
  mk(path.join(tmp, 'shared'), 0o777);
  fs.chmodSync(path.join(tmp, 'shared'), 0o777); // umask can't narrow it
  mk(path.join(tmp, 'shared', 'kid'));
  fs.writeFileSync(path.join(tmp, 'file.txt'), 'x');
  fs.symlinkSync(path.join(home, '.ssh'), path.join(tmp, 'innocent'));
  fs.symlinkSync(path.join(tmp, 'data'), path.join(tmp, 'data-link'));
  // Links for the walk: a chain (relative), ".." after a link, a loop, and links into the drives below.
  fs.symlinkSync('chain2', path.join(tmp, 'chain1'));
  fs.symlinkSync('work', path.join(tmp, 'chain2'));
  fs.symlinkSync(`${tmp}/chain1/../a`, path.join(tmp, 'up'));
  fs.symlinkSync('loop2', path.join(tmp, 'loop1'));
  fs.symlinkSync('loop1', path.join(tmp, 'loop2'));
  fs.symlinkSync(path.join(tmp, 'nfs', 'x'), path.join(tmp, 'to-nfs'));
  fs.symlinkSync('../../fuse/y', path.join(home, '.gd')); // a dot-link in the home into the add-on drive
  mk(path.join(tmp, 'closed', 'x'));
  fs.chmodSync(path.join(tmp, 'closed'), 0o000);
  // Mounts as /proc/self/mountinfo shows them: optional fields, and \040 for a space.
  const mi = (id: number, dev: string, point: string, type: string) => `${id} 1 ${dev} / ${point.replace(/ /g, '\\040')} rw,relatime shared:${id} - ${type} src rw`;
  fs.writeFileSync(path.join(tmp, 'mountinfo'), [
    mi(1, '252:0', '/', 'ext4'), mi(2, '0:22', '/proc', 'proc'), mi(3, '0:5', '/tmp', 'tmpfs'), mi(4, '259:1', '/data', 'ext4'),
    mi(5, '0:60', path.join(tmp, 'nfs'), 'nfs4'), mi(6, '0:61', path.join(tmp, 'fuse'), 'fuse.sshfs'), mi(7, '7:3', path.join(tmp, 'img'), 'squashfs'),
    mi(8, '8:17', path.join(tmp, 'disk', 'vfat'), 'vfat'), mi(9, '252:0', path.join(tmp, 'bind of root'), 'ext4'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(tmp, 'passwd'), `root:x:0:0:root:/root:/bin/bash\nsam:x:${uid}:${uid}::/home/sam:/bin/bash\n`);
  o = {
    home, dataDir: path.join(tmp, 'data'), claudeDir: path.join(tmp, 'claude'), stateDir: path.join(tmp, 'state'), uid,
    mountinfo: path.join(tmp, 'mountinfo'), passwd: path.join(tmp, 'passwd'), testTmp: true,
  };
});
beforeEach(() => resetFolderSafetyCache());
afterAll(() => {
  fs.chmodSync(path.join(tmp, 'readonly'), 0o755);
  fs.chmodSync(path.join(tmp, 'closed'), 0o755);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('paths the web may send', () => {
  it('only full paths of plain text, without control characters, at most 4096 bytes', () => {
    expect(pathProblem('/home/sam/wip')).toBeNull();
    expect(pathProblem('/srv/DOT Forms')).toBeNull(); // a space is fine
    expect(pathProblem('relative/x')).toMatch(/full folder path/);
    expect(pathProblem(5)).toMatch(/full folder path/);
    expect(pathProblem('/tmp/a\nb')).toMatch(/control characters/);
    expect(pathProblem('/tmp/a\u001bb')).toMatch(/control characters/);
    expect(pathProblem('/tmp/a\u007fb')).toMatch(/control characters/);
    expect(pathProblem('/' + 'x'.repeat(4096))).toMatch(/too long/);
    expect(pathProblem('/tmp/\ud800')).toMatch(/valid text/);
  });
  it('reads the mount table, escapes and optional fields included', () => {
    const m = parseMountinfo(fs.readFileSync(path.join(tmp, 'mountinfo'), 'utf8'));
    expect(m[0]).toEqual({ point: '/', type: 'ext4', dev: '252:0' });
    expect(m.find((x) => x.type === 'fuse.sshfs')?.point).toBe(path.join(tmp, 'fuse'));
    expect(m.at(-1)?.point).toBe(path.join(tmp, 'bind of root'));
    expect(chainOf('/a/b')).toEqual(['/', '/a', '/a/b']);
    expect(chainOf('/')).toEqual(['/']);
  });
});

describe('lockedWhy: shown with a lock, never opened or picked', () => {
  it('(a) a folder of logins or keys anywhere, and a git repository\'s internals', () => {
    expect(lockedWhy(path.join(home, '.ssh'), o)).toBe(LOCKED.keys);
    expect(lockedWhy(path.join(tmp, 'anywhere', '.gnupg', 'x'), o)).toBe(LOCKED.keys);
    for (const seg of ['.aws', '.azure', '.kube', '.docker', '.codeworks', '.claude', '.pki', '.android', '.gemini', '.grok', '.copilot', '.composio', '.vscode-server', '.mozilla', '.thunderbird', '.password-store']) {
      expect(lockedWhy(path.join(tmp, 'p', seg), o), seg).toBe(LOCKED.keys);
    }
    expect(lockedWhy(path.join(tmp, 'proj', '.git'), o)).toBe(LOCKED.git);
    expect(lockedWhy(path.join(tmp, 'proj', '.git', 'hooks'), o)).toBe(LOCKED.git);
    expect(lockedWhy(path.join(tmp, 'proj'), o)).toBeNull();
    expect(lockedWhy(path.join(tmp, 'p', '.github'), o)).toBeNull(); // only the exact names
  });
  it.skipIf(IN_CLEAN_SOURCE)('(b) the login folders inside a home', () => {
    for (const d of ['.config/rclone', '.config/rclone/rclone.conf', ...profile().lockedConfigFolders.map((f) => `.config/${f}`), '.config/gh', '.config/Bitwarden CLI', '.config/google-chrome-beta/Default', '.config/Code', '.config/pulse',
      '.local/share/keyrings', '.local/share/mkcert', ...profile().lockedStateFolders.map((f) => `.local/state/${f}`), '.local/state/codeworks/folder-sessions']) {
      expect(lockedWhy(path.join(home, d), o), d).toBe(LOCKED.keys);
    }
    expect(lockedWhy(path.join(home, '.config', 'nvim'), o)).toBeNull();
    expect(lockedWhy(path.join(home, '.config'), o)).toBeNull();
    expect(lockedWhy(path.join(home, '.local', 'state'), o)).toBeNull();
    expect(lockedWhy(path.join(home, '.configx', 'rclone'), o)).toBeNull();
  });
  it.skipIf(IN_CLEAN_SOURCE)("(c) other users' folders, the system's login folders and backups", () => {
    expect(lockedWhy(home, o)).toBeNull();
    expect(lockedWhy(path.join(home, 'wip'), o)).toBeNull();
    expect(lockedWhy('/root', o)).toBe(LOCKED.user);
    expect(lockedWhy('/root/x', o)).toBe(LOCKED.user);
    expect(lockedWhy('/home/zz-nobody', o)).toBe(LOCKED.user); // every /home/<user> but the owner's (here a fake home elsewhere)
    expect(lockedWhy('/home/zz-nobody/projects', o)).toBe(LOCKED.user);
    expect(lockedWhy('/home', o)).toBeNull();
    for (const d of ['/etc/ssh', '/etc/ssl/private', ...profile().lockedKeyFolders, '/etc/credstore', '/etc/credstore.encrypted', '/etc/codeworks/tls', '/etc/letsencrypt/live', '/etc/wireguard',
      '/etc/NetworkManager/system-connections', '/var/lib/tailscale', '/var/lib/private', '/var/lib/mariadb', '/var/lib/mysql', '/var/lib/postgresql/16']) {
      expect(lockedWhy(d, o), d).toBe(LOCKED.keys);
    }
    for (const d of ['/backup', '/backup/a', '/srv/backups', '/srv/backups/x', '/var/backups', '/var/lib/data-backup']) expect(lockedWhy(d, o), d).toBe(LOCKED.backups);
    for (const d of ['/etc', '/etc/ssl', '/etc/apache2', '/var/lib', '/data', '/srv/backupsx', '/']) expect(lockedWhy(d, o), d).toBeNull();
  });
  it("(d) CodeWorks' and Claude Code's own data, and the folder sessions' own folders", () => {
    expect(lockedWhy(path.join(tmp, 'data'), o)).toBe(LOCKED.codeworks);
    expect(lockedWhy(path.join(tmp, 'data', 'sent-files', 'x'), o)).toBe(LOCKED.codeworks);
    expect(lockedWhy(path.join(tmp, 'state', 'folder-sessions', 'abcd1234'), o)).toBe(LOCKED.codeworks);
    expect(lockedWhy(path.join(tmp, 'claude', 'projects'), o)).toBe(LOCKED.claude);
    expect(lockedWhy(path.join(tmp, 'database'), o)).toBeNull(); // a neighbour whose name only starts the same
  });
  it('(e) a private settings folder: a dot-folder in the home, or a folder in ~/.config or ~/.local/share|state, with no group or other access', () => {
    expect(lockedWhy(path.join(home, '.private'), o)).toBe(LOCKED.private);
    expect(lockedWhy(path.join(home, '.private', 'sub'), o)).toBe(LOCKED.private); // and everything in it
    expect(lockedWhy(path.join(home, '.config', 'someapp'), o)).toBe(LOCKED.private);
    expect(lockedWhy(path.join(home, '.config', 'someapp', 'x'), o)).toBe(LOCKED.private);
    expect(lockedWhy(path.join(home, '.local', 'share', 'vitest'), o)).toBe(LOCKED.private);
    expect(lockedWhy(path.join(home, '.shared'), o)).toBeNull();
    expect(lockedWhy(path.join(home, 'wip'), o)).toBeNull(); // 0700 but not a settings folder
  });
  it('checks the real path too: a link to a locked folder is locked', () => {
    expect(lockedWhy(path.join(tmp, 'innocent'), o)).toBe(LOCKED.keys);
    expect(lockedWhy(path.join(tmp, 'innocent', 'id_ed25519.d'), o)).toBe(LOCKED.keys);
  });
  it('the same folder reached another way (bind mount, or a data folder configured through a link) is locked by device and inode', () => {
    const viaLink = { ...o, dataDir: path.join(tmp, 'data-link') }; // configured through the link; the real folder is tmp/data
    expect(lockedWhy(path.join(tmp, 'data'), viaLink)).toBe(LOCKED.codeworks);
    expect(lockedWhy(path.join(tmp, 'data', 'not-made-yet'), viaLink)).toBe(LOCKED.codeworks);
    expect(lockedWhy(path.join(tmp, 'work'), viaLink)).toBeNull();
  });
});

describe('walk: where a path really leads, one folder at a time', () => {
  it('follows links the way the kernel does: relative and absolute, and ".." after a link means the target\'s parent', () => {
    const p = new FolderProbe(o);
    expect(p.walk(path.join(tmp, 'chain1'))).toEqual({ real: path.join(tmp, 'work'), rest: [] });
    expect(p.walk(path.join(tmp, 'up'))).toEqual({ real: path.join(tmp, 'a'), rest: [] });
    for (const x of ['chain1', 'up', 'innocent', 'data-link', 'work']) expect(p.realpath(path.join(tmp, x)), x).toBe(fs.realpathSync.native(path.join(tmp, x)));
    expect(p.realpath(home)).toBe(home);
  });
  it('says where and why it stopped: missing (with the rest of the path), a file on the way, a loop, no access', () => {
    const p = new FolderProbe(o);
    expect(p.walk(path.join(tmp, 'chain1', 'not', 'made'))).toEqual({ real: path.join(tmp, 'work'), rest: ['not', 'made'], error: 'ENOENT' });
    expect(p.realpath(path.join(tmp, 'chain1', 'not'))).toBeNull();
    expect(p.walk(path.join(tmp, 'file.txt', 'x'))).toEqual({ real: path.join(tmp, 'file.txt'), rest: ['x'], error: 'ENOTDIR' });
    expect(p.walk(path.join(tmp, 'file.txt'))).toEqual({ real: path.join(tmp, 'file.txt'), rest: [] }); // a file itself: the caller says "not a folder"
    expect(p.walk(path.join(tmp, 'loop1'))).toMatchObject({ error: 'ELOOP' });
    if (uid !== 0) expect(p.walk(path.join(tmp, 'closed', 'x'))).toEqual({ real: path.join(tmp, 'closed'), rest: ['x'], error: 'EACCES' });
  });
  it('stops before a network or add-on drive, a system folder or an image, by the mount table alone', () => {
    const p = new FolderProbe(o);
    expect(p.walk(path.join(tmp, 'to-nfs'))).toEqual({ real: path.join(tmp, 'nfs'), rest: ['x'], skipped: SKIPPED.drive });
    expect(p.walk(path.join(home, '.gd', 'deeper'))).toEqual({ real: path.join(tmp, 'fuse'), rest: ['y', 'deeper'], skipped: SKIPPED.drive });
    expect(p.walk(path.join(tmp, 'nfs'))).toEqual({ real: path.join(tmp, 'nfs'), rest: [], skipped: SKIPPED.drive });
    expect(p.walk('/proc/self/cwd')).toEqual({ real: '/proc', rest: ['self', 'cwd'], skipped: SKIPPED.system });
    expect(p.walk(path.join(tmp, 'img', 'z'))).toEqual({ real: path.join(tmp, 'img'), rest: ['z'], skipped: SKIPPED.system });
    expect(p.realpath(path.join(tmp, 'to-nfs'))).toBeNull();
  });
  it.skipIf(uid === 0)('a link into a drive gets the drive\'s reason without anything in the drive being looked at', async () => {
    // The fake drives are plain folders here. Made unreadable, any look inside them would show: as "a link that leads
    // nowhere", a folder CodeWorks can't open, or no lock at all.
    for (const d of ['nfs', 'fuse']) fs.chmodSync(path.join(tmp, d), 0o000);
    try {
      for (const x of [path.join(tmp, 'to-nfs'), path.join(home, '.gd'), path.join(home, '.gd', 'deeper')]) {
        expect(lockedWhy(x, o), x).toBe(SKIPPED.drive);
        expect(pickWhy(x, o), x).toBe(NEVER_OPENED);
      }
      expect(await new FolderProbe(o).walkAsync(path.join(home, '.gd'))).toEqual({ real: path.join(tmp, 'fuse'), rest: ['y'], skipped: SKIPPED.drive });
    } finally { for (const d of ['nfs', 'fuse']) fs.chmodSync(path.join(tmp, d), 0o755); }
  });
});

describe('a home folder configured through a link', () => {
  it('its login and private settings folders are locked by their real paths too', () => {
    const link = path.join(tmp, 'home-link');
    fs.symlinkSync(home, link);
    try {
      const viaLink = { ...o, home: link };
      expect(lockedWhy(path.join(home, '.config', 'rclone'), viaLink)).toBe(LOCKED.keys);
      expect(lockedWhy(path.join(home, '.local', 'share', 'keyrings'), viaLink)).toBe(LOCKED.keys);
      expect(lockedWhy(path.join(home, '.private'), viaLink)).toBe(LOCKED.private);
      expect(lockedWhy(path.join(home, '.config', 'someapp'), viaLink)).toBe(LOCKED.private);
      expect(lockedWhy(path.join(link, '.config', 'rclone'), viaLink)).toBe(LOCKED.keys);
      expect(lockedWhy(path.join(home, 'wip'), viaLink)).toBeNull();
      expect(lockedWhy(home, viaLink)).toBeNull(); // the home itself, by either path, is the owner's own
      expect(lockedWhy(link, viaLink)).toBeNull();
      expect(pickWhy(path.join(home, '.config', 'rclone'), viaLink)).toBe(lockedSentence(LOCKED.keys));
      expect(pickWhy(home, viaLink)).toBeNull();
    } finally { fs.rmSync(link); }
  });
});

describe('skippedWhy: never listed', () => {
  it('system and pseudo folders, every lost+found, and container storage', () => {
    for (const d of ['/proc', '/proc/1', '/sys/class', '/dev', '/run/user/1000', '/snap', '/boot/efi', '/lost+found', '/cdrom', '/bin', '/sbin', '/lib', '/lib64',
      '/var/lib/docker/x', '/var/lib/containerd', '/opt/containerd', path.join(tmp, 'a', 'lost+found')]) expect(skippedWhy(d, o), d).toBe(SKIPPED.system);
    for (const d of ['/', '/usr', '/usr/lib', '/var', '/opt', '/data', '/tmp', path.join(tmp, 'work')]) expect(skippedWhy(d, o), d).toBeNull();
  });
  it('folders on pseudo file systems and images, and network or add-on drives (never opened)', () => {
    expect(skippedWhy(path.join(tmp, 'img', 'z'), o)).toBe(SKIPPED.system); // squashfs
    expect(skippedWhy(path.join(tmp, 'nfs'), o)).toBe(SKIPPED.drive);
    expect(skippedWhy(path.join(tmp, 'nfs', 'x', 'deeper'), o)).toBe(SKIPPED.drive);
    expect(skippedWhy(path.join(tmp, 'fuse', 'y'), o)).toBe(SKIPPED.drive); // fuse.sshfs
    expect(skippedWhy(path.join(tmp, 'disk', 'vfat'), o)).toBeNull(); // a local disk, just not one sessions use
  });
  it('notes a drive of its own', () => {
    const p = new FolderProbe(o);
    expect(p.mountNote('/data')).toBe('separate drive, not covered by snapshots');
    expect(p.mountNote('/tmp')).toBe('cleared at restart');
    expect(p.mountNote(path.join(tmp, 'bind of root'))).toBeUndefined(); // another view of the main drive
    expect(p.mountNote('/')).toBeUndefined();
    expect(p.mountNote(path.join(tmp, 'work'))).toBeUndefined();
    expect(p.mountNote('/proc')).toBeUndefined(); // never listed anyway: no note
    expect(p.mountNote(path.join(tmp, 'nfs'))).toBeUndefined();
    expect(lockedSentence(LOCKED.backups)).toBe("This folder is locked: backups (copies of keys and of other sessions' data).");
  });
});

describe('pickWhy: a session folder Claude can work in without sudo', () => {
  it('a real folder the owner owns and can write, on a local disk', () => {
    expect(pickWhy(path.join(tmp, 'work'), o)).toBeNull();
    expect(pickWhy(path.join(home, 'wip'), o)).toBeNull();
    expect(pickWhy(home, o)).toBeNull();
  });
  it('never a locked or system folder, a missing folder or a file', () => {
    expect(pickWhy(path.join(home, '.ssh'), o)).toBe(lockedSentence(LOCKED.keys));
    expect(pickWhy(path.join(tmp, 'innocent'), o)).toBe(lockedSentence(LOCKED.keys));
    expect(pickWhy(path.join(tmp, 'nfs', 'x'), o)).toMatch(/never opens system folders or network drives/);
    expect(pickWhy(path.join(tmp, 'nope'), o)).toBe("That folder doesn't exist.");
    expect(pickWhy(path.join(tmp, 'file.txt'), o)).toBe('That is not a folder.');
    expect(pickWhy(path.join(tmp, 'a\nb'), o)).toMatch(/control characters/);
  });
  it('not the whole computer or /home', () => {
    expect(pickWhy('/', { ...o, uid: 0 })).toMatch(/whole computer/);
    expect(pickWhy('/home', { ...o, uid: 0 })).toMatch(/every user's home folder/);
  });
  it('not a folder someone else owns (Claude would need sudo)', () => {
    expect(pickWhy(path.join(tmp, 'work'), { ...o, uid: uid + 4242 })).toBe(`${path.join(tmp, 'work')} belongs to sam: Claude would need sudo to write the required CLAUDE.md there`);
    if (fs.existsSync('/etc/apache2')) expect(pickWhy('/etc/apache2', o)).toBe('/etc/apache2 belongs to root: Claude would need sudo to write the required CLAUDE.md there');
  });
  it('not a folder CodeWorks can\'t write', () => {
    if (uid === 0) return; // root writes anyway
    expect(pickWhy(path.join(tmp, 'readonly'), o)).toMatch(/can't both read and write/);
  });
  it('not a shared folder (anyone can write it or a folder above it)', () => {
    expect(pickWhy(path.join(tmp, 'shared'), o)).toMatch(/^This folder is shared/);
    expect(pickWhy(path.join(tmp, 'shared', 'kid'), o)).toBe(`${path.join(tmp, 'shared')} is shared: every user on this computer can write in it (like /tmp), so it can't be a session folder.`);
    // Without the test harness's allowance, /tmp itself (world-writable) rules out everything in it.
    expect(pickWhy(path.join(tmp, 'work'), { ...o, testTmp: false })).toMatch(/^\/tmp is shared/);
  });
  it('only on this computer\'s own disks', () => {
    expect(pickWhy(path.join(tmp, 'disk', 'vfat'), o)).toMatch(/on a vfat file system/);
    // Real mounts: /tmp is tmpfs, cleared at restart (checked past the shared /tmp with a mount table that says so).
    const tmpfsOnly = path.join(tmp, 'mountinfo-tmpfs');
    fs.writeFileSync(tmpfsOnly, '1 1 252:0 / / rw - ext4 src rw\n2 1 0:5 / /tmp rw - tmpfs tmpfs rw\n');
    expect(new FolderProbe({ ...o, mountinfo: tmpfsOnly, testTmp: false }).mountOf(path.join(tmp, 'work'))?.type).toBe('tmpfs');
  });
});
