import fs from 'node:fs';
import path from 'node:path';
import { CLAUDE_DIR, DATA_DIR, HOME, STATE_DIR } from '../config.js';
import { profile } from '../profile/index.js';

/**
 * Which folders CodeWorks shows, opens and starts sessions in (a session in any folder, picked in an
 * Explorer-style folder browser). The server decides; the web keeps no list of its own.
 *
 *   locked   (lockedWhy):  listed with a lock and a plain reason, never opened or picked: logins and keys, other
 *                          users' folders, backups, CodeWorks' and Claude Code's own data, private settings folders.
 *                          The same list is applied wherever a folder is opened or used: the folder browser, every
 *                          session start (a folder inside a project too: services/sessions.ts projectStartDir) and
 *                          project roots (routes/projects.ts isAllowedRoot).
 *   skipped  (skippedWhy): never listed: system and pseudo file systems, network and add-on drives.
 *   pickable (pickWhy):    can be a folder session's folder: a real folder the owner owns and can write, not shared with
 *                          other users, on a local disk. Everything else can be browsed but not picked, with the reason.
 *                          A folder inside a project starts a project session instead (resolveProjectDir and the locks).
 *
 * Both the path as typed (normalized) and its real path are checked. The real path is found one folder at a time
 * (walk), never stepping into a system folder or a network or add-on drive, so a link into one is never followed.
 * The folders at absolute places, (c) and (d) below, are also matched by device and inode, so a bind mount or another
 * alias of one is locked too; the home folder's own rules, (b) and (e), go by its path, typed or real.
 */

export interface SafetyOptions {
  /** The service user's home folder (default: config HOME). */
  home?: string;
  /** CodeWorks' data folder (default DATA_DIR, which honours CODEWORKS_DATA_DIR). */
  dataDir?: string;
  /** Claude Code's own folder (default CLAUDE_DIR, ~/.claude). */
  claudeDir?: string;
  /** CodeWorks' state folder, which holds the folder sessions' files (default STATE_DIR). */
  stateDir?: string;
  /** The service user's uid (default: this process's). */
  uid?: number;
  /** Where mounts and user names are read from (tests point these at their own files). */
  mountinfo?: string;
  passwd?: string;
  /**
   * Unit tests only: a folder inside /tmp counts as private and on a local disk (/tmp itself is shared with every user
   * and cleared at restart). Default: the harness flag isAllowedRoot also honours (CODEWORKS_TEST_ALLOW_TMP_ROOTS).
   */
  testTmp?: boolean;
}

/** Why a folder is locked, in plain words (the folder browser shows them beside the lock). */
export const LOCKED = {
  keys: 'holds logins or keys',
  git: "a git repository's internals",
  user: "another user's folder",
  backups: "backups (copies of keys and of other sessions' data)",
  codeworks: "CodeWorks' own data",
  claude: "Claude Code's own data",
  private: 'a private settings folder',
} as const;

/** Why a folder is never listed. */
export const SKIPPED = { system: 'a system folder', drive: 'a network or add-on drive (never opened: a slow one would stall CodeWorks)' } as const;

/** (a) A path segment that holds logins or keys, anywhere in a path. */
const KEY_SEGMENTS = new Set(['.ssh', '.gnupg', '.password-store', '.aws', '.azure', '.kube', '.docker', '.codeworks', '.claude', '.claude2', '.pki',
  '.android', '.gemini', '.grok', '.copilot', '.composio', '.vscode-server', '.mozilla', '.thunderbird']);
/** (b) Inside any home folder (relative to it). */
const HOME_KEY_FOLDERS = new RegExp('^(\\.config/(' + [...profile().lockedConfigFolders, 'rclone', 'gcloud', 'gh', 'hub', 'op', '1Password', 'Bitwarden[^/]*', 'Code', 'google-chrome[^/]*', 'chromium', 'BraveSoftware', 'pulse'].join('|') + ')'
  + '|\\.local/share/(keyrings|mkcert|pki)|\\.local/state/(' + [...profile().lockedStateFolders, 'codeworks'].join('|') + '))(/|$)');
