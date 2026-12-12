import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { PlainError } from '../lib/plainError.js';

/**
 * Which Chrome the server-side browser runs, and with what switches, so sites see an ordinary desktop Chrome.
 *
 * A site's bot check once answered CodeWorks' browser with its hard block page ("Sorry, you have been blocked") while an
 * ordinary desktop Chrome got in. What CodeWorks' browser showed every site then:
 *  - Playwright's own build, "Chrome for Testing": its client hints name only "Chromium" (every Chrome people use also names
 *    "Google Chrome"), and its version (156.0.8078.4) is a pre-release build two versions behind the Chrome people run.
 *  - WebGL drawn in software (SwiftShader), the mark of a server or a headless browser, on a box that has a real graphics chip.
 *  - Playwright's test switches that change what a page can see: no Widevine, no HTTPS upgrades, no storage partitioning,
 *    no history.pushState flood limit.
 * Now it is Google Chrome (the stable channel, installed from Google's package) when it is installed, drawing WebGL on the
 * box's graphics chip when this account may use it, and those switches are left out. Without Google Chrome it falls back to
 * Playwright's build, as before.
 *
 * The browser profile (~/.codeworks/browser-profile) follows the newest Chrome that opened it: once Google Chrome has used it,
 * an older Chrome for Testing should not open it again (Chrome refuses a profile from a newer version). So the hub and the
 * wheel (services/wheel.ts) always start the same program, the one chromeProgram() names.
 */

/** Google Chrome of the stable channel, where Google's package (google-chrome-stable) puts it. */
export const GOOGLE_CHROME = '/opt/google/chrome/chrome';

const runnable = (p: string) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };

const major = (v: string | null | undefined) => { const m = /^(\d+)\./.exec((v ?? '').trim()); return m ? Number(m[1]) : null; };

/** The version a Chrome program says it is ("Google Chrome for Testing 156.0.8078.4" → 156), null when it can't be asked. */
function programMajor(program: string): number | null {
  try { return major(/(\d+\.\d+\.\d+\.\d+)/.exec(execFileSync(program, ['--version'], { encoding: 'utf8', timeout: 5000 }))?.[1]); } catch { return null; }
}

/**
 * The program the browser runs: Google Chrome when it is installed, otherwise Playwright's Chrome for Testing. With a profile:
 * when Google Chrome is missing and the profile was last opened by a newer Chrome than Playwright's build (its "Last Version"
 * file), a plain error instead, because that Chrome would refuse the profile ("from a newer version") and the start would hang.
 */
export function chromeProgram(profileDir?: string, google = GOOGLE_CHROME): string {
  if (runnable(google)) return google;
  const fallback = chromium.executablePath();
  if (profileDir) {
    let last: number | null = null;
    try { last = major(fs.readFileSync(path.join(profileDir, 'Last Version'), 'utf8')); } catch { /* a new profile */ }
    const mine = last === null ? null : programMajor(fallback);
    if (last !== null && mine !== null && last > mine) {
      throw new PlainError(`Google Chrome isn't installed any more (${google}), and the browser's logins were last used by Chrome ${last}, which the Chrome that comes with CodeWorks (${mine}) can't open. Install Google Chrome again (google-chrome-stable), then try again.`, 503);
    }
  }
  return fallback;
}

/** Every program a Chrome of the profile may be running as (to find and end its processes, whichever started it). */
export function chromePrograms(): string[] {
  let pw = '';
  try { pw = chromium.executablePath(); } catch { /* no Playwright build */ }
  return [...new Set([GOOGLE_CHROME, pw].filter(Boolean))];
}

/**
 * Playwright's default switches that a normal Chrome doesn't have and that a site can notice, left out of every launch.
 * (`--enable-automation` sets navigator.webdriver and the "controlled by automated software" bar.)
 */
export const LEFT_OUT_DEFAULTS = [
  '--enable-automation',
  '--disable-component-update', // no Widevine (the DRM module every Chrome has) and no certificate revocation lists
  '--disable-background-networking', // Chrome's own calls to Google (updates of its parts, Safe Browsing lists) are made as in any Chrome: they go through the proxy and show in the Outbound ledger
  '--disable-ipc-flooding-protection', // a page can tell history.pushState is never rate-limited
  // --disable-back-forward-cache stays: with a page restored from that cache Playwright's goBack/goForward never see it load
  // (the console helper's back/forward would wait 15 seconds and fail). A page can only tell after a Back, from its reasons list.
];

/**
 * The features Playwright switches off, minus the ones a page can notice (HttpsUpgrades, PaintHolding,
 * ThirdPartyStoragePartitioning). Chrome takes the last --disable-features on its command line, so this one replaces
 * Playwright's. BlockOriginHeaderModificationOnRedirect must stay off: the request gate (BrowserHub's route) intercepts
 * every request, and with it on Chrome fails redirects that come through interception.
 */
export const DISABLED_FEATURES = [
  'AvoidUnnecessaryBeforeUnloadCheckSync', 'BlockOriginHeaderModificationOnRedirect', 'DestroyProfileOnBrowserClose',
  'DialMediaRouteProvider', 'GlobalMediaControls', 'MediaRouter', // no looking for Cast devices on the home network
  'LensOverlay', 'Translate', 'AutoDeElevate', 'OptimizationHints', 'NetworkTimeServiceQuerying', 'AimEnabled',
];

/** A render node (/dev/dri/renderD*) this account can open: the graphics chip is usable without a monitor or a desktop. */
export function gpuUsable(dri = '/dev/dri'): boolean {
  let nodes: string[];
  try { nodes = fs.readdirSync(dri).filter((n) => /^renderD\d+$/.test(n)); } catch { return false; }
  return nodes.some((n) => { try { fs.accessSync(path.join(dri, n), fs.constants.R_OK | fs.constants.W_OK); return true; } catch { return false; } });
}

/**
 * WebGL on the real graphics chip: ANGLE over Vulkan reaches the chip through its render node, which works on the invisible
 * screen (Xvfb has no graphics acceleration of its own, so without this Chrome draws in software, SwiftShader). Empty when
 * the chip can't be used (no render node, or this account is not in its group): Chrome then draws in software as before.
 */
export function gpuSwitches(usable = gpuUsable()): { args: string[]; features: string[] } {
  return usable ? { args: ['--use-angle=vulkan'], features: ['Vulkan', 'DefaultANGLEVulkan', 'VulkanFromANGLE'] } : { args: [], features: [] };
}

/**
 * The switches CodeWorks adds to Playwright's (minus LEFT_OUT_DEFAULTS) for the hub's Chrome. `--enable-features` replaces
 * Playwright's own the same way as `--disable-features`, so it carries Playwright's CDPScreenshotNewSurface along.
 */
export function hubSwitches(o: { screen: { w: number; h: number }; gpu?: boolean }): string[] {
  const gpu = gpuSwitches(o.gpu);
  return [
    '--disable-dev-shm-usage', '--proxy-bypass-list=<-loopback>', '--disable-blink-features=AutomationControlled',
    '--window-position=0,0', `--window-size=${o.screen.w},${o.screen.h}`,
    `--disable-features=${DISABLED_FEATURES.join(',')}`,
    `--enable-features=${['CDPScreenshotNewSurface', ...gpu.features].join(',')}`,
    ...gpu.args,
  ];
}
