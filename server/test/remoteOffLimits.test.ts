import { describe, expect, it, vi } from 'vitest';
import { isOffLimitsAddress, namesOffLimits, offLimitsMessage } from '../src/services/remote/offLimits.js';
import { IN_CLEAN_SOURCE } from './edition.js';
import { profile } from '../src/profile/index.js';

// The owner's own off-limits server (the home profile's list, read at run time); the clean profile names none.
const OFF = profile().offLimitsHosts;
const NAME = OFF.names[0] ?? 'none', DOMAIN = OFF.domains[0] ?? 'none.example', ADDR = OFF.addresses[0] ?? '0.0.0.0';
const [o1, o2, o3, o4] = ADDR.split('.').map(Number);
const HEX = `${((o1 << 8) | o2).toString(16)}:${((o3 << 8) | o4).toString(16)}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
describe.skipIf(IN_CLEAN_SOURCE)('the box list refuses the off-limits production server', () => {
  it('by its name, its Tailscale name and its address, in any case', () => {
    for (const t of [NAME, NAME.toUpperCase(), DOMAIN, `${cap(DOMAIN)}.`, ADDR, ` ${ADDR} `, `sam@${NAME}`, `x.${DOMAIN}`]) {
      expect(namesOffLimits(t), t).toBe(true);
    }
  });
  it('by its address written in any IPv6 form that carries it, and by any Tailscale IPv6 address', () => {
    for (const t of [`::ffff:${ADDR}`, `::FFFF:${HEX}`, `0:0:0:0:0:ffff:${ADDR}`, `[::ffff:${ADDR}]`, `::${ADDR}`, `64:ff9b::${ADDR}`, 'fd7a:115c:a1e0::1', 'fd7a:115c:a1e0:0000:0000:0000:0000:0003']) {
      expect(namesOffLimits(t), t).toBe(true);
    }
    for (const t of ['::ffff:192.168.200.102', '::1', 'fe80::1%eth0', '2001:db8::1']) expect(namesOffLimits(t), t).toBe(false);
  });
  it('refuses a name that resolves to an IPv6 form of its address', async () => {
    expect(await isOffLimitsAddress('alias6', async () => [`::ffff:${ADDR}`])).toBe(true);
    expect(await isOffLimitsAddress('alias-ts6', async () => ['fd7a:115c:a1e0::4'])).toBe(true);
  });
  it('lets other boxes through', () => {
    const next = `${o1}.${o2}.${o3}.${(o4 + 1) % 256}`;
    for (const t of ['192.168.202.101', 'lamp2', 'lamp2.local', 'localhost', '127.0.0.1', next, `otherbox.${DOMAIN.split('.').slice(1).join('.')}`]) {
      expect(namesOffLimits(t), t).toBe(false);
    }
  });
  it('refuses a name that resolves to its address', async () => {
    expect(await isOffLimitsAddress('innocent-alias', async () => ['192.168.202.102', ADDR])).toBe(true);
    expect(await isOffLimitsAddress('lamp2', async () => ['192.168.200.102'])).toBe(false);
  });
  it('does not refuse a name that does not resolve, and never looks up a plain address', async () => {
    expect(await isOffLimitsAddress('nowhere', async () => { throw new Error('ENOTFOUND'); })).toBe(false);
    let asked = false;
    expect(await isOffLimitsAddress('192.168.200.102', async () => { asked = true; return []; })).toBe(false);
    expect(asked).toBe(false);
  });
  it('its message does not name the server', () => {
    expect(namesOffLimits(offLimitsMessage())).toBe(false);
  });
});

// clean-optional-features review: the Tailscale IPv6 block is there because of the home profile's off-limits server. An
// edition whose profile names no off-limits host (the clean one) reaches a box by its Tailscale IPv6 address like any other.
describe('the Tailscale IPv6 block follows the profile', () => {
  it.skipIf(IN_CLEAN_SOURCE)('is on with off-limits hosts (home), and off without any (clean)', async () => {
    const home = await import('../src/services/remote/offLimits.js');
    expect(home.BLOCKS_TAILSCALE_V6).toBe(true);
    const was = process.env.CODEWORKS_EDITION;
    process.env.CODEWORKS_EDITION = 'clean';
    vi.resetModules();
    try {
      const clean = await import('../src/services/remote/offLimits.js');
      expect(clean.BLOCKS_TAILSCALE_V6).toBe(false);
      for (const t of ['fd7a:115c:a1e0::1', 'fd7a:115c:a1e0::5']) expect(clean.namesOffLimits(t), t).toBe(false);
      expect(await clean.isOffLimitsAddress('box-ts6', async () => ['fd7a:115c:a1e0::4'])).toBe(false);
    } finally {
      if (was === undefined) delete process.env.CODEWORKS_EDITION; else process.env.CODEWORKS_EDITION = was;
      vi.resetModules();
    }
  });
});