/** (c) Absolute folders that hold logins or keys, and backups. */
const KEY_FOLDERS = ['/etc/ssh', '/etc/ssl/private', ...profile().lockedKeyFolders, '/etc/credstore', '/etc/credstore.encrypted', '/etc/codeworks/tls', '/etc/letsencrypt',
  '/etc/wireguard', '/etc/NetworkManager/system-connections', '/var/lib/tailscale', '/var/lib/private',
  '/var/lib/mariadb', '/var/lib/mysql', '/var/lib/postgresql'];
const BACKUP_FOLDERS = ['/backup', ...profile().lockedBackupFolders, '/var/backups', '/var/lib/data-backup'];
/** (e) Private settings folders: a dot-folder directly in a home, or any folder directly in these (relative to a home). */
const SETTINGS_PARENTS = ['.config', '.local/share', '.local/state'];

/** Never listed: system and pseudo folders, and the usr-merge links that only repeat /usr. */
const SKIP_TOP = ['/proc', '/sys', '/dev', '/run', '/snap', '/boot', '/lost+found', '/cdrom', '/bin', '/sbin', '/lib', '/lib64',
  '/var/lib/docker', '/var/lib/containerd', '/opt/containerd'];
/** Never listed: pseudo file systems and read-only images. */
const SKIP_TYPES = new Set(['proc', 'sysfs', 'devtmpfs', 'devpts', 'cgroup', 'cgroup2', 'securityfs', 'debugfs', 'tracefs', 'bpf', 'pstore', 'efivarfs',
  'configfs', 'fusectl', 'mqueue', 'hugetlbfs', 'binfmt_misc', 'autofs', 'nsfs', 'rpc_pipefs', 'squashfs', 'overlay']);
/** Never opened: network and add-on (FUSE) file systems. A hung one would tie up the threads every file call in CodeWorks shares. */
const DRIVE_TYPES = new Set(['nfs', 'nfs4', 'cifs', 'smb3', 'sshfs', 'fuse', 'fuseblk', '9p', 'davfs', 'ceph', 'glusterfs']);
/** Session folders must be on one of these (this computer's own disks). */
const LOCAL_TYPES = new Set(['ext4', 'xfs', 'btrfs', 'f2fs', 'zfs']);

export const MAX_PATH_BYTES = 4096;
const TTL_MS = 30_000;
/** A walk gives up after following this many links (the kernel's own limit), as a loop. */
const MAX_LINKS = 40;
/** pickWhy's answer for a folder in (or leading into) a system folder or a network or add-on drive. */
export const NEVER_OPENED = 'CodeWorks never opens system folders or network drives, so this one can\'t be a session folder.';

const within = (p: string, dir: string) => p === dir || p.startsWith(dir === '/' ? '/' : dir + '/');
/** '/', '/a', '/a/b' … p (an absolute, normalized path). */
export const chainOf = (p: string): string[] => {
  const out = ['/'];
  for (const part of p.split('/').filter(Boolean)) out.push(path.join(out[out.length - 1], part));
  return out;
};

/** Why a path typed or sent by the web can't be used at all, or null. */
export function pathProblem(p: unknown): string | null {
  if (typeof p !== 'string' || !p.startsWith('/')) return 'That is not a full folder path (it must start with /).';
  if (/[\u0000-\u001f\u007f]/.test(p)) return "That path has control characters in it, so CodeWorks won't use it.";
  if (Buffer.byteLength(p) > MAX_PATH_BYTES) return `That path is too long (over ${MAX_PATH_BYTES} bytes).`;
  if (Buffer.from(p, 'utf8').toString('utf8') !== p) return "That path isn't valid text.";
  return null;
}

// ---------------------------------------------------------------- what the box looks like (cached ~30 s)

export interface Mount { point: string; type: string; dev: string }

/** /proc/self/mountinfo → mounts in mount order (a later mount on the same point hides the earlier one). */
export function parseMountinfo(text: string): Mount[] {
  const unescape = (s: string) => s.replace(/\\([0-7]{3})/g, (_m, o: string) => String.fromCharCode(parseInt(o, 8)));
  const out: Mount[] = [];
  for (const line of text.split('\n')) {
    const sep = line.indexOf(' - ');
    if (sep < 0) continue;
    const left = line.slice(0, sep).split(' ');
    const type = line.slice(sep + 3).split(' ')[0];
    if (left.length < 5 || !type) continue;
    out.push({ point: unescape(left[4]), type, dev: left[2] });
  }
  return out;
}

