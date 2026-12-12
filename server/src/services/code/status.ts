import fs from 'node:fs';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { loadPins } from './pins.js';
import { CODE_PREFIX, codeServerBin, codeServerTarget } from './settings.js';

/** What the Code window needs to know before it shows the editor. */
export interface CodeStatus {
  /** code-server is on this server (its program exists). */
  installed: boolean;
  /** Its own service answers on its socket. */
  running: boolean;
  version: string | null;
  pinnedVersion: string | null;
  path: string;
}

const HEALTH_MS = 1500;
const VERSION_MS = 10_000;

/** The version is asked of the program once per change of the program (its modified time), not on every look. */
let cached: { bin: string; mtimeMs: number; version: string | null } | null = null;

function askVersion(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, ['--config', '/dev/null', '--version'], { timeout: VERSION_MS, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(String(stdout).trim().split(/\s+/)[0] || null);
    });
  });
}

/** Our own service's health check (not a port scan): 200 within 1.5 s. */
function healthy(): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: boolean) => { if (!done) { done = true; clearTimeout(stop); resolve(v); } };
    const req = http.get({ ...codeServerTarget(), path: '/healthz', agent: false }, (res) => {
      res.resume();
      finish(res.statusCode === 200);
    });
    req.on('error', () => finish(false));
    // A hard stop at 1.5 s whatever the socket is doing.
    const stop = setTimeout(() => { req.destroy(); finish(false); }, HEALTH_MS);
  });
}

export async function codeStatus(): Promise<CodeStatus> {
  const bin = codeServerBin();
  let mtimeMs = 0;
  let installed = false;
  try { mtimeMs = fs.statSync(bin).mtimeMs; installed = true; } catch { /* not installed */ }

  let version: string | null = null;
  if (installed) {
    if (cached && cached.bin === bin && cached.mtimeMs === mtimeMs) version = cached.version;
    else {
      version = await askVersion(bin);
      cached = { bin, mtimeMs, version };
    }
  }

  let pinnedVersion: string | null = null;
  try { pinnedVersion = loadPins().codeServer.version; } catch { /* a bad list is the add-ons list's problem to report */ }

  return { installed, running: await healthy(), version, pinnedVersion, path: `${CODE_PREFIX}/` };
}
