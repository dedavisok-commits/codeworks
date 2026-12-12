import { describe, it, expect } from 'vitest';
import { ingestAllowed } from '../src/routes/hooks.js';
import { HOOK_TOKEN } from '../src/config.js';

const req = (addr: string, headers: Record<string, unknown>) => ({ socket: { remoteAddress: addr }, headers });

describe('ingestAllowed', () => {
  it('accepts local socket with the bearer token', () => {
    expect(ingestAllowed(req('127.0.0.1', { authorization: `Bearer ${HOOK_TOKEN}` }))).toBe(true);
  });
  it('rejects bad token, remote socket, and anything relayed by the reverse proxy', () => {
    expect(ingestAllowed(req('127.0.0.1', { authorization: 'Bearer nope' }))).toBe(false);
    expect(ingestAllowed(req('192.168.200.105', { authorization: `Bearer ${HOOK_TOKEN}` }))).toBe(false);
    expect(ingestAllowed(req('127.0.0.1', { authorization: `Bearer ${HOOK_TOKEN}`, 'x-forwarded-for': '192.168.200.105' }))).toBe(false);
  });
});
