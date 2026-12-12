import dns from 'node:dns';
import net from 'node:net';
import { isCodeWorksAddress } from '../../services/browser.js';

/**
 * Which addresses Watch my site may ask. Only http and https, no user name or password in the address, never a
 * CodeWorks port on any host, never the link-local range (the cloud metadata address lives there). The link-local rule is checked again on the address the connection really uses (checkedLookup), so a name
 * that resolves there a moment later is refused too.
 */
export const MAX_URL = 500;

/**
 * An IPv4 address written inside IPv6 as the IPv4 address: ::ffff:a.b.c.d (mapped), ::a.b.c.d (the old compatible form) and
 * 64:ff9b::a.b.c.d (the NAT64 range), in hex or dotted form; else the text as it was. So the rules for IPv4 hold for them too.
 */
export function plainAddress(addr: string): string {
  const a = addr.toLowerCase();
  const hex = /^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
  if (hex) { const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16); return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`; }
  const dotted = /^(?:::ffff:|::|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  return dotted ? dotted[1] : a;
}

export function isLinkLocal(addr: string): boolean {
  const a = plainAddress(addr);
  if (net.isIPv4(a)) { const [x, y] = a.split('.').map(Number); return x === 169 && y === 254; }
  if (net.isIPv6(a)) return /^fe[89ab][0-9a-f]:/.test(a);
  return false;
}
/** Not a place to ask: unspecified (0.0.0.0, ::), multicast, broadcast. */
export function isUnaskable(addr: string): boolean {
  const a = plainAddress(addr);
  if (net.isIPv4(a)) { const x = Number(a.split('.')[0]); return x === 0 || x >= 224; }
  if (net.isIPv6(a)) return a === '::' || a.startsWith('ff');
  return false;
}

/** Why this address can't be watched, in plain words, or null (and the parsed URL). */
export function addressProblem(raw: unknown): { problem: string } | { url: URL } {
  if (typeof raw !== 'string' || !raw.trim()) return { problem: 'Give the web address to watch, like https://example.com/.' };
  const s = raw.trim();
  if (s.length > MAX_URL) return { problem: `That address is longer than ${MAX_URL} characters.` };
  let u: URL;
  try { u = new URL(s); } catch { return { problem: "That isn't a web address. Write it in full, like https://example.com/." }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { problem: 'Only http and https addresses can be watched.' };
  if (u.username || u.password) return { problem: 'Leave the user name and password out of the address: sites are asked with no login.' };
  if (!u.hostname) return { problem: "That address has no host." };
  if (isCodeWorksAddress(u)) return { problem: "CodeWorks's own ports can't be watched from here." };
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isLinkLocal(host) || isUnaskable(host)) return { problem: "That address isn't one a site can be on (link-local, unspecified or multicast)." };
  return { url: u };
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;
/** A `lookup` for http.request that refuses link-local and unaskable results, so the check is on the address connected to. */
export function checkedLookup(hostname: string, options: dns.LookupOptions, cb: LookupCb): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err, '', 4);
    const ok = (addrs as dns.LookupAddress[]).filter((a) => !isLinkLocal(a.address) && !isUnaskable(a.address));
    if (!ok.length) return cb(Object.assign(new Error('That name resolves only to addresses that cannot be watched.'), { code: 'ECW_BLOCKED' }) as NodeJS.ErrnoException, '', 4);
    if (options.all) return cb(null, ok);
    return cb(null, ok[0].address, ok[0].family);
  });
}
