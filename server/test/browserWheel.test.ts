import { describe, it, expect, vi, afterEach, afterAll } from 'vitest';
import { removeOwnDataDir } from './ownDataDir.js'; // first: its own data folder
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import { BrowserHub, wheelHeldText } from '../src/services/browser.js';
import * as xvfb from '../src/services/xvfb.js';

// The hooks the wheel needs from the browser hub (services/wheel.ts): it gives up its Chrome but keeps the invisible screen
// and the proxy, and launches nothing until the wheel is handed back. No Chrome and no screen start here.

vi.mock('../src/services/xvfb.js', () => ({
  ensureDisplay: vi.fn(async () => ':97'),
  displayAuth: vi.fn(() => '/tmp/fake-auth'),
  stopDisplay: vi.fn(),
}));

afterAll(removeOwnDataDir);

describe('BrowserHub and the wheel', () => {
  let dir = '';
  let hub: BrowserHub | undefined;
  afterEach(async () => { await hub?.close(); hub = undefined; if (dir) fs.rmSync(dir, { recursive: true, force: true }); vi.clearAllMocks(); });
  const fresh = () => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwbw-')); hub = new BrowserHub(path.join(dir, 'profile')); return hub; };

  it('startWheel hands over what a plain Chrome needs (profile, proxy, screen and key) and keeps the screen', async () => {
    const h = fresh();
    expect(h.wheelHeld()).toBe(false);
    const s = await h.startWheel('s:console-k1');
    expect(h.wheelHeld()).toBe(true);
    expect(s).toMatchObject({ url: null, profileDir: path.join(dir, 'profile'), sandboxed: true, display: ':97', auth: '/tmp/fake-auth' });
    expect(s.proxyUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(vi.mocked(xvfb.stopDisplay)).not.toHaveBeenCalled();
    await expect(h.startWheel('s:console-k2')).rejects.toThrow(/has the wheel/);
    h.endWheel();
    expect(h.wheelHeld()).toBe(false);
  });

  it('launches no Chrome of its own while the wheel is held: tabs, pages and the Browser window\'s socket say why', async () => {
    const h = fresh();
    await h.startWheel('s:console-k1');
    const why = wheelHeldText();
    await expect(h.withPage({ reach: 'world', width: 800, height: 600 }, async () => 1)).rejects.toThrow(why);
    await expect(h.openConsoleTab('s:console-k1', 'https://example.com/', { downloadDir: path.join(dir, 'dl') })).rejects.toThrow(why);
    const ws = Object.assign(new EventEmitter(), { readyState: 1, close: vi.fn(), terminate: vi.fn() });
    await h.attach(ws as unknown as WebSocket, 's:win1');
    expect(ws.close).toHaveBeenCalledWith(4500, why.slice(0, 100));
    expect(h.hasConsoleTab('s:console-k1')).toBe(false);
    expect(fs.existsSync(path.join(dir, 'profile', 'SingletonLock'))).toBe(false);
  });

  it('a screen that is not there is a plain failure that leaves the hub free', async () => {
    vi.mocked(xvfb.displayAuth).mockReturnValueOnce(null);
    const h = fresh();
    await expect(h.startWheel('s:console-k1')).rejects.toThrow(/needs Xvfb/);
    expect(h.wheelHeld()).toBe(false);
  });

  it('releaseDisplay stops the screen only when no Chrome came back', async () => {
    const h = fresh();
    await h.startWheel('s:console-k1');
    h.releaseDisplay(); // still held: the plain Chrome is using it
    expect(vi.mocked(xvfb.stopDisplay)).not.toHaveBeenCalled();
    h.endWheel();
    h.releaseDisplay();
    expect(vi.mocked(xvfb.stopDisplay)).toHaveBeenCalledTimes(1);
  });
});
