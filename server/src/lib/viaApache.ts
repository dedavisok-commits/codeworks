import fs from 'node:fs';

/**
 * Did this request come through Apache? One shared helper for every route that acts on a person's say-so (the Done gate's
 * approve, accept and turn-off; others can use it later).
 *
 * Why not a header: the sessions on this box run as the same user as CodeWorks and can read its data folder (the proxy secret
 * Apache stamps relayed requests with, the login ids and their CSRF tokens in the database), and any program can put an
 * X-Forwarded-For on its own request. So the check is on the connection itself: the other end of a loopback connection is a
 * socket in /proc/net/tcp (tcp6) with the uid that owns it. Apache's workers run as www-data; a session's programs run as the
 * user CodeWorks runs as. A call whose other end can't be found, or isn't www-data's, is not Apache's.
 *
 * What it does not stop: a session that can use sudo, or run code as www-data (for example a PHP page in a site Apache serves from a folder it can write), can get past it: it then reaches this server as www-data with the stamp, login and token it can read from
 * CodeWorks' data folder. It closes the way a session can act as the person with only what its own user's programs can do.
 * (Follow-up: keep only a sha256 of the proxy secret on CodeWorks' side, the secret itself only in the root-only Apache include,
 * so neither a session nor www-data can produce the stamp.)
 */

export const APACHE_USER = 'www-data';

/** The uid of a user, from /etc/passwd's text (looked up by name, never assumed). Null when there is no such user. */
export function uidOfUser(name: string, passwd: string): number | null {
  for (const line of passwd.split('\n')) {
    const f = line.split(':');
    if (f[0] === name && /^\d+$/.test(f[2] ?? '')) return Number(f[2]);
  }
  return null;
}

let apacheUid: number | null = null;
/** Apache's uid on this server (www-data's); null when /etc/passwd can't be read or has none. Only a found uid is remembered, never a failure. */
export function apacheUidNow(passwdFile = '/etc/passwd'): number | null {
  if (passwdFile !== '/etc/passwd') { try { return uidOfUser(APACHE_USER, fs.readFileSync(passwdFile, 'utf8')); } catch { return null; } }
  if (apacheUid === null) { try { apacheUid = uidOfUser(APACHE_USER, fs.readFileSync(passwdFile, 'utf8')); } catch { /* asked again next time */ } }
  return apacheUid;
}

/** The pieces of a request this looks at: its connection's ports and peer address. */
export interface ViaReq { socket: { remoteAddress?: string; remotePort?: number; localPort?: number } }

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * The row of the socket whose local port is `port` and whose remote port is `peerOf` (the caller's end of a connection to this
 * server), from /proc/net/tcp and tcp6's text: its inode and the uid that owns it (column 7). Null when there is none, or more
 * than one (or the rows disagree).
 */
export function socketRow(tables: string[], port: number, peerOf: number): { inode: string; uid: number } | null {
  const found = new Map<string, number>();
  for (const t of tables) {
    for (const line of t.split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 10) continue;
      const lp = parseInt(f[1].split(':').pop() ?? '', 16);
      const rp = parseInt(f[2].split(':').pop() ?? '', 16);
      if (lp === port && rp === peerOf && f[9] !== '0' && /^\d+$/.test(f[9]) && /^\d+$/.test(f[7])) found.set(f[9], Number(f[7]));
    }
  }
  return found.size === 1 ? { inode: [...found.keys()][0], uid: [...found.values()][0] } : null;
}

/** The row (inode and owner uid) of the socket at the other end of a loopback connection to this server, from /proc/net. */
export function peerRowFromProc(req: ViaReq, proc = '/proc'): { inode: string; uid: number } | null {
  const { remoteAddress, remotePort, localPort } = req.socket ?? {};
  if (!remoteAddress || !LOOPBACK.has(remoteAddress) || !remotePort || !localPort) return null;
  const tables: string[] = [];
  for (const t of ['tcp', 'tcp6']) { try { tables.push(fs.readFileSync(`${proc}/net/${t}`, 'utf8')); } catch { /* none */ } }
  return socketRow(tables, remotePort, localPort);
}

/**
 * True when the other end of this connection is owned by Apache's user. Fails closed: a connection it can't find in /proc/net,
 * no www-data user, or any other owner is false. `opts` is for tests.
 */
let override: ((req: ViaReq) => boolean) | null = null;
/** Tests only: say which requests count as Apache's (null puts the real check back). Gives back the one it replaced. */
export function setViaApacheForTests(f: ((req: ViaReq) => boolean) | null): ((req: ViaReq) => boolean) | null { const was = override; override = f; return was; }

export function cameViaApache(req: ViaReq, opts: { proc?: string; passwd?: string; user?: string } = {}): boolean {
  if (override) return override(req);
  try {
    // `user`: another account Apache runs as (a test copy's scratch Apache, lib/door.ts doorTestEnv); looked up by name.
    const apache = opts.user && opts.user !== APACHE_USER ? uidOfUser(opts.user, fs.readFileSync(opts.passwd ?? '/etc/passwd', 'utf8')) : apacheUidNow(opts.passwd);
    if (apache === null) return false;
    return peerRowFromProc(req, opts.proc)?.uid === apache;
  } catch { return false; }
}