const caches = new Map<string, { at: number; value: unknown }>();
function cached<T>(key: string, make: () => T): T {
  const hit = caches.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as T;
  const value = make();
  caches.set(key, { at: Date.now(), value });
  return value;
}
/** Tests: forget the cached mounts, user names and locked folders (they are re-read every 30 s otherwise). */
export function resetFolderSafetyCache() { caches.clear(); }

const mountsOf = (file: string) => cached(`mounts:${file}`, () => { try { return parseMountinfo(fs.readFileSync(file, 'utf8')); } catch { return [] as Mount[]; } });
const usersOf = (file: string) => cached(`users:${file}`, () => {
  const m = new Map<number, string>();
  try { for (const l of fs.readFileSync(file, 'utf8').split('\n')) { const f = l.split(':'); if (f.length > 2 && /^\d+$/.test(f[2])) m.set(Number(f[2]), f[0]); } } catch { /* none */ }
  return m;
});

interface Env { home: string; own: Array<[string, string]>; uid: number; mountinfo: string; passwd: string; testTmp: boolean }

function envOf(o: SafetyOptions): Env {
  // CodeWorks' and Claude Code's own folders as configured; the same folder reached another way is caught by aliasLock.
  const own: Array<[string, string]> = [[o.dataDir ?? DATA_DIR, LOCKED.codeworks], [o.stateDir ?? STATE_DIR, LOCKED.codeworks], [o.claudeDir ?? CLAUDE_DIR, LOCKED.claude]]
    .map(([d, why]) => [path.resolve(d), why]);
  return {
    home: path.resolve(o.home ?? HOME), own, uid: o.uid ?? process.getuid?.() ?? -1, mountinfo: o.mountinfo ?? '/proc/self/mountinfo',
    passwd: o.passwd ?? '/etc/passwd', testTmp: o.testTmp ?? process.env.CODEWORKS_TEST_ALLOW_TMP_ROOTS === '1',
  };
}

/** device:inode of every existing absolute locked folder ((c) and (d)), so an alias of one is locked too. */
function lockedIds(env: Env): Map<string, string> {
  return cached(`ids:${JSON.stringify([env.home, env.own])}`, () => {
    const ids = new Map<string, string>();
    const add = (p: string, why: string) => { try { const st = fs.statSync(p); if (st.isDirectory() && !ids.has(`${st.dev}:${st.ino}`)) ids.set(`${st.dev}:${st.ino}`, why); } catch { /* not here */ } };
    for (const [d, why] of env.own) add(d, why);
    for (const d of KEY_FOLDERS) add(d, LOCKED.keys);
    for (const d of BACKUP_FOLDERS) add(d, LOCKED.backups);
    const homeId = (() => { try { const st = fs.statSync(env.home); return `${st.dev}:${st.ino}`; } catch { return ''; } })();
    const others = ['/root', ...(() => { try { return fs.readdirSync('/home').map((n) => path.join('/home', n)); } catch { return []; } })()];
    for (const d of others) {
      if (d === env.home) continue;
      try { const st = fs.statSync(d); if (`${st.dev}:${st.ino}` !== homeId) add(d, LOCKED.user); } catch { /* not here */ }
    }
    return ids;
  });
}

// ---------------------------------------------------------------- where a path really leads

/**
 * Where a path really leads (FolderProbe.walk). Found one folder at a time from "/": each step is first checked against
 * the mount table by its text, and a system folder or a network or add-on drive is never looked at; only then is it
 * looked at, without following it (lstat), and a link is read (readlink) and followed by its text. That is how the
 * kernel's realpath works too (so a link another user owns in a shared folder like /tmp resolves the same way the
 * folder browser lists it), and a hung drive can never stall a request.
 */
export interface Walked {
  /** The real path of as much of the path as could be followed (no links in it). */
  real: string;
  /** The names after `real` that weren't followed: they don't exist (yet), or `error` or `skipped` stopped the walk. */
  rest: string[];
  /** Why the walk stopped early: 'ENOENT' (missing), 'ENOTDIR' (a file on the way), 'ELOOP' (links that loop), 'EACCES' (can't look in), … */
  error?: string;
  /** It leads into a system folder or a network or add-on drive at `real` (never looked at): skippedWhy's reason. */
  skipped?: string;
}

