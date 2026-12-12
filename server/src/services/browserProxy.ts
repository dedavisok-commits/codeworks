import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';

/**
 * The server-side browser's only way out: Chromium is launched with this as its proxy (loopback included), so every
 * connection it makes passes here, including redirects, popups, WebSockets and service workers, which a Playwright
 * route() never sees. CodeWorks's own ports are refused whatever the host is called, so neither a redirect nor DNS
 * rebinding can reach CodeWorks from a web page. The caller may name other places to refuse (`refuse`, asked with the host
 * name; CodeWorks' own browser names none since 2026-10-27: every project can use every part of CodeWorks), refused the same
 * way, so a redirect cannot reach them either: a Playwright route() is not asked about the hops of a redirect. A name is not trusted to stay what it looks like: the proxy looks every host up itself, refuses it when any
 * address it has is one the caller refuses (`refuseAddress`, asked with the addresses; a name that points at
 * a refused address gets no further than the number does), and connects to the addresses it checked, so the name can't
 * point somewhere else a moment later. A site on THIS machine carries no name of its own (localhost with a port, the box's
 * own LAN or Tailscale address, the default HTTPS site), so `refuseTarget` is asked with the host, the port and the checked
 * addresses and decides from which Apache site answers that port. Listens on 127.0.0.1 only.
 */

/** CodeWorks' own ports: its app and preview (7600-7699), its home door (7443, 7444) and a standalone server's door on
 *  Apache's side (743, 744, lib/door.ts). The server's own browser never opens them. */
export const blockedPort = (p: number) => (p >= 7600 && p <= 7699) || p === 7443 || p === 7444 || p === 743 || p === 744;

/** "host:port" (CONNECT) → { host, port }; IPv6 in brackets. */
export function parseAuthority(a: string): { host: string; port: number } | null {
  const m = /^\[([^\]]+)\]:(\d{1,5})$/.exec(a) ?? /^([^:\s/]+):(\d{1,5})$/.exec(a);
  if (!m) return null;
  const port = Number(m[2]);
  return port > 0 && port < 65536 ? { host: m[1], port } : null;
}

