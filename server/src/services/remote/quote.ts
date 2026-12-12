/**
 * Quoting for commands run on a box over SSH (build contracts). ssh joins whatever follows
 * the host into one string and hands it to the box user's login shell, so every argument must reach that shell quoted:
 * with execFile on this server nothing is interpolated, but on the far side a stray $, backtick, quote or newline would
 * run as shell code. POSIX single quotes keep every byte literal except the single quote itself, which is written as
 * '\'' (close the quote, an escaped quote, reopen). Free text (prompts, notes) still goes on stdin, never in argv.
 */

/** One argument, quoted for a POSIX shell so it comes through byte for byte. A NUL byte can't be passed in argv at all. */
export function shQuote(arg: string): string {
  if (typeof arg !== 'string') throw new TypeError('shQuote takes a string');
  if (arg.includes('\0')) throw new Error('A command argument cannot contain a NUL byte');
  // Plain words (letters, digits and a few safe marks) need no quotes; keeping them bare makes logs easier to read. A word
  // is left bare only when no shell a box might log in with (bash, dash, zsh) can change it: zsh expands a word that
  // starts with "=" into a program's path (=ls becomes /usr/bin/ls), and a NAME=value word in a command's first place is
  // a variable assignment, not the command, so both are quoted.
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) && !arg.startsWith('=') && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** A whole command line: each argument quoted and joined with spaces, ready to be ssh's one remote command string. */
export function shJoin(argv: readonly string[]): string {
  if (!argv.length) throw new Error('No command to run');
  return argv.map(shQuote).join(' ');
}