/** One step the walk needs from the disk, and what came back (the sync and async walks share the steps). */
type Look = { op: 'lstat' | 'readlink'; p: string };
type Seen = { st?: fs.Stats; link?: string; code?: string };

// ---------------------------------------------------------------- the checks

/**
 * One request's look at the folders (its stats are kept for the request, so a listing checks the shared parent folders
 * once). Build one per request; the free functions below build one per call.
 */
export class FolderProbe {
  readonly env: Env;
  private stats = new Map<string, fs.Stats | null>();
  private walks = new Map<string, Walked>();
  private homeRealPath: string | undefined;
  constructor(o: SafetyOptions = {}) { this.env = envOf(o); }

  /** stat (following links), remembered for this probe; null when missing or unreadable. */
  stat(p: string): fs.Stats | null {
    if (this.stats.has(p)) return this.stats.get(p)!;
    let st: fs.Stats | null = null;
    try { st = fs.statSync(p); } catch { /* missing */ }
    this.stats.set(p, st);
    return st;
  }
  /** Give the probe a stat it already has (the folder browser stats entries asynchronously). */
  remember(p: string, st: fs.Stats | null) { this.stats.set(p, st); }

  /** The walk's steps over p (absolute, normalized); the drivers below answer each disk look. */
  private *steps(norm: string): Generator<Look, Walked, Seen> {
    let todo = norm.split('/').filter(Boolean);
    let cur = '/';
    const top = this.skippedWhy('/');
    if (top) return { real: '/', rest: todo, skipped: top };
    let links = 0;
    while (todo.length) {
      const name = todo.shift()!;
      if (name === '.') continue;
      if (name === '..') { cur = path.dirname(cur); continue; } // cur has no links in it, so this is its real parent
      const next = cur === '/' ? `/${name}` : `${cur}/${name}`;
      // Checked by its text before anything touches it: a drive that hangs must never be asked anything.
      const skipped = this.skippedWhy(next);
      if (skipped) return { real: next, rest: todo, skipped };
      const seen = yield { op: 'lstat', p: next };
      if (!seen.st) return { real: cur, rest: [name, ...todo], error: seen.code ?? 'ENOENT' };
      if (seen.st.isSymbolicLink()) {
        if (++links > MAX_LINKS) return { real: cur, rest: [name, ...todo], error: 'ELOOP' };
        const to = yield { op: 'readlink', p: next };
        if (to.link === undefined) return { real: cur, rest: [name, ...todo], error: to.code ?? 'EINVAL' };
        if (to.link.startsWith('/')) cur = '/';
        todo = [...to.link.split('/').filter(Boolean), ...todo]; // the link's own folder is `cur`: relative targets start there
        continue;
      }
      if (todo.length && !seen.st.isDirectory()) return { real: next, rest: todo, error: 'ENOTDIR' };
      cur = next;
    }
    return { real: cur, rest: [] };
  }

  /** Where p really leads (see Walked), remembered for this probe. Synchronous: lstat and readlink on local disks only. */
  walk(p: string): Walked {
    const norm = path.resolve(p);
    const hit = this.walks.get(norm);
    if (hit) return hit;
    const g = this.steps(norm);
    let r = g.next();
    while (!r.done) {
      const { op, p: at } = r.value;
      let seen: Seen;
      try { seen = op === 'lstat' ? { st: fs.lstatSync(at) } : { link: fs.readlinkSync(at) }; } catch (e) { seen = { code: (e as NodeJS.ErrnoException).code }; }
      r = g.next(seen);
    }
    this.walks.set(norm, r.value);
    return r.value;
  }
  /** walk, off the main thread (the folder browser's listing). */
  async walkAsync(p: string): Promise<Walked> {
    const norm = path.resolve(p);
    const hit = this.walks.get(norm);
    if (hit) return hit;
    const g = this.steps(norm);
    let r = g.next();
    while (!r.done) {
      const { op, p: at } = r.value;
      let seen: Seen;
      try { seen = op === 'lstat' ? { st: await fs.promises.lstat(at) } : { link: await fs.promises.readlink(at) }; } catch (e) { seen = { code: (e as NodeJS.ErrnoException).code }; }
      r = g.next(seen);
    }
    this.walks.set(norm, r.value);
    return r.value;
  }