/** An address in one canonical form (lower case, IPv6 compressed, an IPv4 address inside IPv6, mapped or compatible, written as IPv4), so two spellings of one address compare equal. */
export function normalizeIp(ip: string): string {
  const bare = ip.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const kind = net.isIP(bare);
  if (kind === 4) return bare;
  if (kind !== 6) return bare;
  let canon = bare;
  try { canon = new URL(`http://[${bare}]/`).hostname.slice(1, -1); } catch { /* keep as written */ }
  const dotted = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(canon);
  if (dotted) return dotted[1];
  // IPv4-mapped (:ffff:7f00:1) and the old IPv4-compatible form (:7f00:1) both stand for the IPv4 address in their last 32 bits.
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canon);
  if (hex) { const a = parseInt(hex[1], 16), b = parseInt(hex[2], 16); return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`; }
  return canon;
}

type Resolved = dns.LookupAddress[];
const bareHost = (h: string) => h.replace(/^\[|\]$/g, '');
/** Every address a host stands for (a number stands for itself). */
async function resolveHost(host: string): Promise<Resolved> {
  const bare = bareHost(host);
  const kind = net.isIP(bare);
  if (kind) return [{ address: bare, family: kind }];
  return dns.promises.lookup(bare, { all: true, verbatim: true });
}
/** A lookup for net.connect / http.request that answers with the addresses already checked, whatever the name is asked for again. */
const pinned = (addrs: Resolved) => ((_host: string, o: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
  if (o && o.all) cb(null, addrs); else cb(null, addrs[0].address, addrs[0].family);
}) as unknown as net.TcpNetConnectOpts['lookup'];

const HOP = ['proxy-connection', 'proxy-authorization', 'connection', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

/** One connection the Browser window's proxy decided on: host and port only (a path or query can hold a key). */
export interface ProxyConnection { host: string; port: number; outcome: 'reached' | 'refused' | 'failed'; at: number }
const connectionListeners = new Set<(c: ProxyConnection) => void>();
/**
 * Hear every connection the proxy decides on (reached, refused by CodeWorks, or unreachable). For the Outbound ledger
 *; returns the function that stops listening. A listener that throws is ignored: the proxy never waits on one.
 */
export function onProxyConnection(fn: (c: ProxyConnection) => void): () => void {
  connectionListeners.add(fn);
  return () => { connectionListeners.delete(fn); };
}
function tell(host: string, port: number, outcome: ProxyConnection['outcome']): void {
  if (!connectionListeners.size) return;
  // A user@ part before the host (user:password@host) is a login, never passed on.
  const at = host.lastIndexOf('@');
  const bare = (at >= 0 ? host.slice(at + 1) : host).replace(/^\[|\]$/g, '').toLowerCase().slice(0, 253);
  if (!bare || bare.includes('@')) return;
  const c: ProxyConnection = { host: bare, port, outcome, at: Date.now() };
  for (const fn of connectionListeners) { try { fn(c); } catch { /* a listener never stops the proxy */ } }
}
/** host:port (or [v6]:port, or a bare host) as host and port, for telling listeners about a refusal. */
function splitTarget(target: string, fallbackPort: number): { host: string; port: number } {
  const a = parseAuthority(target);
  if (a) return a;
  return { host: target, port: fallbackPort };
}

export async function startBrowserProxy(
  onBlocked?: (target: string) => void,
  refuse: (host: string) => boolean = () => false,
  refuseAddress: (addresses: string[]) => boolean | Promise<boolean> = () => false,
  refuseTarget: (host: string, port: number, addresses: string[]) => boolean | Promise<boolean> = () => false,
): Promise<{ url: string; close: () => void }> {
  const deny = (target: string, port = 443) => { onBlocked?.(target); const t = splitTarget(target, port); tell(t.host, t.port, 'refused'); };
  /** The host's addresses when none of them is refused; null when one is (already denied) or the host doesn't resolve. */
  const checked = async (host: string, port: number, target: string): Promise<{ addrs: Resolved } | { refused: boolean }> => {
    let addrs: Resolved;
    try { addrs = await resolveHost(host); } catch { return { refused: false }; }
    if (!addrs.length) return { refused: false };
    const ips = addrs.map((a) => a.address);
    if (await refuseAddress(ips)) { deny(target, port); return { refused: true }; }
    // If the check itself fails, the request is refused: an unanswered question is never a yes.
    if (await (async () => refuseTarget(bareHost(host), port, ips))().catch(() => true)) { deny(target, port); return { refused: true }; }
    return { addrs };
  };
  const server = http.createServer((req, res) => {
    // Plain http:// requests arrive in absolute form: GET http://host:port/path
    let u: URL;
    try { u = new URL(req.url ?? ''); } catch { res.writeHead(400).end(); return; }
    if (u.protocol !== 'http:') { res.writeHead(400).end(); return; }
    const port = Number(u.port || 80);
    if (blockedPort(port)) { deny(u.host, port); res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Blocked by CodeWorks</title><body style="font:16px system-ui;padding:24px">Blocked by CodeWorks: this port belongs to CodeWorks itself, so its own browser may not open it.</body>'); return; }
    if (refuse(u.hostname.replace(/^\[|\]$/g, ''))) { deny(u.host, port); res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Blocked by CodeWorks</title><body style="font:16px system-ui;padding:24px">Blocked by CodeWorks: this address is off limits to its browser.</body>'); return; }
    const headers = { ...req.headers };
    for (const h of HOP) delete headers[h];
    req.pause();
    void checked(u.hostname, port, u.host).then((c) => {
      if (!('addrs' in c)) {
        if (!c.refused) tell(u.hostname, port, 'failed');
        if (c.refused) res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Blocked by CodeWorks</title><body style="font:16px system-ui;padding:24px">Blocked by CodeWorks: this address is off limits to its browser.</body>');
        else res.writeHead(502).end();
        return;
      }
      const up = http.request({ host: bareHost(u.hostname), port, method: req.method, path: u.pathname + u.search, headers, setHost: false, lookup: pinned(c.addrs) as http.RequestOptions['lookup'] }, (r) => {
        tell(u.hostname, port, 'reached');
        const out = { ...r.headers };
        for (const h of HOP) delete out[h];
        res.writeHead(r.statusCode ?? 502, out);
        r.pipe(res);
      });
      up.on('error', () => { if (!res.headersSent) { tell(u.hostname, port, 'failed'); res.writeHead(502).end(); } else res.destroy(); });
      req.pipe(up);
    });
  });
  // https:// and ws(s):// go through CONNECT tunnels.
  server.on('connect', (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    client.on('error', () => client.destroy());
    const t = parseAuthority(req.url ?? '');
    if (!t) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    if (blockedPort(t.port) || refuse(t.host)) { deny(req.url ?? '', t.port); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    client.pause();
    void checked(t.host, t.port, req.url ?? '').then((c) => {
      if (!('addrs' in c)) { if (!c.refused) tell(t.host, t.port, 'failed'); client.end(c.refused ? 'HTTP/1.1 403 Forbidden\r\n\r\n' : 'HTTP/1.1 502 Bad Gateway\r\n\r\n'); return; }
      let opened = false;
      const up = net.connect({ port: t.port, host: bareHost(t.host), lookup: pinned(c.addrs) }, () => {
        opened = true;
        tell(t.host, t.port, 'reached');
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) up.write(head);
        up.pipe(client); client.pipe(up);
      });
      up.on('error', () => { if (!opened) tell(t.host, t.port, 'failed'); try { client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch { /* gone */ } });
      client.on('close', () => up.destroy());
    });
  });
  // A plain ws:// upgrade sent to the proxy directly (Chromium normally tunnels it with CONNECT).
  server.on('upgrade', (req: http.IncomingMessage, client: net.Socket) => {
    try { const u = new URL(req.url ?? ''); if (blockedPort(Number(u.port || 80)) || refuse(u.hostname.replace(/^\[|\]$/g, ''))) { deny(u.host, Number(u.port || 80)); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; } } catch { /* fall through */ }
    client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });
  server.on('clientError', (_e, s) => { try { s.destroy(); } catch { /* gone */ } });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}
