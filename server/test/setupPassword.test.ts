import { ownDataDir, removeOwnDataDir } from './ownDataDir.js';
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import argon2 from 'argon2';
import { CLI_MIN_PASSWORD, runSetupCli } from '../src/cli/setup.js';
import { MIN_PASSWORD_LENGTH } from '../src/routes/auth.js';
import { setEditionForTests } from '../src/profile/index.js';
import { openDb } from '../src/lib/db.js';
import { loginsEndedFile } from '../src/lib/auth.js';
import { readSetup, setupFile, writeSetup } from '../src/lib/setup.js';

// cli/setup.ts set-password: a standalone install's first account, made on the server's command line (never by a web page).
// npx vitest run server/test/setupPassword.test.ts
afterAll(() => removeOwnDataDir());

const DB = path.join(ownDataDir, 'pw.db');
const run = async (args: string[], input = '') => {
  const out: string[] = [];
  const code = await runSetupCli(args, async () => input, (s) => out.push(s), DB);
  return { code, out: out.join('\n') };
};
const hashFile = path.join(ownDataDir, 'password.hash');

describe('setup.js set-password', () => {
  it('keeps the same shortest password as the sign-in', () => { expect(CLI_MIN_PASSWORD).toBe(MIN_PASSWORD_LENGTH); });

  it('refuses at home', async () => {
    expect((await run(['set-password'], 'a-long-password-1\na-long-password-1\n')).code).toBe(2);
    expect(fs.existsSync(hashFile)).toBe(false);
  });

  it('sets the first password (twice, matching, 12+), ends every login and starts setup at Sign in to Claude', async () => {
    const back = setEditionForTests('clean');
    try {
      expect((await run(['set-password', '--force'], 'a-long-password-1\na-long-password-1\n')).code).toBe(2);
      expect((await run(['set-password'], 'a-long-password-1\na-long-password-2\n')).out).toMatch(/not the same/);
      expect((await run(['set-password'], 'short\nshort\n')).out).toMatch(/at least 12/);
      expect((await run(['set-password'], 'a-long-pass\u0007word\na-long-pass\u0007word\n')).out).toMatch(/control characters/);
      expect(fs.existsSync(hashFile)).toBe(false);
      const db = openDb(DB);
      db.prepare('INSERT INTO auth_sessions (id, csrf, created, expires) VALUES (?,?,?,?)').run('old', 'c', Date.now(), Date.now() + 1e6);
      db.close();
      const r = await run(['set-password'], 'a-long-password-1\na-long-password-1\n');
      expect(r.code, r.out).toBe(0);
      expect(JSON.parse(r.out)).toEqual({ stage: 'claude' });
      expect(await argon2.verify(fs.readFileSync(hashFile, 'utf8'), 'a-long-password-1')).toBe(true);
      expect((fs.statSync(hashFile).mode & 0o777).toString(8)).toBe('600');
      expect(fs.readFileSync(path.join(ownDataDir, 'credentials'), 'utf8')).not.toContain('a-long-password-1');
      expect(readSetup()).toMatchObject({ stage: 'claude' });
      expect(fs.readFileSync(setupFile(), 'utf8')).not.toContain('a-long-password-1');
      const db2 = openDb(DB);
      expect(db2.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()).toEqual({ n: 0 });
      db2.close();
      expect(fs.existsSync(loginsEndedFile())).toBe(true);
    } finally { back(); }
  });

  it('a password already set needs --replace; a finished setup stays finished; one at its last step stays there', async () => {
    const back = setEditionForTests('clean');
    try {
      expect((await run(['set-password'], 'another-password-1\nanother-password-1\n')).out).toMatch(/already set.*--replace/);
      writeSetup({ stage: 'name', expiresAt: 0, failures: 0, sessionId: 's' });
      expect(JSON.parse((await run(['set-password', '--replace'], 'another-password-1\nanother-password-1\n')).out)).toEqual({ stage: 'name' });
      fs.rmSync(setupFile());
      const r = await run(['set-password', '--replace'], 'third-password-123\nthird-password-123\n');
      expect(JSON.parse(r.out)).toEqual({ stage: 'done' });
      expect(fs.existsSync(setupFile())).toBe(false);
      expect(await argon2.verify(fs.readFileSync(hashFile, 'utf8'), 'third-password-123')).toBe(true);
    } finally { back(); }
  });
});