  /** p's real path, or null when it doesn't all exist, can't be followed, or leads into a system folder or a drive. */
  realpath(p: string): string | null {
    const w = this.walk(p);
    return w.error || w.skipped || w.rest.length ? null : w.real;
  }
  /** p's real path; for a path that doesn't exist (yet), its nearest existing folder's real path with the rest after it. */
  private realOf(p: string): string {
    const w = this.walk(p);
    return w.rest.length ? path.join(w.real, ...w.rest) : w.real;
  }
  /** The home folder's real path (the home may be configured through a link). */
  private homeReal(): string {
    if (this.homeRealPath === undefined) this.homeRealPath = this.realpath(this.env.home) ?? this.env.home;
    return this.homeRealPath;
  }

  /** The mount holding p (the deepest mount point at or above it). */
  mountOf(p: string): Mount | null {
    let best: Mount | null = null;
    for (const m of mountsOf(this.env.mountinfo)) if (within(p, m.point) && (!best || m.point.length >= best.point.length)) best = m;
    return best;
  }
  /** A note for a folder that is a mount point of its own: a separate drive, or one cleared at restart. */
  mountNote(p: string): string | undefined {
    const mounts = mountsOf(this.env.mountinfo);
    const m = [...mounts].reverse().find((x) => x.point === p);
    if (!m || p === '/' || SKIP_TYPES.has(m.type) || DRIVE_TYPES.has(m.type) || m.type.startsWith('fuse.')) return undefined;
    if (m.type === 'tmpfs') return 'cleared at restart';
    const root = [...mounts].reverse().find((x) => x.point === '/');
    if (root && root.dev === m.dev) return undefined; // another view of the main drive, not a drive of its own
    return 'separate drive, not covered by snapshots';
  }
  ownerName(uid: number): string { return usersOf(this.env.passwd).get(uid) ?? `user ${uid}`; }

  /** (a)-(d) on one path, by its text only. */
  private textLock(p: string): string | null {
    const segs = p.split('/');
    if (segs.some((s) => KEY_SEGMENTS.has(s))) return LOCKED.keys;
    if (segs.includes('.git')) return LOCKED.git;
    const h = this.homeOf(p);
    if (h && h.home !== this.env.home) return LOCKED.user;
    if (h && HOME_KEY_FOLDERS.test(h.rel)) return LOCKED.keys;
    if (KEY_FOLDERS.some((d) => within(p, d))) return LOCKED.keys;
    if (BACKUP_FOLDERS.some((d) => within(p, d))) return LOCKED.backups;
    for (const [d, why] of this.env.own) if (within(p, d)) return why;
    return null;
  }
  /**
   * The home folder holding p (the owner's, /root or any /home/<user>) and p relative to it. The owner's home matches by its
   * configured path or its real one, and is always reported by the configured path (privateLock stats through it).
   */
  private homeOf(p: string): { home: string; rel: string } | null {
    const home = this.env.home;
    for (const h of new Set([home, this.homeReal()])) if (h !== '/' && within(p, h)) return { home, rel: p === h ? '' : p.slice(h.length + 1) };
    const m = /^(\/root|\/home\/[^/]+)(\/.*)?$/.exec(p);
    return m ? { home: m[1], rel: (m[2] ?? '').slice(1) } : null;
  }
  /** (e) p or a folder above it is a private settings folder of the owner's home (no group or other permissions). */
  private privateLock(p: string): string | null {
    const h = this.homeOf(p);
    if (!h || h.home !== this.env.home || !h.rel) return null;
    const parts = h.rel.split('/');
    for (let i = 0; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/');
      if (!(i === 0 ? parts[0].startsWith('.') : SETTINGS_PARENTS.includes(parent))) continue;
      const st = this.stat(path.join(h.home, ...parts.slice(0, i + 1)));
      if (st?.isDirectory() && (st.mode & 0o077) === 0) return LOCKED.private;
    }
    return null;
  }
  /** p or a folder above it is the same folder as a locked one (bind mount, alias). */
  private aliasLock(p: string): string | null {
    const ids = lockedIds(this.env);
    for (const a of chainOf(p).slice(1)) {
      const st = this.stat(a);
      if (!st) break;
      const why = ids.get(`${st.dev}:${st.ino}`);
      if (why) return why;
    }
    return null;
  }

