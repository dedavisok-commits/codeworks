import { afterAll, afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { ClaudeLogin, cleanCode, signInUrl, type SpawnLike } from '../src/services/claudeLogin.js';
import { clearLoginCache } from '../src/services/accounts.js';
import { GOOD_CODE, SIGN_IN_URL, fakeClaude } from './fakeClaude.js';

// Sign in to Claude from the page (services/claudeLogin.ts), against a pretend `claude` that behaves as Claude Code
// 2.1.311's `auth login --claudeai` does. Never the real Claude Code, never a real login.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwclaudelogin-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterEach(() => clearLoginCache());

describe('the pieces', () => {
  it('signInUrl takes only Anthropic\'s own https address', () => {
    expect(signInUrl(`If the browser didn't open, visit: ${SIGN_IN_URL}\n`)).toBe(SIGN_IN_URL);
    expect(signInUrl('visit: \x1b[1mhttps://claude.ai/oauth/authorize?x=1\x1b[0m')).toBe('https://claude.ai/oauth/authorize?x=1');
    expect(signInUrl('visit: https://evil.example/claude.com')).toBeNull();
    expect(signInUrl('visit: http://claude.com/x')).toBeNull();
    expect(signInUrl('nothing here')).toBeNull();
  });
  it('cleanCode trims and refuses anything that could end the line early', () => {
    expect(cleanCode('  abc#def \n')).toBe('abc#def');
    for (const bad of ['', '   ', 'a b', 'a\nb', 'a\x00b', 'x'.repeat(2049), 42, null]) expect(cleanCode(bad), String(bad).slice(0, 10)).toBeNull();
  });
});

describe('a sign-in', () => {
  it('start gives the address, a good code signs in, status shows who (and nothing else from Claude Code)', async () => {
    const f = fakeClaude(path.join(dir, 'a'));
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'not-this');
    const c = new ClaudeLogin({ bin: f.bin });
    try {
      expect(await c.status()).toEqual({ running: false, signedIn: false });
      const r = await c.start();
      expect(r.url).toBe(SIGN_IN_URL);
      // Same sign-in while it waits: the same address, no second process.
      expect(await c.start()).toEqual(r);
      expect(await c.status()).toMatchObject({ running: true, url: SIGN_IN_URL, signedIn: false });
      const env = JSON.parse(fs.readFileSync(`${f.state}.env`, 'utf8'));
      expect(env).toEqual({ BROWSER: '/bin/true', CLAUDE_CONFIG_DIR: null, args: ['auth', 'login', '--claudeai'] });
      expect(await c.code(` ${GOOD_CODE} `)).toEqual({ ok: true });
      expect(await c.status()).toEqual({ running: false, signedIn: true, email: 'sam@example.com', plan: 'max' });
    } finally { if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before; c.stop(); }
  });
  it('a bad code says so plainly, and the sign-in must be started again', async () => {
    const f = fakeClaude(path.join(dir, 'b'));
    const c = new ClaudeLogin({ bin: f.bin });
    await c.start();
    const r = await c.code('wrong-code');
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/wasn't accepted.*start again/);
    expect(await c.code(GOOD_CODE)).toMatchObject({ ok: false, error: expect.stringMatching(/has ended/) });
    expect((await c.status()).signedIn).toBe(false);
  });
  it('a code with no sign-in waiting, or an empty one, is refused without running anything', async () => {
    const f = fakeClaude(path.join(dir, 'c'));
    const c = new ClaudeLogin({ bin: f.bin });
    expect(await c.code(GOOD_CODE)).toMatchObject({ ok: false });
    await c.start();
    expect(await c.code('  ')).toMatchObject({ ok: false, error: expect.stringMatching(/Paste the code/) });
    c.stop();
  });
  it('a sign-in that never prints an address fails plainly', async () => {
    const f = fakeClaude(path.join(dir, 'd'), { noUrl: true });
    const c = new ClaudeLogin({ bin: f.bin });
    await expect(c.start()).rejects.toThrow(/didn't start/);
    expect(c.running()).toBe(false);
  });
  it('one left waiting is ended when idle', async () => {
    const f = fakeClaude(path.join(dir, 'e'));
    const c = new ClaudeLogin({ bin: f.bin, idleMs: 200 });
    await c.start();
    expect(c.running()).toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    expect(c.running()).toBe(false);
    expect((await c.status()).url).toBeUndefined();
  });
  it('a sign-in that ends while the code is written to it (EPIPE) never crashes the service', async () => {
    let stdin: Writable | null = null;
    const spawn: SpawnLike = () => {
      const child = new EventEmitter() as unknown as ChildProcess & { exitCode: number | null };
      const stdout = new PassThrough();
      // Its standard input is closed already: every write fails with EPIPE, as when the sign-in has just ended.
      stdin = new Writable({ write(_c, _e, cb) { cb(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })); setTimeout(() => { child.exitCode = 1; child.emit('exit', 1); }, 20); } });
      Object.assign(child, { stdin, stdout, stderr: new PassThrough(), exitCode: null, signalCode: null, kill: () => true });
      setTimeout(() => stdout.write(`If the browser didn't open, visit: ${SIGN_IN_URL}\n`), 10);
      return child;
    };
    const c = new ClaudeLogin({ bin: '/bin/false', spawn });
    expect((await c.start()).url).toBe(SIGN_IN_URL);
    expect(stdin!.listenerCount('error')).toBeGreaterThan(0); // without one, the EPIPE would be thrown at the process
    const r = await c.code(GOOD_CODE);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/failed|start again/) });
    expect(c.running()).toBe(false);
  });
  it('logout signs out (Switch account)', async () => {
    const f = fakeClaude(path.join(dir, 'f'));
    f.signedIn(true);
    const c = new ClaudeLogin({ bin: f.bin });
    expect((await c.status()).signedIn).toBe(true);
    await c.logout();
    expect((await c.status()).signedIn).toBe(false);
  });
});
