import dns from 'node:dns/promises';
import net from 'node:net';
import { ownerPossessive } from '../../lib/owner.js';
import { profile } from '../../profile/index.js';

/**
 * Boxes CodeWorks never connects to (the profile's offLimitsHosts): refused here by name, by Tailscale name
 * and by address, and by what a name resolves to. The list is the edition's own; the clean edition's is empty.
 */

const NAMES = profile().offLimitsHosts.names;
const DOMAINS = profile().offLimitsHosts.domains;
const ADDRESSES = profile().offLimitsHosts.addresses;

const norm = (s: string) => s.trim().toLowerCase().replace(/\.$/, '').replace(/^\[(.*)\]$/, '$1');

/** Every way an IP can reach a refused address: the address itself, and IPv6 forms that carry an IPv4 address inside
 *  (mapped ::ffff:a.b.c.d and its hex spelling, the old compatible ::a.b.c.d, NAT64 64:ff9b::a.b.c.d), which ssh on
 *  Linux sends over IPv4 to that same machine. */
const BLOCK = new net.BlockList();
for (const a of ADDRESSES) {
  BLOCK.addAddress(a, 'ipv4');
  for (const prefix of ['::ffff:', '::', '64:ff9b::']) BLOCK.addAddress(prefix + a, 'ipv6');
}
/** Tailscale's IPv6 range: the off-limits server has an address there that isn't written down on this box, so no box
 *  is reached by a Tailscale IPv6 address (its 100.x IPv4 address works for any other box). Only where the profile names
 *  off-limits hosts: an edition without any (the clean one) has no such server to keep away from. */
export const BLOCKS_TAILSCALE_V6 = NAMES.length + DOMAINS.length + ADDRESSES.length > 0;
if (BLOCKS_TAILSCALE_V6) BLOCK.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

/** True when this IP (v4 or v6, in any spelling) is, or carries, a refused address. Not an IP: false. */
export function isOffLimitsIp(ip: string): boolean {
  const t = norm(ip).replace(/%.*$/, ''); // a zone (fe80::1%eth0) doesn't change the machine
  const fam = net.isIP(t);
  if (!fam) return false;
  try { return BLOCK.check(t, fam === 6 ? 'ipv6' : 'ipv4'); } catch { return true; }
}

/** True when this text names the off-limits server (a name, its Tailscale name, or its address). */
export function namesOffLimits(text: string): boolean {
  const t = norm(text);
  if (!t) return false;
  if (ADDRESSES.includes(t) || isOffLimitsIp(t)) return true;
  if (DOMAINS.some((d) => t === d || t.endsWith('.' + d))) return true;
  // Any label of a host name, or the name anywhere in free text (a label, a user@host, an ssh alias).
  return NAMES.some((n) => t === n || t.split(/[^a-z0-9-]+/).includes(n) || t.includes(n));
}

/**
 * True when connecting to this address could reach the off-limits server: it names it, or it resolves to its address.
 * A name that does not resolve is not refused here (the connection fails on its own).
 */
export async function isOffLimitsAddress(address: string, lookup: (h: string) => Promise<string[]> = defaultLookup): Promise<boolean> {
  if (namesOffLimits(address)) return true;
  if (net.isIP(norm(address).replace(/%.*$/, ''))) return false; // an IP was fully checked above
  try { return (await lookup(norm(address))).some((a) => isOffLimitsIp(a)); } catch { return false; }
}

async function defaultLookup(host: string): Promise<string[]> {
  return (await dns.lookup(host, { all: true })).map((r) => r.address);
}

/** The refusal shown in Settings, without naming the server. */
export const offLimitsMessage = (): string => profile().offLimitsHosts.message ?? `CodeWorks never connects to that box: it is on ${ownerPossessive()} list of boxes kept out of CodeWorks.`;
