import { describe, it, expect, vi, afterEach, afterAll } from 'vitest';
import { removeOwnDataDir } from './ownDataDir.js'; // first: its own data folder, so a screen started by another test file in parallel can't overwrite this one's key
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { BrowserHub } from '../src/services/browser.js';
import { GOOGLE_CHROME } from '../src/services/chromeProgram.js';
import * as xvfb from '../src/services/xvfb.js';

// The test can send the browser a screen that isn't there (no Xvfb): the same call otherwise runs for real.
vi.mock('../src/services/xvfb.js', async (orig) => {
  const real = await orig<typeof import('../src/services/xvfb.js')>();
  return { ...real, ensureDisplay: vi.fn(real.ensureDisplay) };
});

afterAll(removeOwnDataDir);

const haveChrome = (() => { try { return fs.existsSync(chromium.executablePath()); } catch { return false; } })();
const haveXvfb = fs.existsSync('/usr/bin/Xvfb');

interface Markers { webdriver: unknown; ua: string; chromeObject: string; plugins: number; languages: number; brands: string[] }

/** What a page can tell about the browser, read in a throwaway profile from a local fixture server. */
async function markers(hub: BrowserHub): Promise<Markers> {
  const server = http.createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>x</title>hello'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await hub.withPage({ reach: 'world', width: 800, height: 600 }, async (page) => {
      await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
      return page.evaluate(() => ({ webdriver: navigator.webdriver, ua: navigator.userAgent, chromeObject: typeof (window as unknown as { chrome?: unknown }).chrome, plugins: navigator.plugins.length, languages: navigator.languages.length, brands: ((navigator as unknown as { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands ?? []).map((b) => b.brand) }));
    });
  } finally { server.close(); }
}

describe.skipIf(!haveChrome)('the browser does not say it is automated', () => {
  let dir = '';
  let hub: BrowserHub | undefined;
  afterEach(async () => { await hub?.close(); hub = undefined; if (dir) fs.rmSync(dir, { recursive: true, force: true }); });
  const fresh = () => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwlaunch-')); hub = new BrowserHub(path.join(dir, 'profile')); return hub; };

  it.skipIf(!haveXvfb)('as a normal Chrome window on an invisible screen', async () => {
    const m = await markers(fresh());
    expect(m.webdriver === false || m.webdriver === undefined).toBe(true);
    expect(m.ua).not.toMatch(/Headless/i);
    expect(m.ua).toMatch(/Chrome\/\d+/);
    expect(m.chromeObject).toBe('object');
    expect(m.plugins).toBeGreaterThan(0);
    expect(m.languages).toBeGreaterThan(0);
    // Google Chrome where it is installed: its client hints name "Google Chrome", as every Chrome people use does.
    if (fs.existsSync(GOOGLE_CHROME)) expect(m.brands).toContain('Google Chrome');
    expect(vi.mocked(xvfb.ensureDisplay)).toHaveBeenCalled();
  }, 60_000);

  it('and the same without a screen: headless, with a normal user agent', async () => {
    vi.mocked(xvfb.ensureDisplay).mockResolvedValueOnce(null);
    const m = await markers(fresh());
    expect(m.webdriver === false || m.webdriver === undefined).toBe(true);
    expect(m.ua).not.toMatch(/Headless/i);
    expect(m.ua).toMatch(/Chrome\/\d+/);
    expect(m.chromeObject).toBe('object');
  }, 60_000);
});

describe.skipIf(!haveXvfb)('the invisible screen', () => {
  it('starts on a free number from :90, has its socket, and goes away on stop', async () => {
    const real = await vi.importActual<typeof import('../src/services/xvfb.js')>('../src/services/xvfb.js');
    const d = await real.ensureDisplay();
    expect(d).toMatch(/^:(9\d|1[01]\d|120)$/);
    const n = Number(d!.slice(1));
    expect(fs.existsSync(`/tmp/.X11-unix/X${n}`)).toBe(true);
    expect(await real.ensureDisplay()).toBe(d); // already running: the same one
    real.stopDisplay();
    await expect.poll(() => fs.existsSync(`/tmp/.X11-unix/X${n}`), { timeout: 5000 }).toBe(false);
    const again = await real.ensureDisplay();
    expect(again).not.toBeNull();
    real.stopDisplay();
  }, 30_000);

  // The socket in /tmp/.X11-unix is open to every account: the screen asks for a key that only this user (and the Chrome it starts) has.
  it.skipIf(!fs.existsSync('/usr/bin/xdpyinfo'))('asks for a key: refuses a client without it, lets the one with the key file in, and drops the key file on stop', async () => {
    const real = await vi.importActual<typeof import('../src/services/xvfb.js')>('../src/services/xvfb.js');
    const d = await real.ensureDisplay();
    expect(d).not.toBeNull();
    const auth = real.displayAuth();
    expect(auth).toBeTruthy();
    expect(fs.statSync(auth!).mode & 0o777).toBe(0o600);
    const ask = (env: Record<string, string>) => spawnSync('/usr/bin/xdpyinfo', ['-display', d!], { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8', timeout: 10_000 });
    const without = ask({ XAUTHORITY: '/nonexistent' });
    expect(without.status).not.toBe(0);
    expect(without.stderr).toMatch(/Authorization required/);
    const withKey = ask({ XAUTHORITY: auth! });
    expect(withKey.status).toBe(0);
    expect(withKey.stdout).toContain('dimensions:    3840x2160');
    real.stopDisplay();
    expect(fs.existsSync(auth!)).toBe(false);
    expect(real.displayAuth()).toBeNull();
  }, 30_000);
});