  /**
   * Why this folder is locked (never opened or picked), or null. Checks the path as given and its real path. A path
   * that leads into a system folder or a network or add-on drive gets that reason (skippedWhy's), and nothing in it is
   * looked at: the checks after the walk stat folders, following links, so they only ever see local ones.
   */
  lockedWhy(p: string): string | null {
    const norm = path.resolve(p);
    const lexical = this.textLock(norm);
    if (lexical) return lexical;
    const w = this.walk(norm);
    if (w.skipped) return w.skipped;
    const priv = this.privateLock(norm);
    if (priv) return priv;
    const real = this.realOf(norm);
    if (real !== norm) { const r = this.textLock(real) ?? this.privateLock(real); if (r) return r; }
    return this.aliasLock(real);
  }

  /** Why this folder is never listed, or null. */
  skippedWhy(p: string): string | null {
    const norm = path.resolve(p);
    if (SKIP_TOP.some((d) => within(norm, d)) || norm.split('/').includes('lost+found')) return SKIPPED.system;
    const m = this.mountOf(norm);
    if (m && SKIP_TYPES.has(m.type)) return SKIPPED.system;
    if (m && (DRIVE_TYPES.has(m.type) || m.type.startsWith('fuse.'))) return SKIPPED.drive;
    return null;
  }

  /**
   * Why a session can't be started in this folder as a folder session (null: it can). Claude must be able to work
   * there without sudo: a real folder the owner owns and can write, not shared with other users, on a local disk.
   */
  pickWhy(p: string): string | null {
    const bad = pathProblem(p);
    if (bad) return bad;
    // lockedWhy walks the path, checking every folder on the way against the mount table before it is looked at.
    const locked = this.lockedWhy(p);
    if (locked) return (Object.values(SKIPPED) as string[]).includes(locked) ? NEVER_OPENED : lockedSentence(locked);
    const w = this.walk(p);
    if (w.error || w.rest.length) return "That folder doesn't exist.";
    const real = w.real;
    const st = this.stat(real);
    if (!st?.isDirectory()) return 'That is not a folder.';
    if (real === '/') return 'The whole computer ("/") can\'t be a session folder: pick a folder inside it.';
    if (real === '/home') return "/home holds every user's home folder: pick your own folder inside it.";
    if (st.uid !== this.env.uid) return `${real} belongs to ${this.ownerName(st.uid)}: Claude would need sudo to write the required CLAUDE.md there`;
    try { fs.accessSync(real, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK); } catch {
      return `CodeWorks can't both read and write ${real}, so Claude couldn't work there.`;
    }
    for (const a of chainOf(real)) {
      if (this.env.testTmp && a === '/tmp') continue;
      const s = this.stat(a);
      if (s && (s.mode & 0o002)) return `${a === real ? 'This folder' : a} is shared: every user on this computer can write in it (like /tmp), so it can't be a session folder.`;
    }
    const type = this.mountOf(real)?.type ?? 'unknown';
    if (!LOCAL_TYPES.has(type) && !(this.env.testTmp && type === 'tmpfs' && within(real, '/tmp'))) {
      return `This folder is on a ${type} file system${type === 'tmpfs' ? ' (cleared at restart)' : ''}; session folders must be on this computer's own disks.`;
    }
    return null;
  }
}

/** The sentence the owner sees for a locked folder (403s, pickWhy). */
export const lockedSentence = (why: string) => `This folder is locked: ${why}.`;

export function lockedWhy(p: string, o: SafetyOptions = {}): string | null { return new FolderProbe(o).lockedWhy(p); }
export function skippedWhy(p: string, o: SafetyOptions = {}): string | null { return new FolderProbe(o).skippedWhy(p); }
export function pickWhy(real: string, o: SafetyOptions = {}): string | null { return new FolderProbe(o).pickWhy(real); }
