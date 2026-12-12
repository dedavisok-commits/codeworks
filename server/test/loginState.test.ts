import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearLoginCache, loginState } from '../src/services/accounts.js';

// loginState runs `claude auth status` (20 s at worst): asks that overlap share one run, and a forced ask right after a
// finished one is answered from it. A stand-in program that counts its runs (never the real claude, never a login file).
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlogin-')));
const count = path.join(dir, 'count');
const bin = path.join(dir, 'fakeclaude');
fs.writeFileSync(bin, `#!/bin/sh\necho x >> "${count}"\nsleep 0.3\necho '{"loggedIn":true,"email":"a@b.c","subscriptionType":"max"}'\n`, { mode: 0o755 });
const runs = () => (fs.existsSync(count) ? fs.readFileSync(count, 'utf8').split('\n').filter(Boolean).length : 0);
beforeEach(() => { clearLoginCache(); fs.rmSync(count, { force: true }); vi.useRealTimers(); });
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('loginState', () => {
  it('forced asks that overlap share one run', async () => {
    const [a, b, c] = await Promise.all([loginState('1', true, bin), loginState('1', true, bin), loginState('1', false, bin)]);
    expect(runs()).toBe(1);
    expect(a).toEqual(b); expect(b).toEqual(c);
    expect(a).toMatchObject({ loggedIn: true, email: 'a@b.c', plan: 'max' });
  });

  it('a forced ask within 3 s of the last finished one is cached; later it runs again', async () => {
    await loginState('1', true, bin);
    await loginState('1', true, bin);
    expect(runs()).toBe(1);
    const real = Date.now;
    try {
      Date.now = () => real() + 3500;
      await loginState('1', true, bin);
    } finally { Date.now = real; }
    expect(runs()).toBe(2);
  });

  it('each account has its own run', async () => {
    await Promise.all([loginState('1', true, bin), loginState('2', true, bin)]);
    expect(runs()).toBe(2);
  });
});
