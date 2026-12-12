import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { TMUX_SOCKET } from '../src/config.js';
import { RemoteTmux } from '../src/services/remote/tmux.js';
import { Tmux, tmuxArg } from '../src/services/tmux.js';
import { keepClaudeArgvForFakeBox } from './fakeBoxArgv.js';
import { coordinatorAgents, coordinatorNote } from '../src/services/coordinator.js';

// tmux reads an argument that ends in ';' as the end of a command (man tmux, COMMANDS), so a starting prompt ending in
// ';' would split new-session. Tmux escapes such arguments (tmuxArg) so the text reaches the program unchanged.

/** Texts that must reach the program exactly as they are. */
const TRICKY = ['fix it;', ';', 'a\\;', 'a\\\\;', 'x;;', 'mid;dle', 'ends in a backslash\\', '\\', 'plain', ''];
/** A coordinator session's --agents JSON (quotes, braces, escaped new lines, apostrophes) and its note (real new lines). */
const AGENTS_JSON = JSON.stringify(coordinatorAgents());

class Recording extends Tmux {
  calls: string[][] = [];
  override async tmux(args: string[]): Promise<string> { this.calls.push(args); return ''; }
}

describe('tmuxArg', () => {
  it('escapes only a trailing ";", with a backslash right before it', () => {
    expect(tmuxArg('fix it;')).toBe('fix it\\;');
    expect(tmuxArg(';')).toBe('\\;');
    expect(tmuxArg('a\\;')).toBe('a\\\\;');
    expect(tmuxArg('a\\\\;')).toBe('a\\\\\\;');
    expect(tmuxArg('x;;')).toBe('x;\\;');
    expect(tmuxArg('two\nlines;')).toBe('two\nlines\\;');
    for (const same of ['mid;dle', 'ends in a backslash\\', '\\', 'plain', '', 'Enter']) expect(tmuxArg(same)).toBe(same);
  });
});

describe('Tmux.create and sendKeys: no argument ends a tmux command early', () => {
  it('escapes the program\'s arguments, the folder and the environment on this box', async () => {
    const t = new Recording();
    await t.create('cw-blog-1', '/srv/www/blog;', ['claude', '--append-system-prompt', 'rules;', 'fix it;'], { CODEWORKS_NOTE: 'v;' });
    const first = t.calls[0]!;
    expect(first.slice(first.indexOf('--'))).toEqual(['--', 'claude', '--append-system-prompt', 'rules\\;', 'fix it\\;']);
    expect(first[first.indexOf('-c') + 1]).toBe('/srv/www/blog\\;');
    expect(first[first.indexOf('-e') + 1]).toBe('CODEWORKS_NOTE=v\\;');
    // Nothing left that tmux would read as the end of a command.
    expect(first.filter((a) => /(^|[^\\]);$/.test(a))).toEqual([]);
  });

  it('on a box, the prompt is escaped while the ";" before remain-on-exit stays a separator', async () => {
    const calls: string[][] = [];
    const t = new RemoteTmux({ run: async (argv: string[]) => { calls.push(argv); return ''; } });
    const undo = keepClaudeArgvForFakeBox();
    try { await t.create('cw-lamp2-blog-1', '/home/u/blog', ['claude', 'fix it;']); } finally { undo(); }
    const first = calls[0]!;
    expect(first.slice(0, 4)).toEqual(['tmux', '-L', TMUX_SOCKET, 'new-session']);
    expect(first.slice(first.indexOf('--'))).toEqual(['--', 'claude', 'fix it\\;', ';', 'set-option', '-t', 'cw-lamp2-blog-1', 'remain-on-exit', 'on']);
  });

  it("passes a coordinator session's --agents JSON and note to the program as they are", async () => {
    const t = new Recording();
    await t.create('cw-blog-1', '/srv/www/blog', ['claude', '--agents', AGENTS_JSON, '--agent', 'coordinator', '--append-system-prompt', coordinatorNote()]);
    const first = t.calls[0]!;
    expect(first.slice(first.indexOf('--'))).toEqual(['--', 'claude', '--agents', AGENTS_JSON, '--agent', 'coordinator', '--append-system-prompt', coordinatorNote()]);
  });

  it('sendKeys sends a ";" key as a key, not a separator', async () => {
    const t = new Recording();
    await t.sendKeys('cw-blog-1', [';', 'Enter']);
    expect(t.calls.map((c) => c[3])).toEqual(['\\;', 'Enter']);
  });
});

/**
 * One real tmux run, on its own scratch socket (never CodeWorks' own): the program records the arguments, folder and
 * environment it was started with. Only this test's session is ever killed; the scratch server ends with it.
 */
const hasTmux = (() => { try { execFileSync('tmux', ['-V'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const SCRATCH = `cw-semitest-${process.pid}`;
const SESSION = 'cw-semitest-1';
const run = promisify(execFile);
const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-semi-'));

class Scratch extends Tmux {
  override async tmux(args: string[]): Promise<string> {
    return (await run('tmux', ['-f', '/dev/null', '-L', SCRATCH, ...args])).stdout;
  }
}

afterAll(async () => {
  await run('tmux', ['-L', SCRATCH, 'kill-session', '-t', `=${SESSION}`]).catch(() => undefined);
  fs.rmSync(scratchDir, { recursive: true, force: true });
  // With its only session gone the scratch server ends; tmux leaves its socket file behind, so that goes too.
  if (hasTmux && process.getuid) {
    const socket = path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, SCRATCH);
    for (let i = 0; i < 40; i++) {
      if (await run('tmux', ['-L', SCRATCH, 'list-sessions']).then(() => false, () => true)) { fs.rmSync(socket, { force: true }); break; }
      await new Promise((r) => setTimeout(r, 25));
    }
  }
});

describe.skipIf(!hasTmux)('a real tmux, on a scratch socket', () => {
  it('starts the program with every argument, the folder and the environment exactly as given', async () => {
    const out = path.join(scratchDir, 'args');
    const cwd = path.join(scratchDir, 'folder;');
    fs.mkdirSync(cwd);
    const script = 'out=$1; shift; { printf "%s\\0" "$PWD" "$CW_SEMI"; printf "%s\\0" "$@"; } > "$out.tmp" && mv "$out.tmp" "$out"';
    await new Scratch().create(SESSION, cwd, ['sh', '-c', script, 'sh', out, ...TRICKY, AGENTS_JSON, coordinatorNote()], { CW_SEMI: 'v;' });
    for (let i = 0; i < 200 && !fs.existsSync(out); i++) await new Promise((r) => setTimeout(r, 25));
    const got = fs.readFileSync(out, 'utf8').split('\0').slice(0, -1);
    expect(got).toEqual([cwd, 'v;', ...TRICKY, AGENTS_JSON, coordinatorNote()]);
    expect(JSON.parse(got.at(-2)!)).toEqual(coordinatorAgents());
  });
});
