import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../config.js'; // the data folder (CODEWORKS_DATA_DIR) and its private file modes, before anything reads it
import { isClean } from '../profile/index.js';
import { openDb } from '../lib/db.js';
import { markLoginsEnded, writePasswordFile } from '../lib/auth.js';
import { newTemp, passwordSetOnServer, readSetup } from '../lib/setup.js';
import { DATA_DIR } from '../config.js';

/**
 * Setup mode from the server's command line (clean edition only; lib/setup.ts). Run as the working user by the install
 * script, and again whenever a new temporary password is needed:
 *
 *   echo '<temporary password>' | node server/dist/cli/setup.js new-temp --user <name>
 *     A fresh temporary login (the password is read from the first line of standard input, at least 12 characters):
 *     setup starts again at the Welcome page, the old temporary password stops working, and every login ends (the
 *     running server closes their open connections within a few seconds).
 *   node server/dist/cli/setup.js status
 *     Prints {"stage","user","expiresAt"} while setup is under way, or {"stage":"done"}; never the hash.
 *
 *   printf '%s\n%s\n' '<password>' '<password again>' | node server/dist/cli/setup.js set-password [--replace]
 *     The owner's own password, on the server's command line: the first account of a standalone install (no temporary
 *     login and no web page makes it), or, with --replace, a new one when it is forgotten. Read from standard input, twice
 *     (both lines must match), at least 12 characters. Every login ends. Setup then goes on at the Welcome page's Sign in
 *     to Claude step, which signs in with this password; a setup already finished stays finished. Wrapped for people as
 *     `sudo codeworks-setup password` (deploy/install/standalone/codeworks-setup), which asks without showing it.
 *
 * Uses config.ts's data folder (CODEWORKS_DATA_DIR moves it). Refuses to run in the home edition.
 */
export async function runSetupCli(args: string[], input: () => Promise<string>, out: (s: string) => void, dbFile?: string): Promise<number> {
  if (!isClean()) { out('setup: this is the home edition; setup mode is only for a clean CodeWorks.'); return 2; }
  const [cmd, ...rest] = args;
  if (cmd === 'status') {
    const s = readSetup();
    if (s === null) out(JSON.stringify({ stage: 'done' }));
    else if (s === 'broken') out(JSON.stringify({ stage: 'broken' }));
    else out(JSON.stringify({ stage: s.stage, ...(s.user ? { user: s.user } : {}), expiresAt: s.expiresAt }));
    return 0;
  }
  if (cmd === 'new-temp') {
    const i = rest.indexOf('--user');
    const user = i >= 0 ? rest[i + 1] ?? '' : '';
    if (!user) { out('setup: new-temp needs --user <name>'); return 2; }
    const line = (await input()).split(/\r?\n/)[0] ?? '';
    try {
      const s = await newTemp(user, line);
      const db = openDb(dbFile);
      try { db.prepare('DELETE FROM auth_sessions').run(); } finally { db.close(); }
      // The running server closes those logins' open connections within a few seconds (lib/auth.ts watchLoginsMark).
      markLoginsEnded();
      out(JSON.stringify({ stage: s.stage, user: s.user, expiresAt: s.expiresAt }));
      return 0;
    } catch (e) { out(`setup: ${(e as Error).message}`); return 1; }
  }
  if (cmd === 'set-password') {
    const replace = rest.includes('--replace');
    if (rest.some((a) => a !== '--replace')) { out('setup: set-password takes only --replace'); return 2; }
    const had = fs.existsSync(path.join(DATA_DIR, 'password.hash'));
    if (had && !replace) { out('setup: a password is already set. To set a new one (it ends every login), add --replace.'); return 1; }
    const [a = '', b = ''] = (await input()).split(/\r?\n/);
    if (a !== b) { out('setup: the two passwords are not the same; nothing was changed.'); return 1; }
    if (a.length < CLI_MIN_PASSWORD) { out(`setup: the password must be at least ${CLI_MIN_PASSWORD} characters; nothing was changed.`); return 1; }
    if (a.length > 1024) { out('setup: the password is too long (1024 characters at most); nothing was changed.'); return 1; }
    if (/[\x00-\x1f\x7f]/.test(a)) { out('setup: the password cannot hold control characters; nothing was changed.'); return 1; }
    try {
      await writePasswordFile(a);
      const db = openDb(dbFile);
      try { db.prepare('DELETE FROM auth_sessions').run(); } finally { db.close(); }
      markLoginsEnded();
      const s = passwordSetOnServer(had);
      out(JSON.stringify(s ? { stage: s.stage } : { stage: 'done' }));
      return 0;
    } catch (e) { out(`setup: ${(e as Error).message}`); return 1; }
  }
  out('usage: setup.js new-temp --user <name>   (temporary password on standard input)\n       setup.js set-password [--replace]   (the password twice on standard input)\n       setup.js status');
  return 2;
}

/** The shortest password: routes/auth.ts CLI_MIN_PASSWORD (not imported: that would load the whole server here; a test
 *  keeps the two the same). */
export const CLI_MIN_PASSWORD = 12;

/** Standard input, whole (it is one short line). */
function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d: string) => { buf += d; if (buf.length > 8192) { process.stdin.destroy(); resolve(buf); } });
    process.stdin.on('end', () => resolve(buf));
    process.stdin.on('error', reject);
  });
}

/**
 * Whether this file is the program being run. Compared as real paths: on a client server /opt/codeworks is a symlink to
 * the installed version, so `node /opt/codeworks/server/dist/cli/setup.js` has argv[1] through the link while Node loads
 * the module from its real path. Comparing the two as given once made the tool do nothing and exit 0.
 */
export function isMainModule(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  return real(argv1) === real(fileURLToPath(moduleUrl));
}

if (isMainModule(process.argv[1], import.meta.url)) {
  void runSetupCli(process.argv.slice(2), readStdin, (s) => console.log(s)).then((code) => { process.exitCode = code; });
}

