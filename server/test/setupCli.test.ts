import { ownDataDir, removeOwnDataDir } from './ownDataDir.js';
import { afterAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import argon2 from 'argon2';
import { isMainModule, runSetupCli } from '../src/cli/setup.js';
import { pathToFileURL } from 'node:url';
import { setEditionForTests } from '../src/profile/index.js';
import { openDb } from '../src/lib/db.js';
import { loginsEndedFile } from '../src/lib/auth.js';
import { STARTER_CLAUDE_MD, nameDone, readSetup, setupFile } from '../src/lib/setup.js';
import { IN_CLEAN_SOURCE } from './edition.js';

// cli/setup.ts: the install script's (and a later reset's) way to start setup mode on a clean server.
afterAll(() => removeOwnDataDir());

const run = async (args: string[], input = '') => {
  const out: string[] = [];
  const code = await runSetupCli(args, async () => input, (s) => out.push(s), path.join(ownDataDir, 'cli.db'));
  return { code, out: out.join('\n') };
};

describe('setup.js', () => {
  it('refuses to run in the home edition', async () => {
    const r = await run(['status']);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/home edition/);
    expect(fs.existsSync(setupFile())).toBe(false);
  });

  it('new-temp writes a fresh setup.json, never the password, and ends every login; status shows it', async () => {
    const back = setEditionForTests('clean');
    try {
      expect(JSON.parse((await run(['status'])).out)).toEqual({ stage: 'done' });
      const db = openDb(path.join(ownDataDir, 'cli.db'));
      db.prepare('INSERT INTO auth_sessions (id, csrf, created, expires) VALUES (?,?,?,?)').run('old', 'c', Date.now(), Date.now() + 1e6);
      db.close();
      expect((await run(['new-temp', '--user', 'sam'], 'too-short\n')).code).toBe(1);
      expect((await run(['new-temp'], 'long-enough-password\n')).code).toBe(2);
      expect((await run(['new-temp', '--user', 'bad name'], 'long-enough-password\n')).code).toBe(1);
      const r = await run(['new-temp', '--user', 'sam'], 'long-enough-password\nignored second line\n');
      expect(r.code).toBe(0);
      const s = readSetup();
      expect(s).toMatchObject({ stage: 'welcome', user: 'sam', failures: 0 });
      if (!s || s === 'broken') throw new Error('no setup');
      expect(await argon2.verify(s.hash!, 'long-enough-password')).toBe(true);
      expect(fs.readFileSync(setupFile(), 'utf8')).not.toContain('long-enough-password');
      expect(fs.existsSync(loginsEndedFile())).toBe(true); // tells the running server to close those logins' connections
      const db2 = openDb(path.join(ownDataDir, 'cli.db'));
      expect((db2.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get() as { n: number }).n).toBe(0);
      db2.close();
      const st = JSON.parse((await run(['status'])).out);
      expect(st).toEqual({ stage: 'welcome', user: 'sam', expiresAt: s.expiresAt });
      expect(JSON.stringify(st)).not.toContain('argon2');
      // A second new-temp replaces the first: the old password stops working.
      await run(['new-temp', '--user', 'sam'], 'a-different-password\n');
      const s2 = readSetup();
      if (!s2 || s2 === 'broken') throw new Error('no setup');
      expect(await argon2.verify(s2.hash!, 'long-enough-password')).toBe(false);
      expect((await run(['bogus'])).code).toBe(2);
    } finally { back(); fs.rmSync(setupFile(), { force: true }); }
  });

  it('run as a program: refuses the home edition, works in the clean one, on its own data folder', async () => {
    const cli = path.resolve(import.meta.dirname, '../src/cli/setup.ts');
    const tsx = path.resolve(import.meta.dirname, '../../node_modules/.bin/tsx'); // the workspace's (npm workspaces hoist it)
    const exec = (env: Record<string, string>) => new Promise<{ code: number; out: string }>((resolve) => {
      execFile(tsx, [cli, 'status'], { env: { ...process.env, CODEWORKS_DATA_DIR: ownDataDir, ...env }, timeout: 30_000 }, (err, stdout) => {
        resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout });
      });
    });
    const home = await exec({ CODEWORKS_EDITION: '' });
    if (!IN_CLEAN_SOURCE) expect(home.code).toBe(2); // the clean source has no home edition to refuse
    const clean = await exec({ CODEWORKS_EDITION: 'clean' });
    expect(clean.code).toBe(0);
    expect(JSON.parse(clean.out)).toEqual({ stage: 'done' });
  });

  it('run through a symlinked folder (as /opt/codeworks is on a client server), it still runs its command', async () => {
    const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cwlink-')), 'codeworks');
    fs.symlinkSync(path.resolve(import.meta.dirname, '../..'), link);
    try {
      const cli = path.join(link, 'server/src/cli/setup.ts');
      const tsx = path.resolve(import.meta.dirname, '../../node_modules/.bin/tsx');
      const r = await new Promise<{ code: number; out: string }>((resolve) => {
        execFile(tsx, [cli, 'status'], { env: { ...process.env, CODEWORKS_DATA_DIR: ownDataDir, CODEWORKS_EDITION: 'clean' }, timeout: 30_000 }, (err, stdout) => {
          resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, out: stdout });
        });
      });
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out)).toEqual({ stage: 'done' }); // before the fix: no output at all, exit 0
    } finally { fs.rmSync(path.dirname(link), { recursive: true, force: true }); }
  });

  it('isMainModule compares real paths', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwmain-'));
    try {
      fs.mkdirSync(path.join(dir, 'v1'));
      fs.writeFileSync(path.join(dir, 'v1', 'setup.js'), '');
      fs.symlinkSync(path.join(dir, 'v1'), path.join(dir, 'current'));
      const realUrl = pathToFileURL(path.join(dir, 'v1', 'setup.js')).href;
      expect(isMainModule(path.join(dir, 'current', 'setup.js'), realUrl)).toBe(true);
      expect(isMainModule(path.join(dir, 'v1', 'setup.js'), realUrl)).toBe(true);
      expect(isMainModule(path.join(dir, 'v1', 'other.js'), realUrl)).toBe(false);
      expect(isMainModule(undefined, realUrl)).toBe(false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  it('the starter CLAUDE.md never replaces one that is there', () => {
    const back = setEditionForTests('clean');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cwclaude-'));
    try {
      fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'mine\n');
      fs.writeFileSync(setupFile(), JSON.stringify({ stage: 'name', expiresAt: 0, failures: 0 }));
      nameDone('Ann', { claudeDir: dir });
      expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')).toBe('mine\n');
      expect(fs.existsSync(setupFile())).toBe(false);
      fs.rmSync(path.join(dir, 'CLAUDE.md'));
      nameDone('Ann', { claudeDir: path.join(dir, 'new') });
      expect(fs.readFileSync(path.join(dir, 'new', 'CLAUDE.md'), 'utf8')).toBe(STARTER_CLAUDE_MD);
    } finally { back(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
