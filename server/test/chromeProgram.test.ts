import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { chromeProgram, chromePrograms, DISABLED_FEATURES, GOOGLE_CHROME, gpuSwitches, gpuUsable, hubSwitches, LEFT_OUT_DEFAULTS } from '../src/services/chromeProgram.js';
import { chromeArgs } from '../src/services/wheel.js';

// What the server browser runs and with which switches (services/chromeProgram.ts). A site's bot check once blocked it.

describe('the Chrome the server browser runs', () => {
  it('is Google Chrome when it is installed, Playwright\'s build otherwise; both are looked for when finding its processes', () => {
    const google = fs.existsSync(GOOGLE_CHROME);
    expect(chromeProgram()).toBe(google ? GOOGLE_CHROME : chromium.executablePath());
    expect(chromePrograms()).toEqual(expect.arrayContaining([GOOGLE_CHROME, chromium.executablePath()]));
  });

  it('without Google Chrome, refuses a profile a newer Chrome last used (the older one would hang on it), and takes any other', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwprof-'));
    try {
      const gone = path.join(dir, 'no-such-chrome');
      expect(chromeProgram(dir, gone)).toBe(chromium.executablePath()); // a new profile
      fs.writeFileSync(path.join(dir, 'Last Version'), '1.0.0.0');
      expect(chromeProgram(dir, gone)).toBe(chromium.executablePath()); // an older one
      fs.writeFileSync(path.join(dir, 'Last Version'), '999.0.1.2');
      expect(() => chromeProgram(dir, gone)).toThrow(/Install Google Chrome again/);
      expect(chromeProgram(undefined, gone)).toBe(chromium.executablePath()); // no profile named: nothing to check
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('leaves out the Playwright switches a site can notice, and keeps the ones CodeWorks needs', () => {
    expect(LEFT_OUT_DEFAULTS).toEqual(expect.arrayContaining(['--enable-automation', '--disable-component-update', '--disable-background-networking', '--disable-ipc-flooding-protection']));
    // Back/forward cache stays off: Playwright's goBack never sees a page restored from it load (the console helper's "back").
    expect(LEFT_OUT_DEFAULTS).not.toContain('--disable-back-forward-cache');
    // Request interception needs this one off; what a page can notice is on again.
    expect(DISABLED_FEATURES).toContain('BlockOriginHeaderModificationOnRedirect');
    for (const f of ['HttpsUpgrades', 'PaintHolding', 'ThirdPartyStoragePartitioning']) expect(DISABLED_FEATURES).not.toContain(f);
  });

  it('has one --disable-features and one --enable-features of its own (Chrome takes the last of each), keeping Playwright\'s screenshot feature', () => {
    for (const gpu of [true, false]) {
      const a = hubSwitches({ screen: { w: 3840, h: 2160 }, gpu });
      const one = (name: string) => { const v = a.filter((x) => x.startsWith(`--${name}=`)); expect(v).toHaveLength(1); return v[0].slice(name.length + 3).split(','); };
      expect(one('disable-features')).toEqual(DISABLED_FEATURES);
      expect(one('enable-features')).toContain('CDPScreenshotNewSurface');
      expect(one('enable-features').includes('Vulkan')).toBe(gpu);
      expect(a.includes('--use-angle=vulkan')).toBe(gpu);
      expect(a).toEqual(expect.arrayContaining(['--window-position=0,0', '--window-size=3840,2160', '--proxy-bypass-list=<-loopback>']));
      expect(a.join(' ')).not.toMatch(/headless|enable-automation|remote-debugging|user-agent/i);
    }
  });

  it('draws WebGL on the graphics chip only when this account can open its render node', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwdri-'));
    try {
      expect(gpuUsable(dir)).toBe(false); // no render node
      fs.writeFileSync(path.join(dir, 'card0'), '');
      expect(gpuUsable(dir)).toBe(false); // a card node alone is not a render node
      fs.writeFileSync(path.join(dir, 'renderD128'), '', { mode: 0o600 });
      expect(gpuUsable(dir)).toBe(true);
      fs.chmodSync(path.join(dir, 'renderD128'), 0o400);
      if (process.getuid?.() !== 0) expect(gpuUsable(dir)).toBe(false); // can't write it: not usable
      expect(gpuUsable(path.join(dir, 'missing'))).toBe(false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    expect(gpuSwitches(false)).toEqual({ args: [], features: [] });
    expect(gpuSwitches(true).args).toEqual(['--use-angle=vulkan']);
  });

  it('the wheel\'s plain Chrome draws on the chip too when the hub\'s does, so a site sees the same browser', () => {
    const s = { url: null, profileDir: '/tmp/p', proxyUrl: 'http://127.0.0.1:1', sandboxed: true, display: ':97', auth: '/tmp/a' };
    expect(chromeArgs({ ...s, gpu: true }, 'https://a.test/')).toEqual(expect.arrayContaining(['--use-angle=vulkan', '--enable-features=Vulkan,DefaultANGLEVulkan,VulkanFromANGLE']));
    expect(chromeArgs({ ...s, gpu: false }, 'https://a.test/').join(' ')).not.toMatch(/vulkan|use-angle/i);
    expect(chromeArgs({ ...s, gpu: true }, 'https://a.test/').slice(-2)).toEqual(['--', 'https://a.test/']);
  });
});
