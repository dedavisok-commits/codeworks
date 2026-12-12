import { describe, it, expect, afterAll } from 'vitest';
import { removeOwnDataDir } from './ownDataDir.js'; // first: its own data folder
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { BrowserHub } from '../src/services/browser.js';
import { findProcs, isProgram, realProcs, type ProcInfo, type ProcSource } from '../src/lib/procs.js';

// Finding processes exactly (lib/procs.ts) and the browser's use of it (BrowserHub.profilePids): fake /proc data, nothing is killed.

afterAll(removeOwnDataDir);

const UID = process.getuid!();
function fake(rows: Record<number, ProcInfo>): ProcSource {
  return { list: () => Object.keys(rows).map(Number), read: (pid) => rows[pid] ?? null };
}

describe('findProcs', () => {
  const rows = {
    10: { uid: UID, argv: ['/opt/prog', '--flag=a', 'x'] },
    11: { uid: UID, argv: ['/opt/prog', '--flag=b'] },
    12: { uid: UID + 1, argv: ['/opt/prog', '--flag=a'] }, // another user's
    13: { uid: UID, argv: ['/opt/other', '--flag=a'] }, // another program
    14: { uid: UID, argv: ['bash', '-c', '/opt/prog --flag=a'] }, // mentions it only
    15: { uid: UID, argv: [] },
    [process.pid]: { uid: UID, argv: ['/opt/prog', '--flag=a'] }, // never this process
    1: { uid: UID, argv: ['/opt/prog', '--flag=a'] }, // never init
  };

  it('needs the program as the first argument, this user, and the test to pass on the arguments', () => {
    expect(findProcs('/opt/prog', (a) => a.includes('--flag=a'), fake(rows), UID)).toEqual([10]);
    expect(findProcs('/opt/prog', () => true, fake(rows), UID).sort()).toEqual([10, 11]);
  });

  it('compares programs by their real path, so a link to it counts and a lookalike does not', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwprocs-'));
    try {
      const real = path.join(dir, 'prog');
      fs.writeFileSync(real, '');
      fs.symlinkSync(real, path.join(dir, 'link'));
      expect(isProgram(path.join(dir, 'link'), real)).toBe(true);
      expect(isProgram(real, path.join(dir, 'link'))).toBe(true);
      expect(isProgram(path.join(dir, 'progx'), real)).toBe(false);
      expect(isProgram(undefined, real)).toBe(false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('the real /proc reader reads this process', () => {
    expect(realProcs.list()).toContain(process.pid);
    const me = realProcs.read(process.pid);
    expect(me?.uid).toBe(UID);
    expect(me?.argv.length).toBeGreaterThan(0);
    expect(realProcs.read(2 ** 31 - 2)).toBeNull();
  });
});

describe('BrowserHub.profilePids', () => {
  const chrome = chromium.executablePath();
  const PROFILE = '/home/x/.codeworks/browser-profile';
  const hubWith = (rows: Record<number, ProcInfo>) => {
    const hub = new BrowserHub(PROFILE);
    hub.procs = fake(rows);
    return hub;
  };

  it('is the Chrome program with exactly this profile argument: not a shell, not a lookalike profile, not another program, not another user', () => {
    const hub = hubWith({
      100: { uid: UID, argv: [chrome, `--user-data-dir=${PROFILE}`, '--remote-debugging-pipe'] }, // the browser
      101: { uid: UID, argv: [chrome, '--type=renderer', `--user-data-dir=${PROFILE}`] }, // a helper that carries it
      102: { uid: UID, argv: [chrome, `--user-data-dir=${PROFILE}-x`] }, // a profile whose path starts the same
      103: { uid: UID, argv: [chrome, `--user-data-dir=${PROFILE}/sub`] },
      104: { uid: UID, argv: ['bash', '-c', `ps aux | grep -- --user-data-dir=${PROFILE}`] }, // only mentions it
      105: { uid: UID, argv: ['/usr/bin/grep', `--user-data-dir=${PROFILE}`] },
      106: { uid: UID, argv: [`${chrome}-other`, `--user-data-dir=${PROFILE}`] }, // not this program
      107: { uid: UID + 1, argv: [chrome, `--user-data-dir=${PROFILE}`] }, // not this user
      108: { uid: UID, argv: [chrome, `--user-data-dir=/home/x/test-copy/browser-profile`] }, // a test copy's own profile
      109: { uid: UID, argv: [chrome, `--user-data-dir ${PROFILE}`] }, // the value as a separate word is not the argument
    });
    expect(hub.profilePids().sort()).toEqual([100, 101]);
  });

  it('is empty when nothing runs, and a hub with another profile finds only its own', () => {
    expect(hubWith({}).profilePids()).toEqual([]);
    const rows = { 200: { uid: UID, argv: [chrome, '--user-data-dir=/home/x/test-copy/browser-profile'] } };
    expect(hubWith(rows).profilePids()).toEqual([]);
    const other = new BrowserHub('/home/x/test-copy/browser-profile');
    other.procs = fake(rows);
    expect(other.profilePids()).toEqual([200]);
  });
});
