import dns from 'node:dns';
import net from 'node:net';

/**
 * Where a request may go. The runner makes the server call out, so ONE judge decides about every address: `judge(ip, host,
 * port, policy)` is used for the address in the request (checkUrl, which resolves names), for every redirect hop (the same), and for the
 * address a name really resolves to when the connection is made (guardedLookup, given the URL's port), so a name that changes between
 * the check and the connection meets the same port rules, private rule and the rest.
 *
 * What the judge refuses: link-local, unspecified, multicast, reserved, test and transition ranges (the cloud metadata address
 * included, whichever way it is written); CodeWorks' own ports, test-copy ports (7900-7909) and service ports (SSH, mail, databases,
 * adb, the assistant's gateway) on every host; on this machine (loopback and the machine's own LAN and Tailscale addresses alike) every
 * port below 1024, every port Apache listens on (its sites are for the Browser window; this client is for dev servers and outside
 * APIs), and every other port that is not a dev or preview server CodeWorks recognises as this project's (fail shut: an unknown
 * program listening here is never called); and a
 * private network address that is not one of the servers CodeWorks lists as ours (never on a clean server).
 */

export type Kind = 'loopback' | 'private' | 'public' | 'refused';

export interface Policy {
  /** Is this resolved address one of this machine's own (loopback, LAN, Tailscale)? */
  isOwnAddress(ip: string): boolean;
  /** Is this resolved address one of a listed our-server's addresses? Never true on a clean server. */
  isOurServerAddress(ip: string): Promise<boolean>;
  /** The ports Apache listens on here, 80 and 443 included: refused on this machine's own addresses. `ok` false: Apache's configuration could not be read in full, so only a dev server of a project is allowed on an own address. */
  apacheInfo(): { ports: number[]; ok: boolean };
  /** Is a web server of this project (a dev or preview server CodeWorks recognises, run from inside the project) listening on this port of this machine? */
  isDevServer(port: number): Promise<boolean>;
}

const v4 = (ip: string): number[] | null => {
  const p = ip.split('.');
  if (p.length !== 4 || p.some((x) => !/^\d{1,3}$/.test(x))) return null;
  const n = p.map(Number);
  return n.every((x) => x <= 255) ? n : null;
};

/** Sixteen bytes of an IPv6 address (any written form, an IPv4 tail included), or null. */
export function bytes6(ipIn: string): number[] | null {
  let ip = ipIn.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!net.isIPv6(ip)) return null;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (tail) {
    const q = v4(tail[1]);
    if (!q) return null;
    ip = ip.slice(0, ip.length - tail[1].length) + ((q[0] << 8) | q[1]).toString(16) + ':' + ((q[2] << 8) | q[3]).toString(16);
  }
  const [head, rest] = ip.split('::');
  const a = head ? head.split(':') : [];
  const b = rest === undefined ? [] : rest ? rest.split(':') : [];
  const groups = rest === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) { const n = parseInt(g || '0', 16); if (!Number.isFinite(n) || n < 0 || n > 0xffff) return null; out.push(n >> 8, n & 255); }
  return out;
}

const kind4 = (a: number[]): Kind => {
  const [x, y] = a;
  if (x === 127) return 'loopback';
  if (x === 0 || x >= 224) return 'refused'; // unspecified (0.0.0.0/8), multicast, reserved, broadcast
  if (x === 169 && y === 254) return 'refused'; // link-local: the cloud metadata address
  if (x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127)) return 'private';
  if ((x === 192 && y === 0 && a[2] === 0) || (x === 192 && y === 0 && a[2] === 2) || (x === 198 && (y === 18 || y === 19 || y === 51)) || (x === 203 && y === 0 && a[2] === 113) || (x === 192 && y === 88 && a[2] === 99)) return 'refused'; // test, benchmark and relay ranges
  return 'public';
};

/** What kind of address this is. IPv4 written inside IPv6 is judged as the IPv4 address; transition and site-local IPv6 forms are refused. */
export function classify(ipIn: string): Kind {
  const ip = ipIn.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const a = v4(ip);
  if (a) return kind4(a);
  const b = bytes6(ip);
  if (!b) return 'refused';
  const zeros = (n: number) => b.slice(0, n).every((x) => x === 0);
  if (zeros(10) && b[10] === 0xff && b[11] === 0xff) return kind4(b.slice(12)); // ::ffff:0:0/96, mapped IPv4
  if (zeros(15) && b[15] === 1) return 'loopback'; // ::1
  if (zeros(12)) return 'refused'; // ::/96 (and ::), compatible IPv4
  if (b[0] === 0x20 && b[1] === 0x02) return 'refused'; // 2002::/16, 6to4
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return 'refused'; // 2001::/32, Teredo
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return 'refused'; // 2001:db8::/32, documentation
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return 'refused'; // 64:ff9b::/96, NAT64
  if (b[0] === 0x01 && b[1] === 0x00 && b.slice(2, 8).every((x) => x === 0)) return 'refused'; // 100::/64, discard
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return 'refused'; // fe80::/10, link-local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return 'refused'; // fec0::/10, site-local
  if ((b[0] & 0xfe) === 0xfc) return 'private'; // fc00::/7, unique local
  if (b[0] === 0xff) return 'refused'; // multicast
  return 'public';
}

