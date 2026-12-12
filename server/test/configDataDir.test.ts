import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONFIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/config.ts');
const TSX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../node_modules/.bin/tsx');

/** Loads config.ts in a fresh process with exactly these variables (HOME points nowhere real). */
function load(env: Record<string, string>) {
  return spawnSync(TSX, ['-e', `import(${JSON.stringify(CONFIG)}).then(() => console.log('loaded'))`], {
    env: { PATH: process.env.PATH ?? '', HOME: '/nonexistent-cw-home', ...env }, encoding: 'utf8', timeout: 30_000,
  });
}

describe('the browser profile follows the data folder', () => {
  /** What config.ts says BROWSER_PROFILE_DIR is, in a fresh process with exactly these variables. */
  function profileDir(env: Record<string, string>) {
    const r = spawnSync(TSX, ['-e', `import(${JSON.stringify(CONFIG)}).then((c) => console.log('PROFILE=' + c.BROWSER_PROFILE_DIR))`], {
      env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8', timeout: 30_000,
    });
    return /PROFILE=(.*)/.exec(r.stdout)?.[1] ?? `(no answer: ${r.stderr})`;
  }

  it('is ~/.codeworks/browser-profile when CODEWORKS_DATA_DIR is not set (the live service), and inside the data folder when it is (a test copy)', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cwhome-'));
    try {
      expect(profileDir({ HOME: home })).toBe(path.join(home, '.codeworks', 'browser-profile'));
      const data = path.join(home, 'copy-data');
      expect(profileDir({ HOME: home, CODEWORKS_DATA_DIR: data })).toBe(path.join(data, 'browser-profile'));
      // A relative data folder is made absolute, as STATE_DIR does.
      expect(path.isAbsolute(profileDir({ HOME: home, CODEWORKS_DATA_DIR: path.relative(process.cwd(), data) }))).toBe(true);
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  it('under the tests it is never the real one', async () => {
    const { BROWSER_PROFILE_DIR } = await import('../src/config.js');
    expect(BROWSER_PROFILE_DIR).toBe(path.join(path.resolve(process.env.CODEWORKS_DATA_DIR!), 'browser-profile'));
    expect(BROWSER_PROFILE_DIR).not.toBe(path.join(os.homedir(), '.codeworks', 'browser-profile'));
  });
});

describe('a test run never uses the real data folder', () => {
  it('refuses to load under vitest without CODEWORKS_DATA_DIR', () => {
    const r = load({ VITEST: 'true' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('Refusing to run tests against the real CodeWorks data folder');
    expect(r.stdout).not.toContain('loaded');
  });
  it('loads under vitest with a throwaway CODEWORKS_DATA_DIR, and outside vitest as before', () => {
    const data = process.env.CODEWORKS_DATA_DIR!;
    expect(load({ VITEST: 'true', CODEWORKS_DATA_DIR: data }).stdout).toContain('loaded');
    expect(load({ CODEWORKS_DATA_DIR: data }).stdout).toContain('loaded');
  });
});
