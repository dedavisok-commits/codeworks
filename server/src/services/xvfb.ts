import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { DATA_DIR } from '../config.js';

/**
 * An invisible X screen for the server-side browser. Chrome is started with a window (not "headless"), because a
 * headless browser tells sites it is one; this screen is where that window lives. CodeWorks starts it itself, the first
 * time the browser is needed, and stops it when the browser closes or CodeWorks exits. Nothing listens on the network
 * (-nolisten tcp), only a socket in /tmp/.X11-unix, and that socket is open to every account on this machine, so the screen
 * asks for a key: a random one in a file only this user can read (xvfb.auth in the data folder), handed to Chrome (a child of
 * this process) and to nobody else. Without it no other account (a web server's PHP, say) could watch the screen where the
 * Google password is typed, record the keys, or drive the signed-in session.
 */

const XVFB = '/usr/bin/Xvfb';
/** The screen's size in real pixels. The wheel's plain Chrome fills it exactly (services/wheel.ts › chromeArgs). */
export const SCREEN = { w: 3840, h: 2160 } as const;
const FIRST = 90;
const LAST = 120;
const SOCKET_WAIT_MS = 5000;
const PID_FILE = path.join(DATA_DIR, 'xvfb.pid');
const AUTH_FILE = path.join(DATA_DIR, 'xvfb.auth');

let proc: ChildProcess | null = null;
let display: string | null = null;
let starting: Promise<string | null> | null = null;

const socketOf = (n: number) => `/tmp/.X11-unix/X${n}`;
const lockOf = (n: number) => `/tmp/.X${n}-lock`;
const taken = (n: number) => fs.existsSync(lockOf(n)) || fs.existsSync(socketOf(n));

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** A screen left by a CodeWorks that died without cleaning up (a crash, a kill): the pid file holds the screen's pid and the
 *  CodeWorks that started it; it goes only when that CodeWorks is gone and the pid still is an Xvfb. */
function reapStale() {
  try {
    const [pid, owner] = fs.readFileSync(PID_FILE, 'utf8').trim().split(/\s+/).map(Number);
    if (owner === process.pid || (owner > 1 && alive(owner))) return; // a live CodeWorks's screen
    if (pid > 1 && /Xvfb/.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'))) process.kill(pid, 'SIGTERM');
    fs.rmSync(PID_FILE, { force: true });
  } catch { /* none left */ }
}

/** A fresh key for screen :n in an X authority file (what Xvfb's -auth reads and Chrome's XAUTHORITY names): owner-only, new each time. */
function writeAuth(n: number) {
  const part = (b: Buffer) => { const len = Buffer.alloc(2); len.writeUInt16BE(b.length); return Buffer.concat([len, b]); };
  const entry = Buffer.concat([Buffer.from([0x01, 0x00]), part(Buffer.from(os.hostname())), part(Buffer.from(String(n))), part(Buffer.from('MIT-MAGIC-COOKIE-1')), part(crypto.randomBytes(16))]);
  fs.rmSync(AUTH_FILE, { force: true });
  fs.writeFileSync(AUTH_FILE, entry, { mode: 0o600, flag: 'wx' });
}

/** Try one screen number: its ":n" once the socket is there, null when Xvfb quit (the number was taken meanwhile) or never made one. */
function tryStart(n: number): Promise<{ child: ChildProcess; display: string } | null> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    // No key file, no screen (the browser then runs headless): never one anyone can connect to.
    try { writeAuth(n); child = spawn(XVFB, [`:${n}`, '-screen', '0', `${SCREEN.w}x${SCREEN.h}x24`, '-nolisten', 'tcp', '-auth', AUTH_FILE], { stdio: 'ignore' }); } catch { return resolve(null); }
    let done = false;
    const finish = (r: { child: ChildProcess; display: string } | null) => {
      if (done) return;
      done = true;
      clearInterval(poll); clearTimeout(limit);
      if (!r) { try { child.kill('SIGKILL'); } catch { /* gone */ } }
      resolve(r);
    };
    child.once('error', () => finish(null));
    child.once('exit', () => finish(null));
    const poll = setInterval(() => { if (fs.existsSync(socketOf(n))) finish({ child, display: `:${n}` }); }, 25);
    const limit = setTimeout(() => finish(null), SOCKET_WAIT_MS);
  });
}

/** The invisible screen as ":<n>", started when it isn't running; null when there is no Xvfb (the browser then runs headless). */
export function ensureDisplay(): Promise<string | null> {
  if (display && proc && proc.exitCode === null) return Promise.resolve(display);
  starting ??= (async () => {
    if (!fs.existsSync(XVFB)) return null;
    reapStale();
    for (let n = FIRST; n <= LAST; n++) {
      if (taken(n)) continue;
      const r = await tryStart(n);
      if (!r) continue;
      proc = r.child; display = r.display;
      r.child.once('exit', () => { if (proc === r.child) { proc = null; display = null; } });
      try { fs.writeFileSync(PID_FILE, `${r.child.pid} ${process.pid}`, { mode: 0o600 }); } catch { /* the screen works without it */ }
      return display;
    }
    return null;
  })().finally(() => { starting = null; });
  return starting;
}

/** The key file Chrome needs (XAUTHORITY) to use the running screen; null when there is none. */
export function displayAuth(): string | null {
  return display && proc && proc.exitCode === null && fs.existsSync(AUTH_FILE) ? AUTH_FILE : null;
}

/** The screen goes away (the browser closed). The next ensureDisplay starts a new one. */
export function stopDisplay() {
  const p = proc;
  proc = null; display = null;
  if (p && p.exitCode === null) { try { p.kill('SIGTERM'); } catch { /* gone */ } }
  try { if (p && Number(fs.readFileSync(PID_FILE, 'utf8').split(/\s+/)[0]) === p.pid) fs.rmSync(PID_FILE, { force: true }); } catch { /* not there */ }
  if (p) fs.rmSync(AUTH_FILE, { force: true });
}

process.on('exit', stopDisplay);