/**
 * Ports no request goes to on any host: services that are not web APIs. SSH; mail (SMTP, submission, POP3, IMAP, plain and TLS); the
 * usual databases and caches that speak their own protocol (SQL Server, Oracle, MySQL and its X protocol, Postgres, Redis, Cassandra,
 * memcached, CockroachDB, MongoDB); adb; the assistant's gateway. Databases that answer over HTTP (CouchDB, Elasticsearch) are web APIs.
 */
const SERVICE_PORTS = new Set([22, 25, 110, 143, 465, 587, 993, 995, 2525, 1433, 1521, 3306, 33060, 5432, 6379, 9042, 11211, 26257, 27017, 27018, 27019, 5037, 18789]);
export const codeWorksPort = (p: number): boolean => (p >= 7600 && p <= 7699) || p === 7443 || p === 7444 || p === 743 || p === 744;
export const testCopyPort = (p: number): boolean => p >= 7900 && p <= 7909;

export interface Verdict { error: string | null; here: boolean; own: boolean; /** The addresses the host resolved to (checkUrl), for the confirmation to show. */ addrs?: string[] }

/** The one judge: may a request go to this address (as a name `host` resolved to it) on this port? */
export async function judge(ip: string, host: string, port: number, p: Policy): Promise<Verdict> {
  const no = (error: string): Verdict => ({ error, here: false, own: false });
  if (codeWorksPort(port)) return no('That address is CodeWorks itself; requests are never sent to it.');
  if (testCopyPort(port)) return no(`Port ${port} belongs to a test copy of CodeWorks; requests are never sent to it.`);
  if (SERVICE_PORTS.has(port)) return no(`Port ${port} is a service (SSH, mail, database, adb or the assistant's gateway), not a web API.`);
  const k = classify(ip);
  if (k === 'refused') return no(`${host} points at an address requests are never sent to (link-local, reserved, unspecified or a transition form).`);
  const own = k === 'loopback' || p.isOwnAddress(ip);
  if (own) {
    if (port < 1024) return no(`Port ${port} on this machine is below 1024, a system service rather than a dev server.`);
    const ap = p.apacheInfo();
    if (ap.ports.includes(port)) return no(`Port ${port} on this machine is one an Apache site listens on. Open Apache sites in the Browser window; this client is for dev servers and outside APIs.`);
    if (!(await p.isDevServer(port))) return no(`Port ${port} on this machine is not a dev or preview server CodeWorks recognises as this project's, so it is not called (only this project's own servers are; start it from the project, or check the Preview window lists it).${ap.ok ? '' : " (Apache's configuration could not be read in full either.)"}`);
    return { error: null, here: true, own: true };
  }
  if (k === 'private') {
    if (!(await p.isOurServerAddress(ip))) return no(`${host} is on a private network, which this server doesn't call. Only servers on this machine, one of ours, or a public API can be called.`);
    return { error: null, here: true, own: false };
  }
  return { error: null, here: await p.isOurServerAddress(ip), own: false };
}

/** Why this address may not be called, or null. Names are resolved here and every address they resolve to is judged (strictly: one refused address refuses the name). `own` says it is this machine. */
export async function checkUrl(u: URL, p: Policy): Promise<Verdict> {
  const no = (error: string): Verdict => ({ error, here: false, own: false });
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return no('Only http and https addresses can be called.');
  if (u.username || u.password) return no('Addresses with a user name or password in them are not allowed: put the login in a header with a {{NAME}} value.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || host.length > 253) return no('The address has no host.');
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  let addrs: string[];
  if (net.isIP(host)) addrs = [host];
  else {
    try { addrs = (await dns.promises.lookup(host, { all: true, verbatim: true })).map((x) => x.address); } catch { return no(`Couldn't find ${host} (the name does not resolve).`); }
    if (!addrs.length) return no(`Couldn't find ${host}.`);
  }
  let here = false, own = false;
  for (const a of addrs) {
    const v = await judge(a, host, port, p);
    if (v.error) return v;
    here = here || v.here;
    own = own || v.own;
  }
  return { error: null, here, own, addrs };
}

/** A `lookup` for http.request that judges the address the name really resolves to, with the URL's port, at connection time. */
export function guardedLookup(p: Policy, port: number, mustBeOwn = false) {
  return (hostname: string, options: dns.LookupOptions, cb: (err: Error | null, address: string | dns.LookupAddress[], family?: number) => void): void => {
    dns.lookup(hostname, { all: true, verbatim: true }, (err, list) => {
      if (err) return cb(err, '', 0);
      void (async () => {
        for (const a of list) {
          const v = await judge(a.address, hostname, port, p);
          if (v.error) return cb(new Error(`The name resolves to an address requests are never sent to: ${v.error}`), '', 0);
          // The check said this name is on this machine (so a dev server's rules were applied): it must still be when the connection is made.
          if (mustBeOwn && !v.own) return cb(new Error('The name now resolves to an address that is not this machine, which is not what was checked; requests are never sent to it.'), '', 0);
        }
        if (!list.length) return cb(new Error('The name does not resolve.'), '', 0);
        if (options.all) cb(null, list);
        else cb(null, list[0].address, list[0].family);
      })().catch((e: Error) => cb(e, '', 0));
    });
  };
}
