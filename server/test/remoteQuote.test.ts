import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { shJoin, shQuote } from '../src/services/remote/quote.js';

/**
 * Every quoted string goes through real shells on this box (locally, nothing over SSH) and must come back byte for byte:
 * `<shell> -c "printf %s <quoted>"` prints exactly the one argument the shell parsed from it. A box user's login shell may
 * be dash (/bin/sh here), bash or zsh, so each one that is installed is tried; one that isn't is skipped.
 */
const SHELLS = ['/bin/sh', '/bin/bash', '/bin/zsh', '/usr/bin/zsh'].filter((s) => fs.existsSync(s))
  .filter((s, i, all) => all.findIndex((o) => fs.realpathSync(o) === fs.realpathSync(s)) === i);

function roundTrip(s: string, shell = '/bin/sh'): string {
  return execFileSync(shell, ['-c', `printf %s ${shQuote(s)}`], { encoding: 'utf8' });
}

/** The argv a shell parses from shJoin's output, one argument per NUL-ended record. */
function parsedArgv(argv: string[], shell = '/bin/sh'): string[] {
  const out = execFileSync(shell, ['-c', `printf '%s\\0' ${shJoin(argv)}`], { encoding: 'utf8' });
  return out.split('\0').slice(0, -1);
}

const HOSTILE: [string, string][] = [
  ['empty string', ''],
  ['a plain word', 'hello'],
  ['a space', 'two words'],
  ['leading and trailing spaces', '  padded  '],
  ['a tab', 'a\tb'],
  ['a newline', 'line1\nline2'],
  ['a trailing newline', 'ends\n'],
  ['only newlines', '\n\n\n'],
  ['a carriage return', 'a\r\nb'],
  ['a single quote', "it's"],
  ['only a single quote', "'"],
  ['several single quotes', "'''"],
  ['quote at both ends', "'quoted'"],
  ['a double quote', 'say "hi"'],
  ['a backslash', 'a\\b'],
  ['a trailing backslash', 'end\\'],
  ['backslash then quote', "\\'"],
  ['a dollar variable', '$HOME'],
  ['a braced variable', '${PATH}'],
  ['command substitution', '$(touch /tmp/should-not-exist)'],
  ['backtick substitution', '`id`'],
  ['arithmetic', '$((1+2))'],
  ['a semicolon command', 'a; rm -rf /'],
  ['an and-chain', 'true && echo pwned'],
  ['a pipe', 'a | cat'],
  ['redirections', '> out < in 2>&1'],
  ['a glob', '*'],
  ['a glob with brackets', '[a-z]?*'],
  ['brace expansion', '{a,b}'],
  ['a tilde', '~'],
  ['a tilde path', '~/x'],
  ['a hash', '# not a comment'],
  ['an exclamation mark', 'wow!'],
  ['history expansion', '!!'],
  ['an ampersand', 'run &'],
  ['parentheses', '(subshell)'],
  ['an equals sign at the start', '=x'],
  ["zsh's =command expansion", '=ls'],
  ['an assignment-looking word', 'FOO=bar'],
  ['an equals sign inside a word', 'a=b=c'],
  ['a dash at the start', '-rf'],
  ['double dash', '--'],
  ['unicode', 'café ünïcödé ✓ 日本'],
  ['an emoji', 'ok \u{1F600}'],
  ['control characters', '\x01\x07\x1b[31mred\x1b[0m'],
  ['a DEL byte', 'a\x7fb'],
  ['a mixed nightmare', `'"\`$(x)\${y}\\\n;|&<>*?[]{}~#! '`],
  ['a long string', "x'y\"z$".repeat(500)],
];

describe('shQuote: any string reaches a POSIX shell unchanged', () => {
  for (const shell of SHELLS) {
    describe(shell, () => {
      for (const [name, s] of HOSTILE) {
        it(name, () => { expect(roundTrip(s, shell)).toBe(s); });
      }
    });
  }

  it('quotes a word starting with "=" (zsh turns =ls into /usr/bin/ls) and a NAME=value word (an assignment as a first word)', () => {
    expect(shQuote('=x')).toBe("'=x'");
    expect(shQuote('=ls')).toBe("'=ls'");
    expect(shQuote('FOO=bar')).toBe("'FOO=bar'");
    expect(shQuote('_a1=')).toBe("'_a1='");
    // An "=" that can't start an assignment or a zsh expansion stays bare.
    expect(shQuote('--opt=x')).toBe('--opt=x');
    expect(shQuote('/a/b=c')).toBe('/a/b=c');
  });

  it('runs a NAME=value first word as a command, never as an assignment', () => {
    for (const shell of SHELLS) {
      let code = 0;
      try { execFileSync(shell, ['-c', shJoin(['FOO=bar'])], { stdio: 'ignore' }); } catch (e) { code = (e as { status: number }).status; }
      expect(code, shell).toBe(127);
    }
  });

  it('leaves plain words bare and quotes the rest', () => {
    expect(shQuote('tmux')).toBe('tmux');
    expect(shQuote('/home/user/x.txt')).toBe('/home/user/x.txt');
    expect(shQuote('a b')).toBe("'a b'");
    expect(shQuote("it's")).toBe("'it'\\''s'");
    expect(shQuote('')).toBe("''");
  });

  it('refuses a NUL byte, which no argument can carry', () => {
    expect(() => shQuote('a\0b')).toThrow(/NUL/);
  });
});

describe('shJoin: a whole argv parses back into the same arguments', () => {
  for (const shell of SHELLS) {
    it(`keeps every hostile argument as one argument (${shell})`, () => {
      const argv = HOSTILE.map(([, s]) => s);
      expect(parsedArgv(argv, shell)).toEqual(argv);
    });

    it(`keeps a tmux-style command line intact (${shell})`, () => {
      const argv = ['tmux', '-L', 'codeworks', 'new-session', '-d', '-s', 'cw-lamp2-site-1', '-c', '/srv/my site', '--', 'claude', '--settings', "/home/u/it's.json"];
      expect(parsedArgv(argv, shell)).toEqual(argv);
    });
  }

  it('refuses an empty command and a NUL anywhere', () => {
    expect(() => shJoin([])).toThrow(/No command/);
    expect(() => shJoin(['echo', 'a\0'])).toThrow(/NUL/);
  });
});
