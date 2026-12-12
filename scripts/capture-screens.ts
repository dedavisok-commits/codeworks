// Records the screen of a Claude Code running in a tmux session, for the prompt atlas (server/src/lib/promptAtlas.ts), and says
// which atlas row recognises it. A sibling of capture-hooks.ts. Run it when a new Claude Code release is out.
//
//   start    capture-screens.ts start --branch <your branch> --cwd <folder> -- <command...>
//              Starts <command> in its own tmux session on CodeWorks' tmux server (`tmux -L codeworks`), named
//              cw-<branch>-<n> (the next free n), and marks it as started here. The folder should not be one of your projects.
//   capture  capture-screens.ts capture --session cw-<branch>-<n> [--name <fixture id>] [--out <folder>] [--any-session]
//              Reads that session's screen (exact name match, tmux -t =<name>:). Only a session this script started, unless
//              --any-session is given. Prints which rows recognise it and whether it would raise the stop sign; with --name it
//              saves it as <out>/<name>.txt (default server/test/fixtures/atlas), never over an existing file.
//   stop     capture-screens.ts stop --session cw-<branch>-<n>
//              Ends a session this script started (never any other, never the tmux server).
//
// A real Claude Code started here MUST keep the safety hooks of the user settings (the session guard) and MUST NOT reach the
// live CodeWorks. Never start it with `--setting-sources project,local` alone: that drops the user settings, where they live.
// Give it its own settings file instead (`--setting-sources project,local --settings <file>`), holding the PreToolUse guard
// entries copied exactly from the user settings and no CodeWorks hook, or run it against a test copy of CodeWorks (port
// 7900-7909, its own data folder and hook key). `start` refuses a claude command that drops the user settings without a
// `--settings` file. It sends no key: step 2 (getting Claude Code to the stop) is done by whoever runs it, in that session.
//
// What is printed and saved went through the same masking as the stuck box's copy of a screen (services/stepDetail.ts redact:
// a line that looks like a key is replaced), and your home folder becomes /home/dev, so no real folder names or keys are
// committed. If a line was masked the saved copy may no longer match its row: look at it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dialogShaped, rowsFor, stopOf } from '../server/src/lib/promptAtlas.ts';
import { redact } from '../server/src/services/stepDetail.ts';

const SOCKET = 'codeworks';
const MARK = '@capture_screens';
const NAME = /^cw-[a-z0-9][a-z0-9-]*-\d+$/;
const arg = (k: string): string | undefined => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const flag = (k: string) => process.argv.includes(`--${k}`);
const die = (m: string, code = 2): never => { console.error(m); process.exit(code); };
const tmux = (args: string[]): string => execFileSync('tmux', ['-L', SOCKET, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const exists = (name: string): boolean => { try { tmux(['has-session', '-t', `=${name}`]); return true; } catch { return false; } };
const mine = (name: string): boolean => { try { return tmux(['show-options', '-v', '-t', `=${name}`, MARK]).trim() === '1'; } catch { return false; } };

const cmd = process.argv[2];

if (cmd === 'start') {
  const branch = (arg('branch') ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const cwd = arg('cwd');
  const dash = process.argv.indexOf('--');
  const command = dash > 0 ? process.argv.slice(dash + 1) : [];
  if (!branch || !cwd || !command.length) die('usage: capture-screens.ts start --branch <branch> --cwd <folder> -- <command...>');
  if (!fs.statSync(cwd!, { throwIfNoEntry: false })?.isDirectory()) die(`${cwd} is not a folder`);
  const line = command.join(' ');
  if (/\bclaude\b/.test(line) && /--setting-sources\b/.test(line) && !/--setting-sources[ =]\S*\buser\b/.test(line) && !/--settings\b/.test(line)) {
    die('refused: this drops the user settings (where the safety hook lives) and gives no --settings file with its entries. See the top of this script.');
  }
  let n = 1;
  while (exists(`cw-${branch}-${n}`)) n++;
  const name = `cw-${branch}-${n}`;
  if (!NAME.test(name)) die(`${name} is not a session name`);
  tmux(['new-session', '-d', '-s', name, '-c', path.resolve(cwd!), '-x', '120', '-y', '40', ...command]);
  tmux(['set-option', '-t', `=${name}`, MARK, '1']);
  console.log(name);
} else if (cmd === 'stop') {
  const name = arg('session') ?? '';
  if (!NAME.test(name)) die('usage: capture-screens.ts stop --session cw-<branch>-<n>');
  if (!exists(name)) die(`no session ${name}`, 1);
  if (!mine(name)) die(`${name} was not started by this script: not touched`, 1);
  tmux(['kill-session', '-t', `=${name}`]);
  console.log(`ended ${name}`);
} else if (cmd === 'capture') {
  const name = arg('session') ?? '';
  if (!NAME.test(name)) die('usage: capture-screens.ts capture --session cw-<branch>-<n> [--name <fixture id>] [--out <folder>] [--any-session]');
  if (!exists(name)) die(`no session ${name}`, 1);
  if (!mine(name) && !flag('any-session')) die(`${name} was not started by this script: pass --any-session to read it anyway (it only reads)`, 1);
  const raw = tmux(['capture-pane', '-p', '-t', `=${name}:`]);
  const home = os.homedir();
  const homeless = home && home !== '/' ? raw.split(home).join('/home/dev') : raw;
  const screen = redact(homeless);
  const masked = screen.split('\n').filter((l, i) => l !== homeless.split('\n')[i]).length;

  const rows = rowsFor(homeless);
  console.log(`rows that recognise it: ${rows.length ? rows.map((r) => r.id).join(', ') : 'none'}`);
  console.log(`ends in a dialog: ${dialogShaped(homeless)}`);
  const stop = stopOf(homeless, true);
  console.log(`stop sign: ${stop ? `${stop.text}${stop.row ? ` (row ${stop.row.id})` : ' (nobody listed it)'}` : 'none'}`);
  if (masked) console.log(`${masked} line(s) were masked as secret-looking: the saved copy may not match its row`);

  const save = arg('name');
  if (save) {
    if (!/^[a-z0-9-]+$/.test(save)) die('--name is letters, digits and dashes');
    const dir = path.resolve(arg('out') ?? path.join(import.meta.dirname, '..', 'server', 'test', 'fixtures', 'atlas'));
    const file = path.join(dir, `${save}.txt`);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(file)) die(`${file} exists: not overwritten`, 1);
    fs.writeFileSync(file, screen, { flag: 'wx' });
    console.log(`saved ${file}`);
  }
} else {
  die('usage: capture-screens.ts start|capture|stop (see the top of the file)');
}
