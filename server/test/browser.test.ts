import { describe, it, expect } from 'vitest';
import os from 'node:os';
import { isCodeWorksAddress, normalizeUrl } from '../src/services/browser.js';

describe('Browser window addresses', () => {
  it('normalizes what is typed; only http(s)', () => {
    expect(normalizeUrl('localhost:5173')).toBe('http://localhost:5173');
    expect(normalizeUrl('example.com/a')).toBe('https://example.com/a');
    expect(normalizeUrl('https://x.org')).toBe('https://x.org/');
    expect(normalizeUrl('file:///etc/passwd')).toBeNull();
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeUrl('how to center a div')).toMatch(/^https:\/\/www\.google\.com\/search\?q=/);
  });
  it('blocks CodeWorks ports on any host (no DNS involved: rebinding-proof), nothing else', () => {
    for (const u of ['http://127.0.0.1:7600/api/sessions', 'http://localhost:7602/', 'https://localhost:7443/', `http://${os.hostname()}:7444/`, 'http://127.8.0.1:7650/', 'http://rebind.attacker.example:7600/', 'http://0x7f.1:7600/', 'http://[::ffff:127.0.0.1]:7600/'])
      expect(isCodeWorksAddress(new URL(u)), u).toBe(true);
    for (const u of ['http://localhost:5173/', 'https://example.com/', 'http://127.0.0.1/'])
      expect(isCodeWorksAddress(new URL(u)), u).toBe(false);
  });
});
